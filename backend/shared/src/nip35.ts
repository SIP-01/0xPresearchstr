/**
 * NIP-35 torrent metadata adapter.
 *
 * Structural validation only: callers must verify the Nostr event signature
 * before treating a parsed listing as publisher-backed. This module never
 * contacts trackers, fetches web seeds, or downloads torrent data.
 */
export const NIP35_KIND = 2003;
const INFO_HASH_V1_RE = /^[0-9a-f]{40}$/i;
const MAX_TAGS = 2_000;
const MAX_FILES = 500;
const MAX_TEXT = 4_000;

export interface Nip35EventLike {
  kind: number;
  tags: string[][];
  content: string;
}

export interface Nip35File {
  path: string;
  size: number;
  sha256?: string;
  piecesRoot?: string;
}

export interface Nip35Torrent {
  title: string;
  infoHashV1: string;
  description: string;
  files: Nip35File[];
  trackers: string[];
  categories: string[];
  externalIds: string[];
  infoHashV2?: string;
  magnetUri: string;
}

function values(tags: string[][], name: string): string[][] {
  return tags.filter((tag) => tag[0] === name);
}

/** Returns null for a duplicated or malformed single-value tag. */
function oneTag(tags: string[][], name: string): string | undefined | null {
  const matches = values(tags, name);
  if (matches.length > 1) return null;
  if (matches.length === 0) return undefined;
  const value = matches[0]?.[1];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function safeTracker(value: string): boolean {
  try {
    const url = new URL(value);
    if (!['udp:', 'http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || host.endsWith('.home.arpa') || host.endsWith('.test') ||
      host.endsWith('.example') || host.endsWith('.invalid') || host.endsWith('.onion')) return false;
    // Avoid embedding IP-literal tracker destinations in a user-opened magnet.
    if (host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) return false;
    return host.includes('.') && host.split('.').every((part) =>
      part.length > 0 && part.length <= 63 && !part.startsWith('-') && !part.endsWith('-') && /^[a-z0-9-]+$/i.test(part),
    );
  } catch {
    return false;
  }
}

/** Parse an NIP-35 event into safe display metadata and a user-openable magnet. */
export function parseNip35Torrent(event: Nip35EventLike): Nip35Torrent | null {
  if (!event || event.kind !== NIP35_KIND || !Array.isArray(event.tags) || event.tags.length > MAX_TAGS ||
    event.tags.some((tag) => !Array.isArray(tag) || tag.length === 0 || tag.some((part) => typeof part !== 'string')) ||
    typeof event.content !== 'string' || event.content.length > MAX_TEXT) return null;

  const title = oneTag(event.tags, 'title');
  const infoHash = oneTag(event.tags, 'x');
  if (!title || title === null || title.length > 200 || !infoHash || infoHash === null || !INFO_HASH_V1_RE.test(infoHash)) return null;

  const files: Nip35File[] = [];
  const filePaths = new Set<string>();
  for (const tag of values(event.tags, 'file')) {
    const path = tag[1]?.trim();
    const sizeText = tag[2];
    if (tag.length < 3 || tag.length > 4 || !path || path.length > 1_024 || !/^\d+$/.test(sizeText ?? '') || filePaths.has(path)) continue;
    const size = Number(sizeText);
    if (!Number.isSafeInteger(size) || size < 0) continue;
    const shaTag = values(event.tags, 'sha256').find((candidate) => candidate[1] === path);
    const sha256 = /^[0-9a-f]{64}$/i.test(shaTag?.[2] ?? '') ? shaTag![2].toLowerCase() : undefined;
    const piecesRoot = /^[0-9a-f]{64}$/i.test(tag[3] ?? '') ? tag[3].toLowerCase() : undefined;
    files.push({ path, size, ...(sha256 ? { sha256 } : {}), ...(piecesRoot ? { piecesRoot } : {}) });
    filePaths.add(path);
    if (files.length >= MAX_FILES) break;
  }

  const trackers = [...new Set(values(event.tags, 'tracker')
    .map((tag) => tag[1])
    .filter((value): value is string => Boolean(value && safeTracker(value))))].slice(0, 24);
  const titleValue = title.toLowerCase();
  const categories = [...new Set([...values(event.tags, 't'), ...values(event.tags, 'category')]
    .map((tag) => tag[1]?.trim().toLowerCase())
    .filter((value) => value !== titleValue)
    .filter((value): value is string => Boolean(value && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value))))].slice(0, 32);
  const externalIds = [...new Set(values(event.tags, 'i')
    .map((tag) => tag[1]?.trim())
    .filter((value): value is string => Boolean(value && !value.toLowerCase().startsWith('btmh:') && value.length <= 200 && /^[a-z0-9_-]+:[^\s]+$/i.test(value))))].slice(0, 64);

  const v2Tags = values(event.tags, 'i')
    .map((tag) => tag[1]?.toLowerCase() ?? '')
    .filter((value) => value.startsWith('btmh:1220'));
  let infoHashV2: string | undefined;
  if (v2Tags.length === 1 && /^[0-9a-f]{64}$/.test(v2Tags[0].slice(9))) infoHashV2 = v2Tags[0].slice(9);

  const magnetParts = [
    'xt=urn:btih:' + infoHash.toLowerCase(),
    ...(infoHashV2 ? ['xt=urn:btmh:1220' + infoHashV2] : []),
    'dn=' + encodeURIComponent(title),
    ...trackers.map((tracker) => 'tr=' + encodeURIComponent(tracker)),
  ];

  return {
    title,
    infoHashV1: infoHash.toLowerCase(),
    description: event.content,
    files,
    trackers,
    categories,
    externalIds,
    infoHashV2,
    magnetUri: 'magnet:?' + magnetParts.join('&'),
  };
}
