import { describe, expect, it } from "vitest";
import { NIP35_KIND, parseNip35Torrent } from "./nip35";

const validEvent = {
  kind: NIP35_KIND,
  content: "A public-domain dataset\nVersion 1",
  tags: [
    ["title", "Example dataset"],
    ["x", "0123456789abcdef0123456789abcdef01234567"],
    ["file", "data/train.jsonl", "1024"],
    ["tracker", "udp://tracker.example.org:1337/announce"],
    ["tracker", "https://tracker.example.org/announce"],
    ["t", "dataset"],
    ["i", "huggingface:example/model"],
  ],
};

describe("NIP-35 kind 2003 adapter", () => {
  it("parses a valid torrent and constructs a complete magnet URI", () => {
    const torrent = parseNip35Torrent(validEvent);
    expect(torrent).toMatchObject({
      title: "Example dataset",
      infoHashV1: "0123456789abcdef0123456789abcdef01234567",
      description: "A public-domain dataset\nVersion 1",
      files: [{ path: "data/train.jsonl", size: 1024 }],
      trackers: ["udp://tracker.example.org:1337/announce", "https://tracker.example.org/announce"],
      categories: ["dataset"],
      externalIds: ["huggingface:example/model"],
    });
    expect(torrent?.magnetUri).toBe(
      "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Example%20dataset&tr=udp%3A%2F%2Ftracker.example.org%3A1337%2Fannounce&tr=https%3A%2F%2Ftracker.example.org%2Fannounce",
    );
  });

  it("rejects non-NIP-35 events and missing required tags", () => {
    expect(parseNip35Torrent({ ...validEvent, kind: 1 })).toBeNull();
    expect(parseNip35Torrent({ ...validEvent, tags: validEvent.tags.filter(([name]) => name !== "title") })).toBeNull();
    expect(parseNip35Torrent({ ...validEvent, tags: validEvent.tags.filter(([name]) => name !== "x") })).toBeNull();
  });

  it("rejects malformed, non-v1, or ambiguous info hashes", () => {
    for (const hash of ["", "abc", "g".repeat(40), "a".repeat(64)]) {
      const tags = validEvent.tags.map((tag) => tag[0] === "x" ? ["x", hash] : tag);
      expect(parseNip35Torrent({ ...validEvent, tags })).toBeNull();
    }
    expect(parseNip35Torrent({ ...validEvent, tags: [...validEvent.tags, ["x", "f".repeat(40)]] })).toBeNull();
  });

  it("ignores malformed optional files and unsafe tracker schemes without losing the torrent", () => {
    const torrent = parseNip35Torrent({
      ...validEvent,
      tags: [...validEvent.tags, ["file", "bad.bin", "1.5"], ["tracker", "javascript:alert(1)"]],
    });
    expect(torrent?.files).toEqual([{ path: "data/train.jsonl", size: 1024 }]);
    expect(torrent?.trackers).toEqual(["udp://tracker.example.org:1337/announce", "https://tracker.example.org/announce"]);
  });

  it("does not invent file size or trackers when they are absent", () => {
    const torrent = parseNip35Torrent({
      ...validEvent,
      tags: validEvent.tags.filter(([name]) => name !== "file" && name !== "tracker"),
    });
    expect(torrent?.files).toEqual([]);
    expect(torrent?.trackers).toEqual([]);
    expect(torrent?.magnetUri).toContain("magnet:?xt=urn:btih:");
  });
  it("parses OpenFace v2-only announcements and preserves provenance metadata", () => {
    const event = {
      kind: NIP35_KIND,
      content: "OpenFace verified model archive",
      tags: [
        ["btmh", "1220" + "b".repeat(64)],
        ["title", "Qwen/Qwen3-0.6B-FP8"],
        ["openface_repo", "model", "Qwen/Qwen3-0.6B-FP8", "", "abc123"],
        ["openface_witness", "1".repeat(64), "eyJzZXEiOjF9"],
        ["t", "openface"],
        ["t", "openface:model:qwen/qwen3-0.6b-fp8"],
        ["file", "model.gguf", "1024", "c".repeat(64), "d".repeat(64)],
        ["webseed", "https://openface.co/ws/model/Qwen/Qwen3-0.6B-FP8/abc123/"],
      ],
    };
    const torrent = parseNip35Torrent(event);
    expect(torrent).toMatchObject({
      title: "Qwen/Qwen3-0.6B-FP8",
      infoHashV2: "b".repeat(64),
      openface: {
        repoType: "model",
        repoId: "Qwen/Qwen3-0.6B-FP8",
        revision: "abc123",
        witnessPublicKey: "1".repeat(64),
      },
      files: [{ path: "model.gguf", size: 1024, piecesRoot: "c".repeat(64), sha256: "d".repeat(64) }],
      webSeeds: ["https://openface.co/ws/model/Qwen/Qwen3-0.6B-FP8/abc123/"],
    });
    expect(torrent?.magnetUri).toContain("xt=urn:btmh:1220");
    expect(torrent?.magnetUri).not.toContain("btih");
  });

});
