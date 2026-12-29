import { deviceSaves, dirtyKey } from "./device";
import { drain } from "./outbox";
import { pullSaves, SaveUploader, TokenCache, type TokenGetter } from "./saveSync";

/** Never store a session token. Refuse credentials returned after switching accounts. */
export function playerTokens(owner: string, getToken: TokenGetter) {
  return new TokenCache(async () => {
    const token = await getToken();
    if (token && token.split(".").length === 3) {
      const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      if (JSON.parse(atob(payload)).sub !== owner) return null;
    }
    return token;
  });
}

/** Shared by the game, the reconnect frame and subsequent site sign-ins. */
export async function syncPlayer(owner: string, tokens: TokenCache, merge = false) {
  async function run() {
    const marker = localStorage.getItem(dirtyKey(owner));
    if (!marker && !merge) return true;
    const { storage } = deviceSaves(owner);
    const uploader = new SaveUploader(tokens, storage);
    let saved = false;
    try {
      const missing = await pullSaves(tokens, storage);
      for (const { slot, data } of missing) uploader.queue(slot, data);
      for (const slot of storage.deletions()) uploader.queue(slot, null);
      saved = await uploader.flush();
    } catch {
      // Activity can still upload when one slot cannot be transferred.
    } finally {
      uploader.dispose();
    }
    const sent = await drain(owner, tokens);
    if (saved && sent && localStorage.getItem(dirtyKey(owner)) === marker) {
      localStorage.removeItem(dirtyKey(owner));
      return true;
    }
    return false;
  }
  if (navigator.onLine === false) return false;
  try {
    return navigator.locks ? await navigator.locks.request(dirtyKey(owner), run) : await run();
  } catch { return false; }
}
