"use strict";

/**
 * The Stream Dock's ad break notice.
 *
 * A streamer who queues the next game while a break is running plays its
 * opening to viewers who are watching ads. So the server tells the Dock when
 * a break is about to start, when Twitch confirmed it, and how long it runs.
 * The newest notice per user is kept in memory and replayed to a Dock that
 * connects in the middle of a break. Times travel as milliseconds remaining,
 * so the Dock counts down on its own clock.
 *
 * @typedef {"starting" | "running" | "skipped"} NoticePhase
 * @typedef {{ phase: NoticePhase, endsAt: number, lengthSec?: number, confirmed?: boolean, reason?: string }} HeldNotice
 * @typedef {{ phase: NoticePhase, remainingMs: number, lengthSec: number | null, confirmed: boolean, reason: string | null }} AdBreakNotice
 */

const EVENT = "overlay:adBreak";
/** "Ad break over" stays on the Dock this long after the break ends. */
const AFTER_MS = 20_000;
/** A "starting" notice whose break never reported back is dropped this long after its start time. */
const STARTING_GRACE_MS = 30_000;
/** How long the Dock shows why an announced break did not run. */
const SKIPPED_SHOW_MS = 15_000;
const MAX_HELD = 512;

class TwitchAdBreakNotices {
  /** @param {{ io?: { to: (room: string) => { emit: (event: string, payload: unknown) => unknown } }, now?: () => number }} [deps] */
  constructor({ io, now = Date.now } = {}) {
    this.io = io;
    this.now = now;
    /** @type {Map<string, HeldNotice>} */
    this.byUser = new Map();
  }

  /** When a held notice stops being worth showing. @param {HeldNotice} held */
  expiresAt(held) {
    return held.endsAt + (held.phase === "running" ? AFTER_MS : held.phase === "starting" ? STARTING_GRACE_MS : 0);
  }

  /** @param {HeldNotice} held @returns {AdBreakNotice} */
  view(held) {
    return { phase: held.phase, remainingMs: held.endsAt - this.now(), lengthSec: held.lengthSec ?? null,
      confirmed: held.confirmed !== false, reason: held.reason ?? null };
  }

  /** @param {string} userId @param {HeldNotice} held */
  publish(userId, held) {
    const now = this.now();
    for (const [key, row] of this.byUser) if (this.expiresAt(row) <= now) this.byUser.delete(key);
    if (this.byUser.size >= MAX_HELD && !this.byUser.has(userId)) {
      const oldest = this.byUser.keys().next().value;
      if (oldest) this.byUser.delete(oldest);
    }
    this.byUser.set(userId, held);
    const notice = this.view(held);
    this.io?.to(`user:${userId}`).emit(EVENT, notice);
    return notice;
  }

  /** A break was scheduled and starts after the streamer's wait. @param {string} userId @param {number} delayMs */
  starting(userId, delayMs) { return this.publish(userId, { phase: "starting", endsAt: this.now() + delayMs }); }

  /**
   * Twitch started the break, or did not confirm and it may be running.
   * @param {string} userId @param {number} lengthSec @param {boolean} confirmed
   */
  running(userId, lengthSec, confirmed) {
    return this.publish(userId, { phase: "running", endsAt: this.now() + lengthSec * 1000, lengthSec, confirmed });
  }

  /**
   * An announced break did not run. Says nothing unless the Dock was told one
   * was coming, so a break that was never announced stays silent.
   * @param {string} userId @param {string} reason
   */
  skipped(userId, reason) {
    if (this.latest(userId)?.phase !== "starting") return null;
    return this.publish(userId, { phase: "skipped", endsAt: this.now() + SKIPPED_SHOW_MS, reason });
  }

  /** What a Dock that just connected should show, or null. @param {string} userId @returns {AdBreakNotice | null} */
  latest(userId) {
    const held = this.byUser.get(userId);
    if (!held) return null;
    if (this.expiresAt(held) <= this.now()) { this.byUser.delete(userId); return null; }
    return this.view(held);
  }
}

module.exports = { TwitchAdBreakNotices, AD_BREAK_EVENT: EVENT, AD_BREAK_AFTER_MS: AFTER_MS, AD_BREAK_SKIPPED_SHOW_MS: SKIPPED_SHOW_MS };
