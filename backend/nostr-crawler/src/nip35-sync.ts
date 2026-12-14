import { NRelay1 } from '@nostrify/nostrify';
import type { NostrEvent } from '../../shared/src/types.js';

export interface Nip35SyncOptions {
  /** NIP-01 relay page size. */
  pageSize?: number;
  /** Bound the initial backfill so one relay cannot monopolize the crawler. */
  maxPages?: number;
  /** When set, only sync events at or after this timestamp. */
  since?: number;
}

export interface Nip35SyncResult {
  events: number;
  pages: number;
  complete: boolean;
  oldestEventAt?: number;
}

/**
 * Pull kind-2003 events from one relay using NIP-01 timestamp pagination.
 * Callers must verify signatures and validate NIP-35 metadata before indexing.
 * A full sync is bounded by maxPages; recurring incremental syncs should pass
 * an overlapping since timestamp so relay disconnects do not create gaps.
 */
export async function syncNip35Relay(
  url: string,
  onEvent: (event: NostrEvent) => void,
  options: Nip35SyncOptions = {},
): Promise<Nip35SyncResult> {
  const pageSize = Math.max(50, Math.min(2_000, Math.floor(options.pageSize ?? 500)));
  const maxPages = Math.max(1, Math.min(200, Math.floor(options.maxPages ?? 40)));
  const relay = new NRelay1(url);
  let until: number | undefined;
  let events = 0;
  let pages = 0;
  let oldestEventAt: number | undefined;
  let complete = false;

  while (pages < maxPages) {
    const filter: { kinds: number[]; limit: number; since?: number; until?: number } = {
      kinds: [2003],
      limit: pageSize,
    };
    if (options.since !== undefined) filter.since = options.since;
    if (until !== undefined) filter.until = until;

    const pageEvents: NostrEvent[] = [];
    let reachedEose = false;
    for await (const message of relay.req([filter])) {
      if (message[0] === 'EVENT') {
        const event = message[2] as unknown as NostrEvent;
        if (event.kind === 2003 && typeof event.created_at === 'number') pageEvents.push(event);
      } else if (message[0] === 'EOSE') {
        reachedEose = true;
        break;
      }
    }

    pages++;
    for (const event of pageEvents) {
      onEvent(event);
      events++;
    }

    if (pageEvents.length === 0 || pageEvents.length < pageSize) {
      complete = reachedEose;
      break;
    }

    const pageOldest = Math.min(...pageEvents.map((event) => event.created_at));
    oldestEventAt = oldestEventAt === undefined ? pageOldest : Math.min(oldestEventAt, pageOldest);
    const nextUntil = pageOldest - 1;
    if (!Number.isSafeInteger(nextUntil) || nextUntil < 0 ||
      (options.since !== undefined && nextUntil < options.since) ||
      (until !== undefined && nextUntil >= until)) {
      complete = true;
      break;
    }
    until = nextUntil;
  }

  return { events, pages, complete, oldestEventAt };
}