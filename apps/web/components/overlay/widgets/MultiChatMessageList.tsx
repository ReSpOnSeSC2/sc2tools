"use client";

/**
 * MultiChatMessageList — the presentational core of the multichat
 * overlay. Renders an appearance-driven timeline of chat messages and
 * normalized platform events; used
 * by BOTH the OBS widget (MultiChatWidget) and the Settings live
 * preview (SettingsMultiChatAppearance), so the preview is pixel-
 * honest about what OBS will show.
 *
 * Layout modes:
 *   rows           — single line: chip · badges · name · text
 *   two-line       — name line above the message text (Twitch-app style)
 *   bubbles        — one rounded card per message
 *   framed         — full-width square cards for the classic broadcast look
 *   platform-cards — individual dark cards with a platform accent and label
 *
 * All styling derives from the sanitized ChatAppearance; entry
 * animations are injected once per list (not per row) and respect
 * prefers-reduced-motion.
 */

import { useMemo, type CSSProperties } from "react";
import { fallbackColor, mergeDisplayFeed } from "@/lib/multichat/feed";
import { renderTextWithEmotes } from "@/lib/multichat/emotes";
import {
  chatEventIdentity,
  EVENT_KIND_LABEL,
  type ChatEvent,
} from "@/lib/multichat/events";
import {
  appearanceStyles,
  type ChatAppearance,
} from "@/lib/multichat/appearance";
import type {
  ChatBadge,
  ChatMessage,
  ChatPlatform,
} from "@/lib/multichat/types";
import { formatTime } from "@/lib/i18n/format";

export const PLATFORM_META: Record<
  ChatPlatform,
  { label: string; short: string; color: string; fg: string }
> = {
  twitch: { label: "Twitch", short: "TW", color: "#9146FF", fg: "#fff" },
  kick: { label: "Kick", short: "KK", color: "#53FC18", fg: "#06230a" },
  youtube: { label: "YouTube", short: "YT", color: "#FF0000", fg: "#180000" },
  tiktok: { label: "TikTok", short: "TT", color: "#25F4EE", fg: "#062a2e" },
};

const BADGE_GLYPH: Record<ChatBadge, { glyph: string; title: string }> = {
  owner: { glyph: "♛", title: "Broadcaster" },
  moderator: { glyph: "⚔", title: "Moderator" },
  member: { glyph: "♥", title: "Member / Sub" },
  verified: { glyph: "✓", title: "Verified" },
  vip: { glyph: "◆", title: "VIP" },
};

const ANIMATION_CSS: Record<string, string> = {
  fade: "from { opacity: 0; } to { opacity: 1; }",
  "slide-up": "from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; }",
  "slide-left": "from { opacity: 0; transform: translateX(14px); } to { opacity: 1; transform: none; }",
  pop: "from { opacity: 0; transform: scale(0.85); } to { opacity: 1; transform: scale(1); }",
};

function timeLabel(atMs: number): string {
  const d = new Date(atMs);
  if (Number.isNaN(d.getTime())) return "";
  return formatTime(d, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function MultiChatMessageList({
  messages,
  events = [],
  appearance,
  emptyText,
  translations,
}: {
  /** Oldest → newest; `newestAt` decides which end renders "new". */
  messages: ReadonlyArray<ChatMessage>;
  /** Display-only platform events, merged chronologically with messages. */
  events?: ReadonlyArray<ChatEvent>;
  appearance: ChatAppearance;
  emptyText?: string;
  /** Optional (platform:id) → translated text overlay (useTranslation). */
  translations?: Record<string, string>;
}) {
  const s = useMemo(() => appearanceStyles(appearance), [appearance]);
  const ordered = useMemo(
    () => {
      const merged = mergeDisplayFeed(messages, events, appearance.maxVisible);
      return appearance.newestAt === "top" ? merged.reverse() : merged;
    },
    [messages, events, appearance.maxVisible, appearance.newestAt],
  );

  const listStyle: CSSProperties = {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    justifyContent: appearance.newestAt === "top" ? "flex-start" : "flex-end",
    alignItems: appearance.align === "right" ? "flex-end" : "stretch",
    gap: s.rowGap,
    padding: "10px 12px",
    overflow: "hidden",
    fontFamily: s.fontFamily,
    fontSize: appearance.fontSize,
    lineHeight: s.lineHeight,
  };

  const animation = ANIMATION_CSS[appearance.entryAnimation];

  return (
    <div style={listStyle} data-testid="mc-list">
      {animation ? (
        <style>{`
          .mc-msg { animation: mcEntry 180ms ease-out; }
          @keyframes mcEntry { ${animation} }
          @media (prefers-reduced-motion: reduce) { .mc-msg { animation: none; } }
        `}</style>
      ) : null}
      {ordered.length === 0 && emptyText ? (
        <div
          style={{
            fontSize: Math.max(11, appearance.fontSize - 2),
            color: "rgba(255,255,255,0.45)",
            padding: "6px 2px",
            textShadow: s.textShadow,
          }}
        >
          {emptyText}
        </div>
      ) : (
        ordered.map((row) =>
          row.rowType === "message" ? (
            <MessageRow
              key={`message:${row.item.platform}:${row.item.id}`}
              message={row.item}
              appearance={appearance}
              textShadow={s.textShadow}
              fontWeight={s.fontWeight}
              translated={
                translations?.[`${row.item.platform}:${row.item.id}`]
              }
            />
          ) : (
            <EventRow
              key={`event:${chatEventIdentity(row.item)}`}
              event={row.item}
              appearance={appearance}
              textShadow={s.textShadow}
            />
          ),
        )
      )}
    </div>
  );
}

function EventRow({
  event,
  appearance,
  textShadow,
}: {
  event: ChatEvent;
  appearance: ChatAppearance;
  textShadow: string | undefined;
}) {
  const meta = PLATFORM_META[event.platform];
  const kind = EVENT_KIND_LABEL[event.kind];
  const alignSelf =
    appearance.align === "right" ? ("flex-end" as const) : "stretch";
  const accessibleDetail = [
    `${meta.label} ${kind}`,
    event.user,
    event.detail,
    event.amount,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div
      className="mc-msg"
      data-testid="mc-event-row"
      aria-label={accessibleDetail}
      style={{
        flexShrink: 0,
        alignSelf,
        width: appearance.align === "right" ? "min(92%, 520px)" : undefined,
        maxWidth: "100%",
        borderRadius: 8,
        border: `1px solid ${meta.color}66`,
        borderLeft: `4px solid ${meta.color}`,
        background: `linear-gradient(90deg, ${meta.color}20, rgba(255,255,255,0.055))`,
        padding: "6px 9px",
        color: "var(--ov-text, rgba(255,255,255,0.92))",
        textShadow,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent:
            appearance.align === "right" ? "flex-end" : undefined,
          gap: 6,
          flexWrap: "wrap",
        }}
      >
        {appearance.showTimestamps ? (
          <span
            style={{
              color: "rgba(255,255,255,0.45)",
              fontSize: Math.max(9, appearance.fontSize - 4),
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {timeLabel(event.atMs)}
          </span>
        ) : null}
        {appearance.showPlatformChips ? (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              minWidth: Math.round(appearance.fontSize * 1.55),
              height: Math.round(appearance.fontSize * 1.05),
              borderRadius: 4,
              fontSize: Math.max(8, Math.round(appearance.fontSize * 0.62)),
              fontWeight: 800,
              letterSpacing: "0.04em",
              background: meta.color,
              color: meta.fg,
            }}
            title={`${meta.label} event`}
            aria-label={`${meta.label} event`}
          >
            {meta.short}
          </span>
        ) : null}
        <span
          style={{
            color: meta.color,
            fontSize: Math.max(9, appearance.fontSize - 3),
            fontWeight: 800,
            letterSpacing: "0.1em",
            textTransform: "uppercase",
          }}
        >
          {kind}
        </span>
        {event.amount ? (
          <span
            style={{
              marginLeft: appearance.align === "right" ? undefined : "auto",
              color: "#f2c66d",
              fontWeight: 800,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {event.amount}
          </span>
        ) : null}
      </div>
      <div
        style={{
          marginTop: 2,
          overflowWrap: "anywhere",
          textAlign: appearance.align === "right" ? "right" : "left",
        }}
      >
        <span style={{ color: fallbackColor(event.user), fontWeight: 750 }}>
          {event.user}
        </span>
        {event.detail ? (
          <span style={{ color: "rgba(255,255,255,0.82)" }}>
            {" "}
            {event.detail}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function MessageRow({
  message,
  appearance,
  textShadow,
  fontWeight,
  translated,
}: {
  message: ChatMessage;
  appearance: ChatAppearance;
  textShadow: string | undefined;
  fontWeight: number;
  /** Translated text — rendered in place of the original, marked 🌐. */
  translated?: string;
}) {
  const meta = PLATFORM_META[message.platform];
  const platformCard = appearance.layout === "platform-cards";
  const nameColor =
    appearance.usernameStyle === "white"
      ? "rgba(255,255,255,0.95)"
      : appearance.usernameStyle === "uniform"
        ? "var(--ov-accent, #3ec0c7)"
        : message.color || fallbackColor(message.user);

  const chip = appearance.showPlatformChips ? (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        minWidth: Math.round(appearance.fontSize * 1.55),
        height: platformCard ? undefined : Math.round(appearance.fontSize * 1.05),
        padding: platformCard ? "2px 0.55em" : undefined,
        borderRadius: 4,
        fontSize: platformCard
          ? Math.max(10, Math.round(appearance.fontSize * 0.6))
          : Math.max(8, Math.round(appearance.fontSize * 0.62)),
        fontWeight: 800,
        letterSpacing: "0.04em",
        flexShrink: 0,
        background: platformCard ? `${meta.color}29` : meta.color,
        color: platformCard ? "#f1f5fa" : meta.fg,
        transform: "translateY(-1px)",
      }}
      title={meta.label}
      aria-label={meta.label}
    >
      {platformCard ? meta.label : meta.short}
    </span>
  ) : null;

  const badges = appearance.showBadges
    ? message.badges.map((b, i) => (
        <span
          key={`${b}${i}`}
          title={BADGE_GLYPH[b]?.title}
          style={{
            color: "rgba(255,255,255,0.75)",
            fontSize: Math.max(9, appearance.fontSize - 3),
            flexShrink: 0,
            textShadow,
          }}
        >
          {BADGE_GLYPH[b]?.glyph}
        </span>
      ))
    : null;

  const timestamp = appearance.showTimestamps ? (
    <span
      style={{
        color: "rgba(255,255,255,0.4)",
        fontSize: Math.max(9, appearance.fontSize - 4),
        flexShrink: 0,
        fontVariantNumeric: "tabular-nums",
        textShadow,
      }}
    >
      {timeLabel(message.atMs)}
    </span>
  ) : null;

  const name = (
    <span style={{ color: nameColor, fontWeight: 700, textShadow, minWidth: 0, overflowWrap: "anywhere" }}>
      {message.user}
    </span>
  );

  // Emote images swap `code` occurrences for CDN <img>s — original
  // text only: a translated line no longer contains the codes.
  const plainBody =
    !translated && appearance.emoteImages && message.emotes?.length
      ? renderTextWithEmotes(message.text, message.emotes).map((seg, i) =>
          typeof seg === "string" ? (
            seg
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- emote CDN asset in an OBS source; next/image is unavailable/pointless here
            <img
              key={`${seg.code}-${i}`}
              src={seg.url}
              alt={seg.code}
              title={seg.code}
              loading="lazy"
              style={{
                height: "1.3em",
                verticalAlign: "middle",
                display: "inline-block",
              }}
            />
          ),
        )
      : message.text;

  const text = (
    <span
      style={{
        color: appearance.messageColor,
        overflowWrap: "anywhere",
        fontWeight,
        textShadow,
      }}
      title={translated ? message.text : undefined}
    >
      {translated ? (
        <>
          <span aria-hidden style={{ opacity: 0.6, marginRight: 3 }}>🌐</span>
          {translated}
        </>
      ) : (
        plainBody
      )}
    </span>
  );

  const alignSelf =
    appearance.align === "right" ? ("flex-end" as const) : undefined;

  if (appearance.layout === "rows") {
    return (
      <div
        className="mc-msg"
        style={{
          flexShrink: 0,
          display: "flex",
          alignItems: "baseline",
          gap: 6,
          flexWrap: "wrap",
          alignSelf,
          justifyContent: appearance.align === "right" ? "flex-end" : undefined,
        }}
      >
        {timestamp}
        {chip}
        {badges}
        {name}
        <span style={{ color: "rgba(255,255,255,0.55)", textShadow }}>:</span>
        {text}
      </div>
    );
  }

  const twoLine = (
    <div style={{ minWidth: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: 6,
          flexWrap: "wrap",
          justifyContent: appearance.align === "right" ? "flex-end" : undefined,
        }}
      >
        {timestamp}
        {chip}
        {badges}
        {name}
      </div>
      <div
        style={{
          marginTop: platformCard ? 4 : 2,
          textAlign: appearance.align === "right" ? "right" : "left",
        }}
      >
        {text}
      </div>
    </div>
  );

  if (platformCard) {
    return (
      <div
        className="mc-msg"
        data-testid="mc-message-card"
        style={{
          alignSelf,
          flexShrink: 0,
          width: "100%",
          boxSizing: "border-box",
          background: "linear-gradient(110deg, #141e29f7, #0b111bf7 76%)",
          border: `1px solid ${meta.color}66`,
          borderInlineStart: `3px solid ${meta.color}`,
          borderRadius: 6,
          boxShadow: "0 2px 6px #03060a80, inset 0 1px 0 #ffffff0d",
          padding: "0.36em 0.58em 0.4em",
        }}
      >
        {twoLine}
      </div>
    );
  }

  if (appearance.layout === "framed") {
    return (
      <div
        className="mc-msg"
        style={{
          flexShrink: 0,
          alignSelf,
          width: "100%",
          boxSizing: "border-box",
          border: "1px solid #314328",
          borderRadius: 0,
          padding: "8px 10px",
        }}
      >
        {twoLine}
      </div>
    );
  }

  if (appearance.layout === "bubbles") {
    return (
      <div
        className="mc-msg"
        style={{
          flexShrink: 0,
          alignSelf: alignSelf ?? "flex-start",
          maxWidth: "92%",
          background: "rgba(255,255,255,0.07)",
          border: "1px solid rgba(255,255,255,0.09)",
          borderRadius: 10,
          padding: "6px 10px",
        }}
      >
        {twoLine}
      </div>
    );
  }

  // two-line
  return (
    <div className="mc-msg" style={{ alignSelf, flexShrink: 0 }}>
      {twoLine}
    </div>
  );
}
