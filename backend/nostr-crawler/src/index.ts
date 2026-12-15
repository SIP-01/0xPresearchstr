/**
 * 0xPresearchstr Nostr Crawler
 *
 * Subscribes to NIP-01 REQ on a curated, health-checked relay list.
 * Indexes kinds 0 (profiles), 1 (notes), 30023 (long-form), 1063 (files).
 * Deduplicates by event ID, resolves nostr: references, and pushes
 * normalized documents to Meilisearch.
 */

import { NRelay1 } from '@nostrify/nostrify';
import { nip19 } from 'nostr-tools';
import { verifyEvent } from 'nostr-tools/pure';
import { createLogger } from '../../shared/src/logger.js';
import { indexDocuments, getSearchIndex, getNip35RelaySyncState, saveNip35RelaySyncState } from '../../shared/src/meili.js';
import { checkContentPolicy } from '../../shared/src/content-policy.js';
import type { SearchDocument, NostrEvent, CrawlerStatus } from '../../shared/src/types.js';
import { parseNip35Torrent } from '../../shared/src/nip35.js';
import { commitNip35RelayProgress, syncNip35Relay } from './nip35-sync.js';

const log = createLogger('nostr-crawler');

// ─── Configuration ───
const INDEXED_KINDS = [0, 1, 1063, 2003, 30023];
const BATCH_SIZE = parseInt(process.env.NOSTR_BATCH_SIZE || '50', 10);
const FLUSH_INTERVAL_MS = parseInt(process.env.NOSTR_FLUSH_INTERVAL || '5000', 10);
const NIP35_SOURCE_RELAYS = [...new Set([
  'wss://relay.nostrface.co',
  'wss://relay2.nostrface.co',
  ...(process.env.NIP35_RELAYS || '').split(',').map((url) => url.trim()).filter(Boolean),
])];
const NIP35_SYNC_INTERVAL_MS = Math.max(60_000, Number.parseInt(process.env.NIP35_SYNC_INTERVAL_MS || '300000', 10));
const NIP35_BACKFILL_MAX_PAGES = Math.max(1, Number.parseInt(process.env.NIP35_BACKFILL_MAX_PAGES || '50', 10));
const NIP35_PAGE_SIZE = Math.max(50, Math.min(2_000, Number.parseInt(process.env.NIP35_PAGE_SIZE || '500', 10)));
const NIP35_OVERLAP_SEC = Math.max(60, Number.parseInt(process.env.NIP35_OVERLAP_SEC || '900', 10));

/**
 * Default relay list. Override with NOSTR_RELAYS env var (comma-separated).
 * These relays are chosen for their stability, NIP-50 support, and coverage.
 */
const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://relay.primal.net',
  'wss://nos.lol',
  'wss://relay.nostr.band',
  'wss://relay.ditto.pub',
  'wss://nostr.wine',
  'wss://relay.snort.social',
];

function getRelayUrls(): string[] {
  const envRelays = process.env.NOSTR_RELAYS;
  const configured = envRelays
    ? envRelays.split(',').map(r => r.trim()).filter(Boolean)
    : DEFAULT_RELAYS;
  // NIP-35 source relays are always included for torrent catalogue coverage.
  return [...new Set([...configured, ...NIP35_SOURCE_RELAYS])];
}

// ─── Event deduplication ───
const seenEvents = new Set<string>();
const MAX_SEEN_SIZE = 500_000;

function dedupe(eventId: string): boolean {
  if (seenEvents.has(eventId)) return false;
  seenEvents.add(eventId);
  // Evict oldest entries when set gets too large.
  if (seenEvents.size > MAX_SEEN_SIZE) {
    const iter = seenEvents.values();
    for (let i = 0; i < MAX_SEEN_SIZE / 4; i++) {
      const val = iter.next().value;
      if (val) seenEvents.delete(val);
    }
  }
  return true;
}

// ─── Batch buffer ───
let batch: SearchDocument[] = [];
const status: CrawlerStatus = {
  name: 'nostr-crawler',
  running: false,
  documentsIndexed: 0,
  documentsBlocked: 0,
  lastActivity: 0,
  errors: 0,
};

async function flushBatch(): Promise<void> {
  if (batch.length === 0) return;
  const toFlush = batch.splice(0, batch.length);

  try {
    await indexDocuments(toFlush, { wait: true });
    status.documentsIndexed += toFlush.length;
    status.lastActivity = Date.now();
    log.info(`Indexed ${toFlush.length} Nostr events (total: ${status.documentsIndexed})`);
  } catch (err) {
    status.errors++;
    log.error({ err }, `Failed to index batch of ${toFlush.length} events`);
    // Put the failed batch back ahead of anything accepted while the write was in flight.
    batch.unshift(...toFlush);
    throw err;
  }
}

// One index write at a time. The checkpoint must wait for this chain, including
// batches that were already handed off during the relay page loop.
let flushQueue: Promise<void> = Promise.resolve();

function scheduleFlush(): Promise<void> {
  const run = flushQueue.then(() => flushBatch());
  flushQueue = run.then(() => undefined, () => undefined);
  return run;
}

function scheduleFlushDetached(): void {
  void scheduleFlush().catch(() => undefined);
}

// ─── nostr: reference resolver ───
function resolveNostrReferences(content: string): string {
  return content.replace(/nostr:(npub1|note1|nevent1|nprofile1|naddr1)[a-z0-9]+/g, (match) => {
    try {
      const bech32 = match.replace('nostr:', '');
      const decoded = nip19.decode(bech32);
      switch (decoded.type) {
        case 'npub':
          return `[nostr:${bech32.slice(0, 12)}...]`;
        case 'note':
          return `[nostr:${bech32.slice(0, 12)}...]`;
        case 'nevent':
          return `[nostr:${bech32.slice(0, 12)}...]`;
        case 'nprofile':
          return `[nostr:${bech32.slice(0, 12)}...]`;
        case 'naddr':
          return `[nostr:${bech32.slice(0, 12)}...]`;
        default:
          return match;
      }
    } catch {
      return match;
    }
  });
}

/** Convert a Nostr event to a search document. */
function eventToDocument(event: NostrEvent): SearchDocument {
  const torrent = event.kind === 2003 ? parseNip35Torrent(event) : null;
  const tags = event.kind === 2003 && torrent
    ? torrent.categories
    : event.tags.filter(([n]) => n === 't').map(([, v]) => v);
  const title = torrent?.title || event.tags.find(([n]) => n === 'title')?.[1];
  const summary = event.tags.find(([n]) => n === 'summary')?.[1];
  const dTag = event.tags.find(([n]) => n === 'd')?.[1];
  const searchableTorrentMetadata = torrent
    ? [
        torrent.description,
        ...torrent.categories,
        ...torrent.externalIds,
        ...torrent.files.map((file) => file.path),
        ...event.tags.filter(([name]) => ['format', 'license', 'architecture', 'quantization', 'params', 'revision', 'upstream'].includes(name))
          .map((tag) => tag.slice(1).join(' ')),
      ].filter(Boolean).join(' ')
    : undefined;

  // Generate NIP-19 identifier.
  let nip19Id: string;
  if (event.kind >= 30000 && event.kind < 40000 && dTag !== undefined) {
    nip19Id = nip19.naddrEncode({
      kind: event.kind,
      pubkey: event.pubkey,
      identifier: dTag,
    });
  } else {
    nip19Id = nip19.neventEncode({
      id: event.id,
      author: event.pubkey,
    });
  }

  // Resolve nostr: references in content for better search.
  const resolvedContent = resolveNostrReferences(event.content);

  // For profiles (kind 0), extract metadata from content JSON.
  let authorName: string | undefined;
  let profileContent = resolvedContent;
  if (event.kind === 0) {
    try {
      const meta = JSON.parse(event.content) as Record<string, unknown>;
      authorName = (meta.display_name as string) || (meta.name as string) || undefined;
      // For profiles, use name + about as searchable content.
      const about = (meta.about as string) || '';
      const nip05 = (meta.nip05 as string) || '';
      profileContent = [authorName, about, nip05].filter(Boolean).join(' ');
    } catch {
      // Not valid JSON, use raw content.
    }
  }

  return {
    id: event.id,
    source: 'nostr',
    content: event.kind === 0 ? profileContent : (searchableTorrentMetadata || resolvedContent),
    title: title || (event.kind === 0 ? authorName : undefined),
    summary: summary || (torrent ? `${torrent.files.length} file(s) · ${torrent.categories.join(', ')}` : undefined),
    url: torrent?.magnetUri,
    timestamp: event.created_at,
    date: new Date(event.created_at * 1000).toISOString(),
    kind: event.kind,
    pubkey: event.pubkey,
    author_name: authorName,
    nip19: nip19Id,
    tags,
    raw_event: JSON.stringify(event),
  };
}

/** Process an incoming event: dedupe, check policy, buffer for indexing. */
function processEvent(event: NostrEvent): void {
  // Validate kind-2003 events before they can occupy the dedupe cache.
  if (event.kind === 2003) {
    const signatureValid = verifyEvent(event as Parameters<typeof verifyEvent>[0]);
    const torrentValid = parseNip35Torrent(event);
    if (!signatureValid || !torrentValid) {
      status.documentsBlocked++;
      log.debug({ eventId: event.id, signatureValid, torrentValid: Boolean(torrentValid) }, 'Rejected invalid NIP-35 event');
      return;
    }
  }

  // Deduplicate only after kind-2003 verification.
  if (!dedupe(event.id)) return;

  // Content policy check.
  const verdict = checkContentPolicy(event.content);
  if (!verdict.allowed) {
    status.documentsBlocked++;
    log.debug({ eventId: event.id, category: verdict.category }, 'Event blocked by content policy');
    return;
  }

  // Convert and buffer.
  const doc = eventToDocument(event);
  batch.push(doc);

  // Auto-flush when batch is full.
  if (batch.length >= BATCH_SIZE) {
    scheduleFlushDetached();
  }
}

/** Connect to a single relay and subscribe to indexed kinds. */
async function subscribeToRelay(url: string): Promise<void> {
  log.info({ relay: url }, 'Connecting to relay');

  const relay = new NRelay1(url);

  try {
    // Subscribe to recent events for each indexed kind.
    const filters = INDEXED_KINDS.map(kind => ({
      kinds: [kind],
      limit: 500,
    }));

    for await (const msg of relay.req(filters)) {
      if (msg[0] === 'EVENT') {
        const event = msg[2] as unknown as NostrEvent;
        processEvent(event);
      } else if (msg[0] === 'EOSE') {
        log.info({ relay: url }, 'Received EOSE, now streaming live events');
      }
    }
  } catch (err) {
    status.errors++;
    log.error({ err, relay: url }, 'Relay connection error');
    // Reconnect after delay.
    setTimeout(() => void subscribeToRelay(url), 10_000);
  }
}

// NIP-35 catalogue sync: full bounded backfill on startup, then overlapping
// incremental refreshes. The relay subscription remains active for live events;
// this poll repairs gaps after restarts or transient relay disconnects.
const lastNip35SyncByRelay = new Map<string, number>();
const backfillUntilByRelay = new Map<string, number>();
let nip35SyncInFlight: Promise<void> | null = null;

async function syncNip35Sources(): Promise<void> {
  if (nip35SyncInFlight) return nip35SyncInFlight;
  const startedAt = Math.floor(Date.now() / 1000);
  nip35SyncInFlight = (async () => {
    // Sweep the dedicated NIP-35 source set (NostrFace plus optional compatible relays).
    for (const url of NIP35_SOURCE_RELAYS) {
      try {
        const memorySync = lastNip35SyncByRelay.get(url);
        const persisted = await getNip35RelaySyncState(url);
        const previousSync = memorySync ?? persisted?.lastSyncAt;
        const since = previousSync === undefined
          ? undefined
          : Math.max(0, previousSync - NIP35_OVERLAP_SEC);
        // Resume a bounded page window even when that window is incremental.
        const until = backfillUntilByRelay.get(url) ?? persisted?.backfillUntil;

        const result = await syncNip35Relay(url, processEvent, {
          pageSize: NIP35_PAGE_SIZE,
          maxPages: NIP35_BACKFILL_MAX_PAGES,
          ...(since === undefined ? {} : { since }),
          ...(until === undefined ? {} : { until }),
        });

        log.info(
          { relay: url, events: result.events, pages: result.pages, complete: result.complete, oldestEventAt: result.oldestEventAt },
          since === undefined ? 'Completed NIP-35 initial backfill page' : 'Completed NIP-35 incremental refresh page',
        );

        if (result.complete || result.nextUntil !== undefined) {
          // The page loop only buffers events. Move the cursor after Meilisearch
          // has accepted them, or a restart will not request this window again.
          await commitNip35RelayProgress(() => scheduleFlush(), async () => {
            if (result.complete) {
              await saveNip35RelaySyncState(url, { lastSyncAt: startedAt });
              lastNip35SyncByRelay.set(url, startedAt);
              backfillUntilByRelay.delete(url);
            } else if (result.nextUntil !== undefined) {
              await saveNip35RelaySyncState(url, {
                ...(previousSync === undefined ? {} : { lastSyncAt: previousSync }),
                backfillUntil: result.nextUntil,
              });
              backfillUntilByRelay.set(url, result.nextUntil);
              log.warn(
                { relay: url, pages: result.pages, nextUntil: result.nextUntil },
                'NIP-35 sync reached its page bound; the next cycle will resume from the older-page cursor',
              );
            }
          });
        }
      } catch (err) {
        status.errors++;
        log.error({ err, relay: url }, 'NIP-35 source sync failed; the next cycle will retry from its persisted checkpoint');
      }
    }
  })().finally(() => {
    nip35SyncInFlight = null;
  });
  return nip35SyncInFlight;
}

/** Health check: verify Meilisearch is reachable and index exists. */
async function healthCheck(): Promise<void> {
  try {
    await getSearchIndex();
    log.info('Meilisearch health check passed');
  } catch (err) {
    log.error({ err }, 'Meilisearch health check failed — will retry');
    await new Promise(resolve => setTimeout(resolve, 5000));
    return healthCheck();
  }
}

// ─── Main ───
async function main(): Promise<void> {
  log.info('Starting 0xPresearchstr Nostr Crawler');
  log.info({ kinds: INDEXED_KINDS, batchSize: BATCH_SIZE, flushInterval: FLUSH_INTERVAL_MS });

  // Wait for Meilisearch.
  await healthCheck();

  status.running = true;

  // Periodic batch flush.
  setInterval(() => scheduleFlushDetached(), FLUSH_INTERVAL_MS);

  // Backfill NostrFace and configured NIP-35 source relays, then refresh every 5 minutes.
  void syncNip35Sources();
  setInterval(() => void syncNip35Sources(), NIP35_SYNC_INTERVAL_MS);

  // Connect to all relays in parallel.
  const relays = getRelayUrls();
  log.info({ relays: relays.length }, 'Connecting to relays');

  await Promise.allSettled(relays.map(url => subscribeToRelay(url)));
}

main().catch(err => {
  log.fatal({ err }, 'Fatal error in Nostr crawler');
  process.exit(1);
});

export { status };
