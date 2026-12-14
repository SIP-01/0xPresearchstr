import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNip35Torrent } from './nip35.js';

const openFaceEvent = {
  kind: 2003,
  content: 'OpenFace verified model archive: Qwen/Qwen3-0.6B-FP8',
  tags: [
    ['btmh', '1220' + 'b'.repeat(64)],
    ['title', 'Qwen/Qwen3-0.6B-FP8'],
    ['size', '1024'],
    ['d', 'model:Qwen/Qwen3-0.6B-FP8::abc123'],
    ['openface_repo', 'model', 'Qwen/Qwen3-0.6B-FP8', '', 'abc123'],
    ['openface_witness', '1'.repeat(64), 'eyJzZXEiOjF9'],
    ['tracker', 'udp://tracker.example.org:6969/announce'],
    ['webseed', 'https://openface.co/ws/model/Qwen/Qwen3-0.6B-FP8/abc123/'],
    ['t', 'openface'],
    ['t', 'openface:model:qwen/qwen3-0.6b-fp8'],
    ['t', 'model'],
    ['t', 'gguf'],
    ['file', 'model.gguf', '1024', 'c'.repeat(64), 'd'.repeat(64)],
  ],
};

test('parses OpenFace v2-only events and provenance metadata', () => {
  const parsed = parseNip35Torrent(openFaceEvent);
  assert.ok(parsed);
  assert.equal(parsed.infoHashV1, undefined);
  assert.equal(parsed.infoHashV2, 'b'.repeat(64));
  assert.equal(parsed.openface?.repoType, 'model');
  assert.equal(parsed.openface?.repoId, 'Qwen/Qwen3-0.6B-FP8');
  assert.equal(parsed.openface?.revision, 'abc123');
  assert.equal(parsed.openface?.witnessPublicKey, '1'.repeat(64));
  assert.equal(parsed.openface?.witnessRecordBase64, 'eyJzZXEiOjF9');
  assert.deepEqual(parsed.categories, ['openface', 'openface:model:qwen/qwen3-0.6b-fp8', 'model', 'gguf']);
  assert.equal(parsed.files[0]?.piecesRoot, 'c'.repeat(64));
  assert.equal(parsed.files[0]?.sha256, 'd'.repeat(64));
  assert.deepEqual(parsed.webSeeds, ['https://openface.co/ws/model/Qwen/Qwen3-0.6B-FP8/abc123/']);
  assert.match(parsed.magnetUri, /xt=urn:btmh:1220/);
  assert.doesNotMatch(parsed.magnetUri, /btih/);
});

test('parses generic NIP-35 v1 events and optional v2 hash', () => {
  const parsed = parseNip35Torrent({
    kind: 2003,
    content: 'generic torrent',
    tags: [
      ['title', 'Example archive'],
      ['x', 'a'.repeat(40)],
      ['i', 'btmh:1220' + 'b'.repeat(64)],
      ['file', 'archive.bin', '2048'],
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.infoHashV1, 'a'.repeat(40));
  assert.equal(parsed.infoHashV2, 'b'.repeat(64));
  assert.equal(parsed.files[0]?.size, 2048);
});

test('rejects events without a valid v1 or v2 infohash', () => {
  assert.equal(parseNip35Torrent({ ...openFaceEvent, kind: 1 }), null);
  assert.equal(parseNip35Torrent({ ...openFaceEvent, tags: openFaceEvent.tags.filter((tag) => tag[0] !== 'btmh') }), null);
  assert.equal(parseNip35Torrent({ ...openFaceEvent, tags: [...openFaceEvent.tags, ['btmh', '1220' + 'e'.repeat(64)]] }), null);
});

test('does not label the embedded witness as trusted merely because it is present', () => {
  const noWitness = { ...openFaceEvent, tags: openFaceEvent.tags.filter((tag) => tag[0] !== 'openface_witness') };
  const parsed = parseNip35Torrent(noWitness);
  assert.ok(parsed);
  assert.equal(parsed.openface?.witnessPublicKey, undefined);
});
