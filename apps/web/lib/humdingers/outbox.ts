import { dirtyKey, namespace } from "./device";
import { newSessionId, type PlayReport } from "./playTracker";
import { accountFetch, type TokenCache } from "./saveSync";
import { gzipBase64, type TapeChunk, type TapeSummary } from "./tapeSync";

type Entry = { report: PlayReport; reportId: string; at: number }
  | { session: string; chunk: TapeChunk; summary: TapeSummary | null; final: boolean };
const prefix = (owner: string) => namespace(owner) + "event.";
let opening: Promise<IDBDatabase> | undefined;

function database() {
  return opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("humdingers-outbox", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("events");
    req.onsuccess = () => {
      req.result.onclose = () => { opening = undefined; };
      resolve(req.result);
    };
    req.onerror = () => { opening = undefined; reject(req.error); };
  });
}

async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction("events", mode);
    const request = action(tx.objectStore("events"));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

// Write synchronously first. A phone can kill a page before an IndexedDB
// transaction (or compression) finishes. Only remove the journal after commit.
async function archive(key: string, value: string) {
  await transaction("readwrite", store => store.put(value, key));
  localStorage.removeItem(key);
}

let serial = 0;
export function enqueue(owner: string, entry: Entry, warn: () => void) {
  const key = prefix(owner) + Date.now() + "-" + String(serial++).padStart(10, "0") + "-" + newSessionId();
  const value = JSON.stringify(entry);
  let staged = false;
  try {
    localStorage.setItem(dirtyKey(owner), key);
    localStorage.setItem(key, value);
    staged = true;
  } catch { warn(); }
  if (typeof indexedDB !== "undefined") void archive(key, value).catch(() => { if (!staged) warn(); });
}

async function post(tokens: TokenCache, entry: Entry) {
  let path = "/v1/me/humdingers/plays";
  let body: string;
  if ("report" in entry) {
    body = JSON.stringify({ ...entry.report, reportId: entry.reportId, playedAt: entry.at });
  } else {
    const { chunk, session, summary, final } = entry;
    const { seq, from, to, build } = chunk;
    path = "/v1/me/humdingers/tapes/" + encodeURIComponent(session);
    const data = await gzipBase64(JSON.stringify(chunk));
    body = JSON.stringify({ seq, from, to, build, enc: "gzip-b64", data, summary, final });
  }
  return accountFetch(tokens, path, { method: "POST", body });
}

export async function drain(owner: string, tokens: TokenCache) {
  const start = prefix(owner);
  const journal = Object.keys(localStorage).filter(key => key.startsWith(start));
  const range = typeof indexedDB === "undefined" ? null : IDBKeyRange.bound(start, start + "\uffff");
  let complete = true;
  const stored = range ? await transaction("readonly", s => s.getAllKeys(range)).catch(() => {
    complete = false;
    return [];
  }) : [];
  const keys = [...new Set([...journal, ...stored.map(String)])].sort();
  for (const key of keys) {
    const value = localStorage.getItem(key) ?? (range && await transaction("readonly", s => s.get(key)));
    if (!value) continue;
    let entry: Entry;
    try { entry = JSON.parse(value); } catch { complete = false; continue; }
    const response = await post(tokens, entry);
    // Leave rejected records on device. A bad tape must not block other visits.
    if ([400, 413, 422].includes(response.status)) { complete = false; continue; }
    if (!response.ok) return false;
    localStorage.removeItem(key);
    if (range) await transaction("readwrite", s => s.delete(key)).catch(() => { complete = false; });
  }
  return complete;
}
