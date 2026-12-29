import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { HumdingersHost, SYNC_TIMEOUT_MS } from "../HumdingersHost";

const auth = vi.hoisted(() => ({ isLoaded: true, isSignedIn: true, userId: "user_1" as string | undefined, getToken: async () => "token-1" }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth }));
const apiCall = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clientApi", () => ({ apiCall, useApi: () => ({ data: undefined }) }));

const save = (when: number) => JSON.stringify({ fmt: "humdingers-save", v: 3, meta: { when, chapter: 3, playtime: 9 }, state: {} });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let fetchMock: Mock;

beforeEach(() => {
  Object.assign(auth, { isLoaded: true, isSignedIn: true, userId: "user_1" });
  apiCall.mockReset().mockResolvedValue({ ok: true });
  window.localStorage.clear();
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/v1/me/humdingers/saves") && !init?.method) return json({ saves: [{ slot: "0", data: save(200), when: 200 }] });
    if (String(url).endsWith("/v1/me/humdingers/plays")) return new Response(null, { status: 204 });
    return json({ save: { slot: "1" } });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const requests = (method: string, pathEnd: string) => fetchMock.mock.calls
  .filter(([url, init]) => String(url).endsWith(pathEnd) && (init?.method ?? "GET") === method);

it("brings account saves in before the game starts, in a full-screen frame that allows fullscreen", async () => {
  window.localStorage.setItem("humdingers.save.0", save(100));
  render(<HumdingersHost />);
  expect(screen.getByRole("status").textContent).toContain("Loading your saves");
  // notice B (ADR 0113): the loading screen says replays are kept, with the policy one tap away
  expect(screen.getByText(/We keep a replay of each visit to improve the game\./)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Privacy policy" }).getAttribute("href")).toBe("/legal/privacy#humdingers");
  const frame = await screen.findByTitle("Humdingers");
  expect(window.localStorage.getItem("humdingers.save.0")).toBe(save(200));
  expect(frame.getAttribute("src")).toBe("/play/humdingers.html");
  expect(frame.getAttribute("allow")).toContain("fullscreen");
  expect(frame.hasAttribute("allowfullscreen")).toBe(true);
});

it("uploads a save the game writes and counts the load", async () => {
  render(<HumdingersHost />);
  const frame = await screen.findByTitle("Humdingers");
  fireEvent.load(frame);
  await waitFor(() => expect(requests("POST", "/v1/me/humdingers/plays")).toHaveLength(1));
  expect(JSON.parse(String(requests("POST", "/v1/me/humdingers/plays")[0][1]?.body)))
    .toEqual({ session: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/), type: "load", chapter: 3, saved: true,
      reportId: expect.any(String), playedAt: expect.any(Number) });
  act(() => {
    const host = window.HUMDINGERS_HOST;
    if (host && "storage" in host) host.storage!.setItem("humdingers.save.1", save(300));
    window.dispatchEvent(new StorageEvent("storage", { key: "humdingers.save.1", newValue: save(300), storageArea: window.localStorage }));
    window.dispatchEvent(new StorageEvent("storage", { key: "humdingers.audio", newValue: "{}", storageArea: window.localStorage }));
  });
  await waitFor(() => expect(requests("PUT", "/v1/me/humdingers/saves/1")).toHaveLength(1), { timeout: 4_000 });
  expect(JSON.parse(String(requests("PUT", "/v1/me/humdingers/saves/1")[0][1]?.body))).toEqual({ data: save(300) });
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("audio"))).toBe(false);
});

it("tells the game an admin may watch the demo and to record the visit (ADR 0113)", async () => {
  class Gzip {}
  vi.stubGlobal("CompressionStream", Gzip);
  vi.stubGlobal("DecompressionStream", Gzip);
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/v1/me")) return json({ isAdmin: true });
    if (String(url).endsWith("/v1/me/humdingers/saves") && !init?.method) return json({ saves: [] });
    return new Response(null, { status: 204 });
  });
  const { unmount } = render(<HumdingersHost />);
  await screen.findByTitle("Humdingers");
  expect(window.HUMDINGERS_HOST).toMatchObject({ v: 1, admin: true, record: true });
  unmount();
  expect(window.HUMDINGERS_HOST).toBeUndefined();
});

it("keeps the demo from a player and records nothing where the browser cannot gzip", async () => {
  vi.stubGlobal("CompressionStream", undefined);
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/v1/me")) return json({ isAdmin: false });
    if (String(url).endsWith("/v1/me/humdingers/saves") && !init?.method) return json({ saves: [] });
    return new Response(null, { status: 204 });
  });
  render(<HumdingersHost />);
  await screen.findByTitle("Humdingers");
  expect(window.HUMDINGERS_HOST).toMatchObject({ v: 1, admin: false, record: false, reportBattle: expect.any(Function) });
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/tapes/"))).toBe(false);
});

const subject = "Humdingers battle report";
const log = subject + "\npark_pz_mole\nEntering battle";

function liveHost() {
  const host = window.HUMDINGERS_HOST;
  if (!host || "replay" in host || !host.reportBattle) throw new Error("Expected the signed-in game host");
  return { reportBattle: host.reportBattle, battleScope: host.battleScope };
}

async function review(message = log) {
  act(() => { expect(liveHost().reportBattle(message)).toBe(true); });
  await act(async () => { await vi.dynamicImportSettled(); });
  return screen.getByRole("textbox", { name: /What happened/ }) as HTMLTextAreaElement;
}

it("opens the editable report in front of the phone game and sends only on confirmation", async () => {
  render(<HumdingersHost />);
  const frame = await screen.findByTitle("Humdingers");
  expect(liveHost().battleScope).toBe("user_1");
  const exit = vi.fn().mockResolvedValue(undefined);
  Object.defineProperties(document, {
    fullscreenElement: { configurable: true, value: frame },
    exitFullscreen: { configurable: true, value: exit },
  });
  try {
    expect((await review()).value).toBe(log);
    expect(exit).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
  }
  expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe(subject);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(frame);
  expect(apiCall).not.toHaveBeenCalled();
  expect(fetchMock.mock.calls.some(([, init]) => String(init?.body).includes("park_pz_mole"))).toBe(false);

  const message = log + "\nI saw a black screen.";
  fireEvent.change(await review(), { target: { value: message } });
  expect(apiCall).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send report" }));
  await screen.findByText("Thanks, we got it.");
  expect(apiCall).toHaveBeenCalledOnce();
  const [, path, init] = apiCall.mock.calls[0];
  expect(path).toBe("/v1/messages");
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body)).toMatchObject({ type: "problem", subject, message });
  expect(init.body).not.toContain("user_1");
});

it("refuses unrelated, malformed and oversized drafts", async () => {
  render(<HumdingersHost />);
  await screen.findByTitle("Humdingers");
  const { reportBattle } = liveHost();
  expect(reportBattle("Something else")).toBe(false);
  expect(reportBattle(null as unknown as string)).toBe(false);
  expect(reportBattle(log + "\0")).toBe(false);
  expect(reportBattle(log.padEnd(3801, "a"))).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((await review(log.padEnd(3800, "a"))).value).toHaveLength(3800);
  expect(apiCall).not.toHaveBeenCalled();
});

it("drops previous drafts and callbacks on account changes, sign-out and unmount", async () => {
  const { rerender, unmount } = render(<HumdingersHost />);
  await screen.findByTitle("Humdingers");
  const first = liveHost();
  await review();
  auth.userId = "user_2";
  rerender(<HumdingersHost />);
  await waitFor(() => expect(liveHost().battleScope).toBe("user_2"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(first.reportBattle(log)).toBe(false);
  const second = liveHost();
  auth.isSignedIn = false;
  auth.userId = undefined;
  rerender(<HumdingersHost />);
  expect(second.reportBattle(log)).toBe(false);
  expect(window.HUMDINGERS_HOST).toEqual({ v: 1, admin: false, record: false });
  auth.isSignedIn = true;
  rerender(<HumdingersHost />);
  expect(screen.queryByTitle("Humdingers")).toBeNull();
  auth.userId = "user_1";
  rerender(<HumdingersHost />);
  await screen.findByTitle("Humdingers");
  const last = liveHost();
  unmount();
  expect(last.reportBattle(log)).toBe(false);
  expect(window.HUMDINGERS_HOST).toBeUndefined();
  expect(apiCall).not.toHaveBeenCalled();
});

it("keeps the auth timeout fallback local and removes it on unmount", () => {
  vi.useFakeTimers();
  auth.isLoaded = false;
  const { unmount } = render(<HumdingersHost />);
  act(() => { vi.advanceTimersByTime(SYNC_TIMEOUT_MS); });
  expect(window.HUMDINGERS_HOST).toEqual({ v: 1, admin: false, record: false });
  unmount();
  expect(window.HUMDINGERS_HOST).toBeUndefined();
});
