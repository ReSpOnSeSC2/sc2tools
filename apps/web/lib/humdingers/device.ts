import { newSessionId } from "./playTracker";
import { SAVE_KEY_PREFIX, saveTime, slotOf } from "./saveSync";

export const DOWNLOAD_OWNER = "humdingers.download.v1";
const LEGACY_OWNER = "humdingers.firstPlayer";
export const namespace = (owner: string) => "humdingers.player." + encodeURIComponent(owner) + ":";
export const dirtyKey = (owner: string) => namespace(owner) + "pending";

/** Keep pre-update saves with the first account. Other accounts see separate slots,
 * even when the two games are open in different tabs. Settings stay device-local. */
export function deviceSaves(owner: string, changed?: (slot: string, data: string | null) => void) {
  const db = window.localStorage;
  if (!db.getItem(LEGACY_OWNER)) db.setItem(LEGACY_OWNER, owner);
  const prefix = db.getItem(LEGACY_OWNER) === owner ? "" : namespace(owner);
  const keyFor = (key: string) => slotOf(key) ? prefix + key : key;
  const removed = namespace(owner) + "removed.";
  const keys = () => Object.keys(db).filter(k => k.startsWith(prefix + SAVE_KEY_PREFIX));
  const storage = {
    get length() { return keys().length; },
    key: (i: number) => keys()[i]?.slice(prefix.length) ?? null,
    getItem: (key: string) => db.getItem(keyFor(key)),
    setItem(key: string, data: string) {
      db.setItem(keyFor(key), data);
      const slot = slotOf(key);
      if (slot) db.removeItem(removed + slot);
    },
    deletion: (slot: string) => Number(db.getItem(removed + slot)),
    deletions: () => Object.keys(db).filter(k => k.startsWith(removed)).map(k => k.slice(removed.length))
      .filter(slot => slotOf(SAVE_KEY_PREFIX + slot) && !db.getItem(keyFor(SAVE_KEY_PREFIX + slot))),
    clearDeletion(slot: string, when: number) {
      if (this.deletion(slot) === when) db.removeItem(removed + slot);
    },
  };
  function notify(key: string, data: string | null) {
    const slot = slotOf(key);
    if (!slot) return;
    db.setItem(dirtyKey(owner), newSessionId());
    changed?.(slot, data);
  }
  const game = {
    getItem: storage.getItem,
    setItem(key: string, data: string) {
      storage.setItem(key, data);
      notify(key, data);
    },
    removeItem(key: string) {
      const slot = slotOf(key);
      // An old offline erase must never delete a newer cloud save.
      const when = saveTime(storage.getItem(key));
      if (slot && when) db.setItem(removed + slot, String(when));
      db.removeItem(keyFor(key));
      notify(key, null);
    },
  };
  return { storage, game, prefix };
}

export type DeviceStorage = ReturnType<typeof deviceSaves>["storage"];
