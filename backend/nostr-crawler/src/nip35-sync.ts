import { NRelay1 } from '@nostrify/nostrify';
import type { NostrEvent } from '../../shared/src/types.js';

export interface Nip35SyncOptions { pageSize?: number; maxPages?: number; since?: number; until?: number; }
export interface Nip35SyncResult { events: number; pages: number; complete: boolean; oldestEventAt?: number; nextUntil?: number; }

/** Create one bounded NIP-01 kind-2003 page filter. */
export function nip35PageFilter(options: Nip35SyncOptions = {}): { kinds: number[]; limit: number; since?: number; until?: number } {
  const pageSize = Math.max(50, Math.min(2_000, Math.floor(options.pageSize ?? 500)));
  return { kinds: [2003], limit: pageSize, ...(options.since === undefined ? {} : { since: options.since }), ...(options.until === undefined ? {} : { until: options.until }) };
}

/** Return the next strictly older timestamp cursor, or null when pagination is complete. */
export function nextNip35Until(eventTimes: number[], currentUntil?: number, since?: number): number | null {
  if (eventTimes.length === 0 || eventTimes.some((value) => !Number.isSafeInteger(value) || value < 0)) return null;
  const next = Math.min(...eventTimes) - 1;
  if (!Number.isSafeInteger(next) || next < 0 || (since !== undefined && next < since) || (currentUntil !== undefined && next >= currentUntil)) return null;
  return next;
}

/**
 * Pull kind-2003 events from one relay using NIP-01 timestamp pagination.
 * The caller must verify signatures and validate NIP-35 metadata before indexing.
 * Pages are bounded; callers can resume large backfills with the returned cursor.
 */
/**
 * Persist a relay checkpoint only after its events are durable in the search index.
 * Saving the cursor first makes a restart skip events the next cycle will not request.
 */
export async function commitNip35RelayProgress(
  flushIndexedEvents: () => Promise<void>,
  persistCheckpoint: () => Promise<void>,
): Promise<void> {
  await flushIndexedEvents();
  await persistCheckpoint();
}

export async function syncNip35Relay(url: string, onEvent: (event: NostrEvent) => void, options: Nip35SyncOptions = {}): Promise<Nip35SyncResult> {
  const pageSize = nip35PageFilter(options).limit;
  const maxPages = Math.max(1, Math.min(200, Math.floor(options.maxPages ?? 40)));
  const relay = new NRelay1(url);
  let until = options.until;
  let events = 0;
  let pages = 0;
  let oldestEventAt: number | undefined;
  let complete = false;

  while (pages < maxPages) {
    const filter = nip35PageFilter({ ...options, until });
    const pageEvents: NostrEvent[] = [];
    let reachedEose = false;
    const signal = AbortSignal.timeout(20_000);
    for await (const message of relay.req([filter], { signal })) {
      if (message[0] === 'EVENT') {
        const event = message[2] as unknown as NostrEvent;
        if (event.kind === 2003 && Number.isSafeInteger(event.created_at)) pageEvents.push(event);
      } else if (message[0] === 'EOSE') { reachedEose = true; break; }
    }
    pages++;
    for (const event of pageEvents) { onEvent(event); events++; }
    if (pageEvents.length < pageSize) { complete = reachedEose; break; }
    const pageOldest = Math.min(...pageEvents.map((event) => event.created_at));
    oldestEventAt = oldestEventAt === undefined ? pageOldest : Math.min(oldestEventAt, pageOldest);
    const nextUntil = nextNip35Until(pageEvents.map((event) => event.created_at), until, options.since);
    if (nextUntil === null) { complete = true; break; }
    until = nextUntil;
  }
  return { events, pages, complete, oldestEventAt, ...(until === undefined ? {} : { nextUntil: until }) };
}