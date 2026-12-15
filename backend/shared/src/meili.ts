import { MeiliSearch, type Index } from 'meilisearch';
import type { SearchDocument } from './types.js';

const MEILI_HOST = process.env.MEILI_HOST || 'http://localhost:7700';
const MEILI_API_KEY = process.env.MEILI_API_KEY || '';
const INDEX_NAME = process.env.MEILI_INDEX || '0xsearchstr';

let clientInstance: MeiliSearch | null = null;

/** Get or create the Meilisearch client singleton. */
export function getMeiliClient(): MeiliSearch {
  if (!clientInstance) {
    clientInstance = new MeiliSearch({
      host: MEILI_HOST,
      apiKey: MEILI_API_KEY,
    });
  }
  return clientInstance;
}

/** Get the primary search index, creating it if necessary. */
export async function getSearchIndex(): Promise<Index<SearchDocument>> {
  const client = getMeiliClient();

  try {
    return await client.getIndex<SearchDocument>(INDEX_NAME);
  } catch {
    // Index doesn't exist — create and configure it.
    await client.createIndex(INDEX_NAME, { primaryKey: 'id' });
    const index = client.index<SearchDocument>(INDEX_NAME);

    // Configure searchable attributes (order = priority).
    await index.updateSearchableAttributes([
      'title',
      'content',
      'summary',
      'author_name',
      'tags',
      'domain',
    ]);

    // Filterable attributes for faceted search.
    await index.updateFilterableAttributes([
      'source',
      'kind',
      'pubkey',
      'domain',
      'language',
      'tags',
      'timestamp',
    ]);

    // Sortable attributes.
    await index.updateSortableAttributes([
      'timestamp',
      'reply_count',
      'repost_count',
      'reaction_count',
      'zap_total_msats',
    ]);

    // Facets exposed to frontend.
    await index.updateFaceting({ maxValuesPerFacet: 100 });

    // Ranking rules: custom ranking boosts engagement signals.
    await index.updateRankingRules([
      'words',
      'typo',
      'proximity',
      'attribute',
      'sort',
      'exactness',
      'zap_total_msats:desc',
      'reaction_count:desc',
      'reply_count:desc',
    ]);

    // Pagination settings.
    await index.updatePagination({ maxTotalHits: 5000 });

    return index;
  }
}

/** Add or update documents in the search index. */
export async function indexDocuments(docs: SearchDocument[], options?: { wait?: boolean }): Promise<void> {
  if (docs.length === 0) return;
  const index = await getSearchIndex();
  const task = await index.addDocuments(docs, { primaryKey: 'id' });
  if (!options?.wait) return;
  const completed = await index.waitForTask(task.taskUid, { timeOutMs: 30_000 });
  if (completed.status !== 'succeeded') throw new Error('Search documents were not indexed');
}

/** Remove documents by their IDs. */
export async function removeDocuments(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const index = await getSearchIndex();
  const task = await index.deleteDocuments(ids);
  const completed = await index.waitForTask(task.taskUid, { timeOutMs: 30_000 });
  if (completed.status !== 'succeeded') throw new Error('Index deletion did not succeed');
}

/** Search the index with filters. */
export async function searchIndex(
  query: string,
  options?: {
    filter?: string;
    sort?: string[];
    limit?: number;
    offset?: number;
    facets?: string[];
  },
) {
  const index = await getSearchIndex();
  return index.search(query, {
    limit: options?.limit ?? 20,
    offset: options?.offset ?? 0,
    filter: options?.filter,
    sort: options?.sort,
    facets: options?.facets ?? ['source', 'kind', 'tags'],
    attributesToHighlight: ['content', 'title', 'summary'],
    highlightPreTag: '<mark>',
    highlightPostTag: '</mark>',
  });
}

export interface Nip35RelaySyncState {
  lastSyncAt?: number;
  backfillUntil?: number;
}

interface Nip35RelaySyncStateDocument extends Nip35RelaySyncState {
  id: string;
  relay: string;
}

const NIP35_STATE_INDEX = `${INDEX_NAME}_nip35_sync_state`;
let nip35StateIndexPromise: Promise<Index<Nip35RelaySyncStateDocument>> | null = null;

/** Dedicated durable checkpoint store; state documents never enter search results. */
async function getNip35StateIndex(): Promise<Index<Nip35RelaySyncStateDocument>> {
  if (!nip35StateIndexPromise) {
    nip35StateIndexPromise = (async () => {
      const client = getMeiliClient();
      try {
        return await client.getIndex<Nip35RelaySyncStateDocument>(NIP35_STATE_INDEX);
      } catch {
        const task = await client.createIndex(NIP35_STATE_INDEX, { primaryKey: 'id' });
        const completed = await client.waitForTask(task.taskUid, { timeOutMs: 30_000 });
        if (completed.status !== 'succeeded') throw new Error('NIP-35 sync state index was not created');
        return client.index<Nip35RelaySyncStateDocument>(NIP35_STATE_INDEX);
      }
    })().catch((error) => {
      nip35StateIndexPromise = null;
      throw error;
    });
  }
  return nip35StateIndexPromise;
}

/** Load one relay's persisted NIP-35 backfill/incremental checkpoint. */
export async function getNip35RelaySyncState(relay: string): Promise<Nip35RelaySyncState | undefined> {
  const index = await getNip35StateIndex();
  const id = `relay:${encodeURIComponent(relay)}`;
  try {
    const document = await index.getDocument<Nip35RelaySyncStateDocument>(id);
    return {
      ...(typeof document.lastSyncAt === 'number' ? { lastSyncAt: document.lastSyncAt } : {}),
      ...(typeof document.backfillUntil === 'number' ? { backfillUntil: document.backfillUntil } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Persist a relay checkpoint independently from the searchable event index. */
export async function saveNip35RelaySyncState(relay: string, state: Nip35RelaySyncState): Promise<void> {
  const index = await getNip35StateIndex();
  const id = `relay:${encodeURIComponent(relay)}`;
  const task = await index.addDocuments([{
    id,
    relay,
    ...(state.lastSyncAt === undefined ? {} : { lastSyncAt: state.lastSyncAt }),
    ...(state.backfillUntil === undefined ? {} : { backfillUntil: state.backfillUntil }),
  }], { primaryKey: 'id' });
  const completed = await index.waitForTask(task.taskUid, { timeOutMs: 30_000 });
  if (completed.status !== 'succeeded') throw new Error('NIP-35 sync checkpoint was not persisted');
}
