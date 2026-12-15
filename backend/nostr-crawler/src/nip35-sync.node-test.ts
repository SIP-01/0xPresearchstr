import assert from 'node:assert/strict';
import test from 'node:test';
import { commitNip35RelayProgress, nextNip35Until, nip35PageFilter } from './nip35-sync.js';

test('NIP-35 page filters keep the event family isolated and clamp page size', () => {
  assert.deepEqual(nip35PageFilter({ pageSize: 10, since: 100, until: 200 }), {
    kinds: [2003], limit: 50, since: 100, until: 200,
  });
  assert.equal(nip35PageFilter({ pageSize: 50_000 }).limit, 2_000);
});

test('pagination moves strictly older and remains monotonic', () => {
  assert.equal(nextNip35Until([100, 95, 98]), 94);
  assert.equal(nextNip35Until([100, 95, 98], 150), 94);
  assert.equal(nextNip35Until([100, 95, 98], 90), null);
});

test('pagination stops at the since boundary and rejects invalid timestamps', () => {
  assert.equal(nextNip35Until([100, 95], undefined, 95), null);
  assert.equal(nextNip35Until([100, 95], undefined, 96), null);
  assert.equal(nextNip35Until([], undefined), null);
  assert.equal(nextNip35Until([100, -1], undefined), null);
});

test('checkpoint is stored only after the indexed batch is durable', async () => {
  const order: string[] = [];
  await commitNip35RelayProgress(
    async () => { order.push('flush'); },
    async () => { order.push('checkpoint'); },
  );
  assert.deepEqual(order, ['flush', 'checkpoint']);
});

test('a failed index flush does not advance the checkpoint', async () => {
  let checkpointSaved = false;
  await assert.rejects(
    commitNip35RelayProgress(
      async () => { throw new Error('index unavailable'); },
      async () => { checkpointSaved = true; },
    ),
    /index unavailable/,
  );
  assert.equal(checkpointSaved, false);
});