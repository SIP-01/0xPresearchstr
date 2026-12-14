import assert from 'node:assert/strict';
import test from 'node:test';
import { nextNip35Until, nip35PageFilter } from './nip35-sync.js';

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