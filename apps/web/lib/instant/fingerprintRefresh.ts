import { FORCE_TOKEN_REFRESH, joinUrl, type TokenGetter } from "./httpRetry";
import type { UploadableGame } from "./types";

// The ordinary authenticated API JSON limit is 256 KiB. This request has
// no replay files or gameplay details, and never enters the ingest queue.
const MAX_BYTES = 240 * 1024;
const MAX_GAMES = 8;
const TIMEOUT_MS = 10_000;

interface RefreshDeps {
  getToken: TokenGetter;
  apiBase: string;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
}

function metadata(game: UploadableGame): string | null {
  try {
    const row = JSON.parse(game.json);
    if (row?.gameId !== game.gameId || row.matchFormat !== "1v1" || row.playerCount !== 2
      || row.isResumedFromReplay || !row.myDisplayName || !row.playSignatureSha256
      || !row.myToonHandle || !row.opponent?.toonHandle
      || !row.myPlaySignature?.actions?.flow || !row.opponent.playSignature?.actions?.flow) return null;
    const { gameId, myToonHandle, myRace, myDisplayName, myPlaySignature, playSignatureSha256 } = row;
    const { toonHandle, race, playSignature } = row.opponent;
    return JSON.stringify({ gameId, myToonHandle, myRace, myDisplayName, myPlaySignature, playSignatureSha256,
      opponent: { toonHandle, race, playSignature } });
  } catch {
    return null;
  }
}

async function send(items: string[], deps: RefreshDeps): Promise<boolean> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  deps.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, TIMEOUT_MS);
  try {
    for (const options of [undefined, FORCE_TOKEN_REFRESH]) {
      const token = await deps.getToken(options);
      if (!token || deps.signal?.aborted || controller.signal.aborted) return false;
      const res = await deps.fetchImpl(joinUrl(deps.apiBase, "/v1/games/fingerprints"), {
        method: "POST", cache: "no-store", signal: controller.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: `{"games":[${items.join(",")}]}`,
      });
      if (res.status !== 401) return res.ok;
    }
  } catch {
    // A later re-import can safely retry an interrupted metadata update.
  } finally {
    clearTimeout(timer);
    deps.signal?.removeEventListener("abort", abort);
  }
  return false;
}

/** Repair only existing rows explicitly flagged by the owner's API. A failed
 * repair cannot turn a previously stored game into a fresh upload. */
export async function refreshReplayFingerprints(games: ReadonlyArray<UploadableGame>, deps: RefreshDeps) {
  const encoder = new TextEncoder();
  let batch: string[] = [];
  let bytes = 0;
  for (const game of games) {
    if (deps.signal?.aborted) return;
    const item = metadata(game);
    if (!item) continue;
    const size = encoder.encode(item).length + 1;
    if (size > MAX_BYTES) continue;
    if (batch.length === MAX_GAMES || bytes + size > MAX_BYTES) {
      if (!await send(batch, deps)) return;
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length) await send(batch, deps);
}
