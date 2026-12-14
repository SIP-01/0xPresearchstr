import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNip35Torrent } from './nip35.js';

const event = {
  kind: 2003,
  content: 'Imported from a NostrFace-compatible model archive.',
  tags: [
    ['title', 'Example Model'],
    ['t', 'Example Model'], // legacy title must not be indexed as a category
    ['d', 'example/model'],
    ['x', 'a'.repeat(40)],
    ['i', 'btmh:1220' + 'b'.repeat(64)],
    ['type', 'model'],
    ['category', 'openface'],
    ['category', 'multimodal'],
    ['format', 'gguf'],
    ['file', 'model.gguf', '1024', 'c'.repeat(64)],
    ['sha256', 'model.gguf', 'd'.repeat(64)],
    ['tracker', 'udp://tracker.example.org:6969/announce'],
  ],
};

test('parses NostrFace v1/v2 hashes and model file integrity metadata', () => {
  const parsed = parseNip35Torrent(event);
  assert.ok(parsed);
  assert.equal(parsed.infoHashV1, 'a'.repeat(40));
  assert.equal(parsed.infoHashV2, 'b'.repeat(64));
  assert.equal(parsed.files[0]?.piecesRoot, 'c'.repeat(64));
  assert.equal(parsed.files[0]?.sha256, 'd'.repeat(64));
  assert.deepEqual(parsed.categories, ['openface', 'multimodal']);
  assert.match(parsed.magnetUri, /xt=urn:btmh:1220/);
});

test('rejects malformed or duplicate mandatory NIP-35 tags', () => {
  assert.equal(parseNip35Torrent({ ...event, kind: 1 }), null);
  assert.equal(parseNip35Torrent({ ...event, tags: event.tags.filter((tag) => tag[0] !== 'x') }), null);
  assert.equal(parseNip35Torrent({ ...event, tags: [...event.tags, ['x', 'e'.repeat(40)]] }), null);
});