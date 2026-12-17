import { io, type Socket } from "socket.io-client";
import { isChatEventKind, type ChatEvent } from "./events";
import type { ChatEngine, ChatPlatform } from "./types";

const PLATFORMS = new Set<ChatPlatform>([
  "twitch",
  "kick",
  "youtube",
  "tiktok",
]);

/** Validate the signed server event before it enters any alert/audio surface. */
export function parseOfficialPlatformEvent(value: unknown): ChatEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const platform = raw.platform as ChatPlatform;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const user = typeof raw.user === "string" ? raw.user.trim() : "";
  const detail = typeof raw.detail === "string" ? raw.detail.trim() : "";
  const atMs = Number(raw.atMs);
  const receivedAtMs = Number(raw.receivedAtMs);
  if (
    !PLATFORMS.has(platform)
    || !id
    || id.length > 240
    || !isChatEventKind(raw.kind)
    || !user
    || !Number.isFinite(atMs)
  ) return null;
  return {
    platform,
    id,
    kind: raw.kind,
    user: user.slice(0, 120),
    detail: detail.slice(0, 300),
    ...(typeof raw.amount === "string" && raw.amount
      ? { amount: raw.amount.slice(0, 100) }
      : {}),
    atMs: Math.trunc(atMs),
    ...(Number.isFinite(receivedAtMs) && receivedAtMs > 0
      ? { receivedAtMs: Math.trunc(receivedAtMs) }
      : {}),
    // This parser is fed only by the authenticated server replay/live socket.
    // Defaulting here keeps origin-aware coalescing safe across API upgrades.
    official: true,
    ...(raw.replayed === true ? { replayed: true } : {}),
    ...(typeof raw.updateKey === "string" && raw.updateKey
      ? { updateKey: raw.updateKey.slice(0, 240) }
      : {}),
    ...(Number.isFinite(Number(raw.updateVersion))
      ? { updateVersion: Math.max(0, Math.trunc(Number(raw.updateVersion))) }
      : {}),
    ...(typeof raw.dedupeKey === "string" && raw.dedupeKey
      ? { dedupeKey: raw.dedupeKey.slice(0, 240) }
      : {}),
    ...(Number.isFinite(Number(raw.dedupeWindowMs))
      ? {
        dedupeWindowMs: Math.max(
          0,
          Math.min(10 * 60 * 1000, Math.trunc(Number(raw.dedupeWindowMs))),
        ),
      }
      : {}),
  };
}

/**
 * Official OAuth notifications share the overlay's existing Socket.io trust
 * boundary. This engine reports only events; direct chat engines retain their
 * own connection-status dots.
 */
export function createOfficialPlatformEvents(args: {
  apiBase: string;
  token: string;
  onEvent(event: ChatEvent): void;
  socketFactory?: typeof io;
}): ChatEngine {
  const makeSocket = args.socketFactory || io;
  const socket: Socket = makeSocket(args.apiBase, {
    auth: { overlayToken: args.token },
    transports: ["websocket", "polling"],
    tryAllTransports: true,
    reconnection: true,
  });
  // Socket.IO retries transport drops, but a namespace handshake rejection
  // (such as a temporary DB outage) leaves this socket inactive indefinitely.
  // Retry only those inactive sockets. The server replays on every connect.
  let closed = false;
  let attempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const clearRetry = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  };
  const onConnect = () => {
    attempts = 0;
    clearRetry();
  };
  const retryInactive = () => {
    if (closed || socket.active || socket.connected || retryTimer !== undefined) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempts++, 5));
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!closed && !socket.active && !socket.connected) socket.connect();
    }, delay);
  };
  const onConnectError = (error: Error) => {
    if (error.message === "invalid_overlay_token" || error.message === "overlay_token_replaced") {
      close();
    } else {
      retryInactive();
    }
  };
  const onConfig = (config: { replacedBy?: boolean }) => {
    if (config?.replacedBy === true) close();
  };
  const onPlatformEvent = (value: unknown) => {
    const event = parseOfficialPlatformEvent(value);
    if (!closed && event) args.onEvent(event);
  };
  function close() {
    if (closed) return;
    closed = true;
    clearRetry();
    socket.off("connect", onConnect);
    socket.off("connect_error", onConnectError);
    socket.off("disconnect", retryInactive);
    socket.off("overlay:config", onConfig);
    socket.off("overlay:platformEvent", onPlatformEvent);
    socket.disconnect();
  }
  socket.on("connect", onConnect);
  socket.on("connect_error", onConnectError);
  socket.on("disconnect", retryInactive);
  socket.on("overlay:config", onConfig);
  socket.on("overlay:platformEvent", onPlatformEvent);
  return { close };
}
