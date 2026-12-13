"use strict";

const { TwitchAutomationProviderError } = require("./twitchAutomationProvider");
const { clip } = require("./twitchAutomationPolicy");
const { TWITCH_STARCRAFT_GAME_ID } = require("./sc2Categories");

/** @typedef {import('./twitchAutomationProvider').Grant} Grant */
/** @typedef {{id:string,user_id:string,type:string,started_at:string}} HelixStream */
/** @typedef {{id:string,user_id:string,stream_id:string|null,type:string}} HelixVideo */
/** @typedef {{id:string,broadcaster_id:string,game_id:string,title:string,created_at:string}} HelixClip */
/** @typedef {{clip_id:string,landscape_download_url?:string|null,portrait_download_url?:string|null}} HelixClipDownloads */
/** @template Row @typedef {{data?: Row[]}|null} HelixResponse */

/** @param {unknown} id @returns {id is string} */
const validId = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);

/** @param {unknown} value */
function downloadUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
      (url.hostname === "clips.twitchcdn.net" || url.hostname.endsWith(".clips.twitchcdn.net")) ? url.href : null;
  } catch { return null; }
}

class TwitchClipProvider {
  /** @param {import('./twitchAutomationProvider').TwitchAutomationProvider} transport */
  constructor(transport) { this.transport = transport; }

  /** @param {Grant} grant */
  async currentBroadcast(grant) {
    const id = encodeURIComponent(grant.platformUserId);
    /** @type {HelixResponse<HelixStream>} */
    const streams = await this.transport.request(grant, `streams?user_id=${id}`, "GET");
    const live = streams?.data?.find(row =>
      row.user_id === grant.platformUserId && row.type === "live" && validId(row.id));
    if (!live) return null;
    const started = Date.parse(live.started_at);
    if (!Number.isFinite(started)) return null;
    /** @type {HelixResponse<HelixVideo>} */
    const videos = await this.transport.request(grant, `videos?user_id=${id}&type=archive&first=5`, "GET");
    const vod = videos?.data?.find(video => video.user_id === grant.platformUserId
      && video.stream_id === live.id && video.type === "archive" && validId(video.id));
    // A live channel may not have a published archive. Keep that distinct
    // from offline and never substitute a previous broadcast's video.
    return { started, vodId: vod?.id ?? null };
  }

  /** @param {Grant} grant @param {{vodId:string,end:number,duration:number,title:string}} input */
  async create(grant, input) {
    const query = new URLSearchParams({ broadcaster_id: grant.platformUserId, editor_id: grant.platformUserId,
      vod_id: input.vodId, vod_offset: String(input.end), duration: String(input.duration), title: input.title });
    const body = await this.transport.request(grant, `videos/clips?${query}`, "POST", undefined, undefined, 202);
    if (!validId(body?.data?.[0]?.id)) throw new TwitchAutomationProviderError("twitch_clip_receipt_incomplete", 502, true);
    return String(body.data[0].id);
  }

  /** @param {Grant} grant @param {string} clipId */
  async confirmed(grant, clipId) {
    /** @type {HelixResponse<HelixClip>} */
    const body = await this.transport.request(grant, `clips?id=${encodeURIComponent(clipId)}`, "GET");
    return !!body?.data?.some(row => row.id === clipId && row.broadcaster_id === grant.platformUserId);
  }

  /** Only Twitch can supply the channel, category and clip title. Never use
   * creator_id here: a viewer can make a clip of someone else's broadcast.
   * @param {Grant} grant @param {string|{from:number,to:number}|null} selection Null selects popular clips of any age. */
  async wallClips(grant, selection) {
    const single = typeof selection === "string";
    const query = new URLSearchParams(single ? { id: selection } : {
      broadcaster_id: grant.platformUserId, first: "100",
      ...(selection && { started_at: new Date(selection.from).toISOString(), ended_at: new Date(selection.to).toISOString() }),
    });
    /** @type {HelixResponse<HelixClip>} */
    // A full page of 100 Helix rows includes thumbnail and embed URLs.
    // Keep the smaller default response limit for single-clip verification.
    const body = await this.transport.request(grant, `clips?${query}`, "GET", undefined, single ? undefined : 256 * 1024);
    if (!Array.isArray(body?.data)) throw new TwitchAutomationProviderError("twitch_clip_response_invalid", 502, false);
    const seen = new Set();
    return body.data.flatMap(row => {
      if (!validId(row?.id) || seen.has(row.id) || row.broadcaster_id !== grant.platformUserId
          || row.game_id !== TWITCH_STARCRAFT_GAME_ID || (single && row.id !== selection)) return [];
      const title = typeof row.title === "string" && clip(row.title, 100);
      const at = Date.parse(row.created_at);
      if (!title || (!single && !Number.isFinite(at)) || (!single && selection && !(at >= selection.from && at <= selection.to))) return [];
      seen.add(row.id);
      return [{ clipId: row.id, title, at }];
    }).sort((a, b) => b.at - a.at).slice(0, 20);
  }

  /** @param {Grant} grant @param {string} clipId */
  async downloads(grant, clipId) {
    const query = new URLSearchParams({ broadcaster_id: grant.platformUserId, editor_id: grant.platformUserId, clip_id: clipId });
    /** @type {HelixResponse<HelixClipDownloads>} */
    const body = await this.transport.request(grant, `clips/downloads?${query}`, "GET");
    const row = body?.data?.find(item => item.clip_id === clipId);
    return { landscape: downloadUrl(row?.landscape_download_url), portrait: downloadUrl(row?.portrait_download_url) };
  }
}

module.exports = { TwitchClipProvider, validId };
