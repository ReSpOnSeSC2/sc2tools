import { ExternalLink, ImageOff, Users } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { languageName, liveForLabel, PLATFORM_NAMES, viewerLabel, type LiveStream, type StreamPlayers } from "@/lib/live/streams";

const TWITCH_PREVIEW_REFRESH_MS = 5 * 60_000;

function previewUrl(stream: LiveStream, now: number) {
  const { platform, thumbnailUrl } = stream;
  if (!thumbnailUrl || platform !== "twitch" || !Number.isFinite(now)) return thumbnailUrl;
  // Twitch uses the same URL for new frames. Refresh the image on a shared
  // interval so every list poll or visitor doesn't create a new cache key.
  const url = new URL(thumbnailUrl);
  url.searchParams.set("v", String(Math.floor(now / TWITCH_PREVIEW_REFRESH_MS)));
  return url.href;
}

function PreviewImage({ url, now }: { url?: string; now: number }) {
  const [failedAt, setFailedAt] = useState<number | null>(null);
  if (!url || Object.is(failedAt, now)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-caption text-text-muted">
        <ImageOff aria-hidden className="size-6" />
        Preview unavailable
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- Provider CDN previews are already sized and refresh independently.
    <img
      src={url}
      alt=""
      width={640}
      height={360}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedAt(now)}
      className="h-full w-full object-cover"
    />
  );
}

function PlayerDetails({ players, channel, open, onToggle }: {
  players: StreamPlayers;
  channel: string;
  open: boolean;
  onToggle: () => void;
}) {
  const detailsId = useId();
  return (
    <>
      <button
        type="button"
        aria-label={`Players on ${channel}`}
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={onToggle}
        className="absolute right-2 top-2 z-20 inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/25 bg-zinc-950/90 px-3 text-caption font-semibold text-white hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950"
      >
        <Users aria-hidden className="size-4" />
        Players
      </button>
      <div id={detailsId} hidden={!open} className="absolute inset-x-0 bottom-0 z-20 border-t border-white/20 bg-zinc-950/95 px-4 py-3 text-white">
        <p className="text-caption text-zinc-300">{players.source === "title" ? "Matchup in stream title" : "Channel player"}</p>
        <p className="break-words text-body font-semibold">{players.names.join(" vs ")}</p>
      </div>
    </>
  );
}

/** The channel link covers the card. The player disclosure has its own hit area. */
export function LiveStreamCard({ stream, now }: { stream: LiveStream; now: number }) {
  const [details, setDetails] = useState<"closed" | "hover" | "open">("closed");
  const platform = PLATFORM_NAMES[stream.platform];
  const liveFor = liveForLabel(stream.startedAt, now);
  const preview = previewUrl(stream, now);
  const detailsOpen = Boolean(stream.players && details !== "closed");

  useEffect(() => {
    if (!detailsOpen) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDetails("closed");
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [detailsOpen]);

  return (
    <li
      className="relative flex min-w-0 flex-col rounded-xl border border-line bg-bg-surface transition-colors hover:border-accent/50"
      onPointerEnter={event => {
        if (stream.players && event.pointerType === "mouse") setDetails(previous => previous === "open" ? "open" : "hover");
      }}
      onPointerLeave={event => {
        if (event.pointerType === "mouse") setDetails(previous => previous === "hover" ? "closed" : previous);
      }}
    >
      <div className="relative aspect-video overflow-hidden rounded-t-xl bg-bg">
        <PreviewImage key={stream.thumbnailUrl} url={preview} now={now} />
        {stream.players && (
          <PlayerDetails
            players={stream.players}
            channel={stream.channel}
            open={detailsOpen}
            onToggle={() => setDetails(detailsOpen ? "closed" : "open")}
          />
        )}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={stream.platform === "twitch" ? "accent" : "success"}>{platform}</Badge>
          <Badge variant="neutral">{languageName(stream.language)}</Badge>
          <span className="ml-auto text-caption font-semibold text-text">{viewerLabel(stream.viewers)}</span>
        </div>
        <h3 className="text-body font-semibold text-text">
          <a
            href={stream.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-sm after:absolute after:inset-0 after:z-10 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent"
          >
            <span className="line-clamp-2 break-words">{stream.title || `${stream.channel} on ${platform}`}</span>
            <span className="sr-only"> (opens {platform} in a new tab)</span>
          </a>
        </h3>
        <p className="mt-auto flex items-center gap-1.5 text-caption text-text-muted">
          <span className="truncate">{stream.channel}</span>
          {liveFor && <span className="shrink-0">· live for {liveFor}</span>}
          <ExternalLink aria-hidden className="ml-auto size-4 shrink-0" />
        </p>
      </div>
    </li>
  );
}
