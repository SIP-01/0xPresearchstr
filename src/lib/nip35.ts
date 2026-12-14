/**
 * NIP-35 torrent metadata adapter, including OpenFace's kind-2003 profile.
 *
 * Structural validation only: callers must verify the Nostr event signature
 * before treating a parsed listing as publisher-backed. An embedded
 * openface_witness is exposed as provenance data, not declared trusted here.
 * This module never contacts trackers, fetches web seeds, or downloads data.
 */
export const NIP35_KIND = 2003;
const INFO_HASH_V1_RE = /^[0-9a-f]{40}$/i;
const INFO_HASH_V2_RE = /^[0-9a-f]{64}$/i;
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
  infoHashV1?: string;
  infoHashV2?: string;
  description: string;
  files: Nip35File[];
  trackers: string[];
  webSeeds: string[];
  categories: string[];
  externalIds: string[];
  openface?: {
    repoType: 'model' | 'dataset';
    repoId: string;
    subset?: string;
    revision?: string;
    witnessPublicKey?: string;
    witnessRecordBase64?: string;
  };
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
    if (host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) return false;
    return host.includes('.') && host.split('.').every((part) =>
      part.length > 0 && part.length <= 63 && !part.startsWith('-') && !part.endsWith('-') && /^[a-z0-9-]+$/i.test(part),
    );
  } catch {
    return false;
  }
}

function parseOpenFaceRepo(tags: string[][]): Nip35Torrent['openface'] | undefined {
  const repoTags = values(tags, 'openface_repo');
  if (repoTags.length > 1) return undefined;
  const tag = repoTags[0];
  if (!tag || tag.length < 3 || tag.length > 5) return undefined;
  const repoType = tag[1]?.toLowerCase();
  const repoId = tag[2]?.trim();
  if ((repoType !== 'model' && repoType !== 'dataset') || !repoId || repoId.length > 512 ||
    repoId.startsWith('/') || repoId.includes('..') || /[\u0000-\u001f]/.test(repoId)) return undefined;

  const witnesses = values(tags, 'openface_witness');
  const witness = witnesses.length === 1 && witnesses[0]?.length === 3 ? witnesses[0] : undefined;
  const witnessPublicKey = witness && /^[0-9a-f]{64}$/i.test(witness[1] ?? '') ? witness[1].toLowerCase() : undefined;
  const witnessRecordBase64 = witness && /^[A-Za-z0-9+/]+={0,2}$/.test(witness[2] ?? '') && (witness[2]?.length ?? 0) <= 12_000
    ? witness[2]
    : undefined;

  return {
    repoType,
    repoId,
    ...(tag[3]?.trim() ? { subset: tag[3].trim().slice(0, 256) } : {}),
    ...(tag[4]?.trim() ? { revision: tag[4].trim().slice(0, 256) } : {}),
    ...(witnessPublicKey ? { witnessPublicKey } : {}),
    ...(witnessRecordBase64 ? { witnessRecordBase64 } : {}),
  };
}

/** Parse generic NIP-35 and OpenFace kind-2003 events into safe display metadata. */
export function parseNip35Torrent(event: Nip35EventLike): Nip35Torrent | null {
  if (!event || event.kind !== NIP35_KIND || !Array.isArray(event.tags) || event.tags.length > MAX_TAGS ||
    event.tags.some((tag) => !Array.isArray(tag) || tag.length === 0 || tag.some((part) => typeof part !== 'string')) ||
    typeof event.content !== 'string' || event.content.length > MAX_TEXT) return null;

  const title = oneTag(event.tags, 'title');
  if (!title || title === null || title.length > 200) return null;

  const x = oneTag(event.tags, 'x');
  const btmh = oneTag(event.tags, 'btmh');
  const infoHashV1 = x && x !== null && INFO_HASH_V1_RE.test(x) ? x.toLowerCase() : undefined;
  let infoHashV2: string | undefined;
  if (btmh && btmh !== null) {
    const normalized = btmh.toLowerCase().replace(/^btmh:/, '');
    if (/^1220[0-9a-f]{64}$/.test(normalized)) infoHashV2 = normalized.slice(4);
  }
  if ((!infoHashV1 && !infoHashV2) || x === null || btmh === null) return null;

  const files: Nip35File[] = [];
  const filePaths = new Set<string>();
  for (const tag of values(event.tags, 'file')) {
    const path = tag[1]?.trim();
    const sizeText = tag[2];
    if ((tag.length !== 3 && tag.length !== 5) || !path || path.length > 1_024 ||
      !/^\d+$/.test(sizeText ?? '') || filePaths.has(path)) continue;
    const size = Number(sizeText);
    if (!Number.isSafeInteger(size) || size < 0) continue;
    const piecesRoot = tag.length === 5 && INFO_HASH_V2_RE.test(tag[3] ?? '') ? tag[3].toLowerCase() : undefined;
    const sha256 = tag.length === 5 && INFO_HASH_V2_RE.test(tag[4] ?? '') ? tag[4].toLowerCase() : undefined;
    files.push({ path, size, ...(sha256 ? { sha256 } : {}), ...(piecesRoot ? { piecesRoot } : {}) });
    filePaths.add(path);
    if (files.length >= MAX_FILES) break;
  }

  const trackers = [...new Set(values(event.tags, 'tracker')
    .map((tag) => tag[1])
    .filter((value): value is string => Boolean(value && safeTracker(value))))].slice(0, 24);
  const webSeeds = [...new Set(values(event.tags, 'webseed')
    .map((tag) => tag[1]?.trim())
    .filter((value): value is string => {
      if (!value || value.length > 2_048) return false;
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
      } catch { return false; }
    }))].slice(0, 24);

  const titleValue = title.toLowerCase();
  const categories = [...new Set(values(event.tags, 't')
    .map((tag) => tag[1]?.trim().toLowerCase())
    .filter((value) => value !== titleValue)
    .filter((value): value is string => Boolean(value && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(value))))].slice(0, 32);
  const externalIds = [...new Set(values(event.tags, 'i')
    .map((tag) => tag[1]?.trim())
    .filter((value): value is string => Boolean(value && !value.toLowerCase().startsWith('btmh:') && value.length <= 200 && /^[a-z0-9_-]+:[^\s]+$/i.test(value))))].slice(0, 64);

  const openface = parseOpenFaceRepo(event.tags);
  const magnetParts = [
    ...(infoHashV1 ? ['xt=urn:btih:' + infoHashV1] : []),
    ...(infoHashV2 ? ['xt=urn:btmh:1220' + infoHashV2] : []),
    'dn=' + encodeURIComponent(title),
    ...trackers.map((tracker) => 'tr=' + encodeURIComponent(tracker)),
  ];

  return {
    title,
    ...(infoHashV1 ? { infoHashV1 } : {}),
    ...(infoHashV2 ? { infoHashV2 } : {}),
    description: event.content,
    files,
    trackers,
    webSeeds,
    categories,
    externalIds,
    ...(openface ? { openface } : {}),
    magnetUri: 'magnet:?' + magnetParts.join('&'),
  };
}
