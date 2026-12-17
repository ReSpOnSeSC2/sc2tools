"use client";

// useMultiChat — wires the four platform engines to one merged feed.
//
// Engines push into a ref'd buffer; a 250 ms flush interval batches
// them into React state so a busy chat (Twitch raids…) doesn't
// re-render the OBS source per message. Statuses update immediately —
// they're low-frequency and the setup screen wants them live.

import { useOverlayPreview } from "@/lib/overlayPreviewContext";
import { useEffect, useRef, useState } from "react";
import { appendEvents, EVENT_CAP, type ChatEvent } from "./events";
import { appendMessages, FEED_CAP } from "./feed";
import { createKickChat } from "./kick";
import { createTikTokChat } from "./tiktok";
import { createTwitchChat } from "./twitch";
import { createYoutubeChat } from "./youtube";
import { createOfficialPlatformEvents } from "./official";
import type {
  ChatEngine,
  ChatMessage,
  ChatPlatform,
  MultichatConfig,
  PlatformState,
} from "./types";

const FLUSH_INTERVAL_MS = 250;

export interface MultiChatState {
  messages: ChatMessage[];
  /** Platform events (subs, raids, gifts…) — capped, deduped, in arrival order. */
  events: ChatEvent[];
  statuses: Partial<Record<ChatPlatform, { state: PlatformState; detail?: string }>>;
  /** True when at least one platform is enabled + configured. */
  active: boolean;
}

export function useMultiChat(args: {
  apiBase: string;
  token: string;
  config: MultichatConfig | null;
  includeOfficialEvents?: boolean;
}): MultiChatState {
  const { apiBase, token, config, includeOfficialEvents = true } = args;
  const eventToken = includeOfficialEvents ? token : "";
  const preview = useOverlayPreview();
  const enabled = !preview && Boolean(token || config);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [statuses, setStatuses] = useState<MultiChatState["statuses"]>({});
  const [active, setActive] = useState(false);
  const bufferRef = useRef<ChatMessage[]>([]);
  const eventBufferRef = useRef<ChatEvent[]>([]);

  // The authenticated feed can deliver subscribers before the first public
  // chat config resolves. Keep its connection and unflushed batch alive across
  // that load and subsequent channel edits, scoped to this overlay owner.
  useEffect(() => {
    if (!enabled) return;
    const official = eventToken
      ? createOfficialPlatformEvents({
          apiBase,
          token: eventToken,
          onEvent: (event) => eventBufferRef.current.push(event),
        })
      : null;
    const flush = setInterval(() => {
      if (bufferRef.current.length > 0) {
        const batch = bufferRef.current;
        bufferRef.current = [];
        setMessages((prev) => appendMessages(prev, batch, FEED_CAP));
      }
      if (eventBufferRef.current.length > 0) {
        const batch = eventBufferRef.current;
        eventBufferRef.current = [];
        setEvents((prev) => appendEvents(prev, batch, EVENT_CAP));
      }
    }, FLUSH_INTERVAL_MS);

    return () => {
      clearInterval(flush);
      official?.close();
      bufferRef.current = [];
      eventBufferRef.current = [];
      setMessages([]);
      setEvents([]);
    };
  }, [apiBase, token, enabled, eventToken]);

  useEffect(() => {
    if (!enabled || !config) {
      setActive(false);
      return;
    }
    const engines: ChatEngine[] = [];
    let retired = false;
    const onMessage = (m: ChatMessage) => {
      if (!retired) bufferRef.current.push(m);
    };
    const onEvent = (e: ChatEvent) => {
      if (!retired) eventBufferRef.current.push(e);
    };
    const statusFor =
      (platform: ChatPlatform) => (state: PlatformState, detail?: string) => {
        if (retired) return;
        setStatuses((prev) => ({ ...prev, [platform]: { state, detail } }));
      };

    if (config?.twitch?.enabled && config.twitch.channel) {
      engines.push(
        createTwitchChat({
          channel: config.twitch.channel,
          callbacks: { onMessage, onEvent, onStatus: statusFor("twitch") },
        }),
      );
    }
    if (config?.kick?.enabled && config.kick.chatroomId) {
      engines.push(
        createKickChat({
          chatroomId: config.kick.chatroomId,
          apiBase,
          token,
          callbacks: { onMessage, onEvent, onStatus: statusFor("kick") },
        }),
      );
    }
    if (config?.youtube?.enabled && config.youtube.channel) {
      engines.push(
        createYoutubeChat({
          apiBase,
          token,
          channel: config.youtube.channel,
          callbacks: { onMessage, onEvent, onStatus: statusFor("youtube") },
        }),
      );
    }
    if (config?.tiktok?.enabled && config.tiktok.username) {
      engines.push(
        createTikTokChat({
          apiBase,
          token,
          username: config.tiktok.username,
          callbacks: { onMessage, onEvent, onStatus: statusFor("tiktok") },
        }),
      );
    }
    // The separate official feed must never mask a direct chat outage.
    setActive(engines.length > 0);

    return () => {
      retired = true;
      for (const engine of engines) engine.close();
      setStatuses({});
    };
  }, [apiBase, token, config, enabled]);

  return { messages, events, statuses, active };
}
