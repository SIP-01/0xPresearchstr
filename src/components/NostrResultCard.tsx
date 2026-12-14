import { Link } from 'react-router-dom';
import type { NostrEvent, NostrMetadata } from '@nostrify/nostrify';
import { verifyEvent } from 'nostr-tools/pure';
import { MessageSquare, Repeat2, Heart, FileText, User, Magnet } from 'lucide-react';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { useAuthor } from '@/hooks/useAuthor';
import { cn } from '@/lib/utils';
import { sanitizeUrl } from '@/lib/sanitizeUrl';
import { parseNip35Torrent } from '@/lib/nip35';
import {
  kindLabel,
  getTitle,
  getSummary,
  eventToNip19,
  timeAgo,
  truncateText,
  npubShort,
} from '@/lib/nostrHelpers';

interface NostrResultCardProps {
  event: NostrEvent;
  className?: string;
}

export function NostrResultCard({ event, className }: NostrResultCardProps) {
  const author = useAuthor(event.pubkey);
  const metadata: NostrMetadata | undefined = author.data?.metadata;

  const nip19Id = eventToNip19(event);
  const displayName = metadata?.name || metadata?.display_name || npubShort(event.pubkey);
  const avatar = metadata?.picture ? sanitizeUrl(metadata.picture) : '';
  const torrent = event.kind === 2003 && verifyEvent(event as Parameters<typeof verifyEvent>[0])
    ? parseNip35Torrent(event)
    : null;

  if (event.kind === 2003) {
    if (!torrent) return null;
    return <TorrentResultCard event={event} nip19Id={nip19Id} displayName={displayName} torrent={torrent} className={className} />;
  }

  // Render based on kind
  if (event.kind === 0) {
    return <ProfileResultCard event={event} metadata={metadata} avatar={avatar} nip19Id={nip19Id} className={className} />;
  }

  if (event.kind === 30023) {
    return (
      <ArticleResultCard
        event={event}
        metadata={metadata}
        displayName={displayName}
        avatar={avatar}
        nip19Id={nip19Id}
        className={className}
      />
    );
  }

  // Default: note or other kind
  return (
    <NoteResultCard
      event={event}
      metadata={metadata}
      displayName={displayName}
      avatar={avatar}
      nip19Id={nip19Id}
      className={className}
    />
  );
}

/* ─── Profile result ─── */
function ProfileResultCard({ event, metadata, avatar, nip19Id, className }: {
  event: NostrEvent;
  metadata: NostrMetadata | undefined;
  avatar: string;
  nip19Id: string;
  className?: string;
}) {
  let parsedMeta: NostrMetadata | undefined = metadata;
  if (!parsedMeta) {
    try {
      parsedMeta = JSON.parse(event.content) as NostrMetadata;
    } catch {
      // ignore
    }
  }

  const name = parsedMeta?.name || parsedMeta?.display_name || npubShort(event.pubkey);
  const about = parsedMeta?.about || '';
  const profilePic = parsedMeta?.picture ? sanitizeUrl(parsedMeta.picture) : avatar;
  const nip05 = parsedMeta?.nip05;

  return (
    <Link to={`/${nip19Id}`} className={cn('block group', className)}>
      <div className="flex items-start gap-4 p-4 rounded-xl border border-border/50 bg-card hover:border-primary/30 hover:bg-card/80 transition-all duration-200">
        <Avatar size="lg" className="shrink-0 ring-2 ring-primary/10">
          {profilePic && <AvatarImage src={profilePic} alt={name} />}
          <AvatarFallback><User className="w-5 h-5" /></AvatarFallback>
        </Avatar>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="font-semibold text-foreground group-hover:text-primary transition-colors truncate">
              {name}
            </span>
            <Badge variant="outline" className="text-[10px] shrink-0 border-nostr/30 text-nostr">
              Profile
            </Badge>
          </div>
          {nip05 && (
            <p className="text-xs text-muted-foreground font-mono mb-1.5 truncate">{nip05}</p>
          )}
          {about && (
            <p className="text-sm text-muted-foreground line-clamp-2">{about}</p>
          )}
        </div>
      </div>
    </Link>
  );
}

/* ─── Article result ─── */
function ArticleResultCard({ event, displayName, avatar, nip19Id, className }: {
  event: NostrEvent;
  metadata: NostrMetadata | undefined;
  displayName: string;
  avatar: string;
  nip19Id: string;
  className?: string;
}) {
  const title = getTitle(event) || 'Untitled Article';
  const summary = getSummary(event) || truncateText(event.content, 200);

  return (
    <Link to={`/${nip19Id}`} className={cn('block group', className)}>
      <div className="p-4 rounded-xl border border-border/50 bg-card hover:border-primary/30 hover:bg-card/80 transition-all duration-200">
        <div className="flex items-center gap-2 mb-2.5">
          <Avatar size="sm" className="shrink-0">
            {avatar && <AvatarImage src={avatar} alt={displayName} />}
            <AvatarFallback>{displayName.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
          <span className="text-sm text-muted-foreground truncate">{displayName}</span>
          <span className="text-xs text-muted-foreground/60">{timeAgo(event.created_at)}</span>
          <Badge variant="outline" className="text-[10px] ml-auto shrink-0 border-nostr/30 text-nostr">
            <FileText className="w-3 h-3 mr-0.5" />
            Article
          </Badge>
        </div>
        <h3 className="font-semibold text-foreground group-hover:text-primary transition-colors mb-1.5 line-clamp-2">
          {title}
        </h3>
        {summary && (
          <p className="text-sm text-muted-foreground line-clamp-3">{truncateText(summary, 300)}</p>
        )}
        <EventMeta event={event} />
      </div>
    </Link>
  );
}

/* ─── Note result ─── */
function NoteResultCard({ event, displayName, avatar, nip19Id, className }: {
  event: NostrEvent;
  metadata: NostrMetadata | undefined;
  displayName: string;
  avatar: string;
  nip19Id: string;
  className?: string;
}) {
  return (
    <Link to={`/${nip19Id}`} className={cn('block group', className)}>
      <div className="p-4 rounded-xl border border-border/50 bg-card hover:border-primary/30 hover:bg-card/80 transition-all duration-200">
        <div className="flex items-center gap-2 mb-2.5">
          <Avatar size="sm" className="shrink-0">
            {avatar && <AvatarImage src={avatar} alt={displayName} />}
            <AvatarFallback>{displayName.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
          <span className="text-sm text-muted-foreground truncate">{displayName}</span>
          <span className="text-xs text-muted-foreground/60">{timeAgo(event.created_at)}</span>
          {event.kind !== 1 && (
            <Badge variant="outline" className="text-[10px] ml-auto shrink-0 border-nostr/30 text-nostr">
              {kindLabel(event.kind)}
            </Badge>
          )}
        </div>
        <p className="text-sm text-foreground/90 leading-relaxed line-clamp-4 whitespace-pre-wrap break-words">
          {truncateText(event.content, 400)}
        </p>
        <EventMeta event={event} />
      </div>
    </Link>
  );
}


/* ─── NIP-35 torrent ─── */
function TorrentResultCard({ event, nip19Id, displayName, torrent, className }: {
  event: NostrEvent;
  nip19Id: string;
  displayName: string;
  torrent: NonNullable<ReturnType<typeof parseNip35Torrent>>;
  className?: string;
}) {
  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
  };
  const totalBytes = torrent.files.reduce((sum, file) => sum + file.size, 0);

  return (
    <article className={cn('rounded-xl border border-border/50 bg-card p-4', className)}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{displayName}</span>
        <span>·</span>
        <span>{timeAgo(event.created_at)}</span>
        <Badge variant="outline" className="ml-auto border-nostr/30 text-nostr">NIP-35 Torrent</Badge>
      </div>
      <Link to={`/${nip19Id}`} className="font-semibold text-foreground hover:text-primary">{torrent.title}</Link>
      {torrent.description && <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-sm text-muted-foreground">{torrent.description}</p>}
      <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground">
        <span>{torrent.files.length} file(s)</span>
        {totalBytes > 0 && <span>· {formatBytes(totalBytes)}</span>}
        {torrent.categories.map((tag) => <span key={tag} className="text-primary/70">#{tag}</span>)}
      </div>
      {torrent.files.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
          {torrent.files.slice(0, 4).map((file) => <li key={file.path} className="flex justify-between gap-3"><span className="min-w-0 truncate">{file.path}</span><span className="shrink-0">{formatBytes(file.size)}</span></li>)}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <a href={torrent.magnetUri} className="inline-flex items-center gap-2 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground" aria-label={`Open magnet for ${torrent.title}`}>
          <Magnet className="h-4 w-4" /> Open magnet
        </a>
        <span className="break-all font-mono text-[10px] text-muted-foreground">{torrent.infoHashV1 ?? `v2:${torrent.infoHashV2?.slice(0, 16) ?? 'unknown'}`}</span>
      </div>
    </article>
  );
}

/* ─── Engagement metrics bar ─── */
function EventMeta({ event }: { event: NostrEvent }) {
  // Extract basic engagement hints from tags if available
  const hashtags = event.tags
    .filter(([n]) => n === 't')
    .map(([, v]) => v)
    .slice(0, 3);

  return (
    <div className="flex items-center gap-4 mt-3 text-xs text-muted-foreground/70">
      <span className="inline-flex items-center gap-1">
        <MessageSquare className="w-3 h-3" />
        <span>Reply</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <Repeat2 className="w-3 h-3" />
        <span>Repost</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <Heart className="w-3 h-3" />
        <span>React</span>
      </span>
      {hashtags.length > 0 && (
        <div className="ml-auto flex items-center gap-1.5">
          {hashtags.map((tag) => (
            <span key={tag} className="text-primary/60 font-mono">#{tag}</span>
          ))}
        </div>
      )}
    </div>
  );
}
