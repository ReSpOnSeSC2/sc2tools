import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authDestinations } from "@/lib/authDestinations";
import { TwitchClipWall } from "../TwitchClipWall";

const auth = vi.hoisted(() => ({ owner: "streamer" as string | null }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({
  isLoaded: true, isSignedIn: !!auth.owner, userId: auth.owner, getToken: async () => "owner-session",
}) }));

const clip = { id: "My-clip_1", title: "Last second comeback", state: "created", channel: "Streamer",
  createdAt: "2026-12-12T00:00:00.000Z", url: "https://clips.twitch.tv/My-clip_1", unit: "", race: "", kills: 0 };
const ranked = { ...clip, id: "Other", title: "Mine hit", url: "https://clips.twitch.tv/Other", race: "Terran", unit: "WidowMine", kills: 9 };
const ownerPath = "/v1/me/twitch-clips";
const button = (name: string) => screen.getByRole("button", { name });
const view = () => <SWRConfig value={{ provider: () => new Map() }}><TwitchClipWall /></SWRConfig>;
const writes: { method: string; body: unknown }[] = [];
const reads: string[] = [];
let available: boolean, permission: boolean, auto: boolean, reject: boolean, expired: boolean;
let shared: typeof clip[], recent: typeof clip[];
let popular: boolean;
let automatic: { sharing: boolean; reason: string } | undefined;

beforeEach(() => {
  auth.owner = "streamer";
  available = permission = true;
  auto = reject = expired = popular = false;
  automatic = undefined;
  recent = [clip]; shared = [];
  writes.length = reads.length = 0;
  window.history.replaceState(null, "", "/clip-wall");
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = new URL(input, window.location.origin).pathname;
    const method = init.method ?? "GET";
    if (method === "GET") reads.push(path);
    if (path === "/v1/game-clips") return Response.json({ available, clips: auto ? [ranked, ...shared] : shared });
    if (new Headers(init.headers).get("authorization") !== "Bearer owner-session") throw new Error("Missing authentication");
    if (path === ownerPath + "/recent") return expired
      ? Response.json({ error: { code: "clips_permission_required" } }, { status: 409 })
      : Response.json({ available, clips: recent, popular });
    if (method !== "GET") writes.push({ method, body: JSON.parse(String(init.body)) });
    if (path === "/v1/me/integrations/twitch/connect") return Response.json({ authorizeUrl: "https://id.twitch.tv/oauth2/authorize?fixture=1" });
    if (path !== ownerPath + "/wall") throw new Error("Unexpected owner request");
    if (method === "GET") return Response.json({ available, permission, clips: shared, automatic });
    if (method === "DELETE") { shared = []; return Response.json({ removed: true }); }
    if (reject) return Response.json({ error: { code: "clip_unavailable" } }, { status: 404 });
    shared = [clip];
    return Response.json({ clip, added: true });
  }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("shows instructions on an empty wall and waits for explicit sharing before accessing the account", async () => {
  auth.owner = null;
  render(view());
  await screen.findByText(/No clips have been shared/);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByRole("link", { name: "How to share clips" }).getAttribute("href")).toBe("/help/twitch-game-clips#clip-wall");
  fireEvent.click(button("Add a clip"));
  const signIn = await screen.findByRole("link", { name: "Sign in to continue" });
  expect(signIn.getAttribute("href")).toBe("/sign-in?redirect_url=%2Fclip-wall%3Fadd%3D1");
  expect(reads).toEqual(["/v1/game-clips"]);
  expect(writes).toEqual([]);
});

it("explains a missing game privately and offers older clips even without recent footage", async () => {
  popular = true;
  automatic = { sharing: true, reason: "offline" };
  render(view());
  const add = await screen.findByRole("button", { name: "Add a clip" });
  expect(screen.queryByText(/Twitch reported/)).toBeNull();
  fireEvent.click(add);
  await screen.findByLabelText("Popular clips from your channel");
  expect(screen.getByText("Automatic sharing is on")).toBeDefined();
  expect(screen.getByText(/Twitch reported the channel offline/)).toBeDefined();
  expect(screen.getByText(/Replays alone/)).toBeDefined();
  expect(writes).toEqual([]);
});

it("prepares a Dock clip across sign-in without posting or sending a Dock token", async () => {
  auth.owner = null;
  window.history.replaceState(null, "", "/clip-wall#add-clip=My-clip_1");
  const first = render(view());
  const link = await screen.findByRole("link", { name: "Sign in to continue" }) as HTMLAnchorElement;
  const { signIn } = authDestinations(new URL(link.href).searchParams.get("redirect_url"));
  expect(signIn).toBe("/clip-wall?add=1&clip=My-clip_1");
  first.unmount();
  auth.owner = "streamer";
  window.history.replaceState(null, "", signIn);
  render(view());
  expect((await screen.findByLabelText("Twitch clip link") as HTMLInputElement).value).toBe(clip.url);
  expect(reads).not.toContain(ownerPath + "/recent");
  expect(writes).toEqual([]);
});

it("connects just the clips permission and checks for existing clips after refreshing", async () => {
  permission = false;
  const popup = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Add a clip" }));
  fireEvent.click(await screen.findByRole("button", { name: "Connect clips" }));
  await waitFor(() => expect(popup.location.replace).toHaveBeenCalledWith("https://id.twitch.tv/oauth2/authorize?fixture=1"));
  expect(popup.opener).toBeNull();
  expect(reads).not.toContain(ownerPath + "/recent");
  permission = true;
  fireEvent.click(button("Refresh clip permission"));
  await screen.findByLabelText("Recent clips from your channel");
  expect(writes).toEqual([{ method: "POST", body: { purpose: "clips" } }]);
});

it("offers reconnection when Twitch has revoked a stored grant", async () => {
  expired = true;
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Add a clip" }));
  await screen.findByRole("button", { name: "Reconnect clips" });
  expired = false;
  fireEvent.click(button("Refresh clip permission"));
  await screen.findByLabelText("Recent clips from your channel");
  expect(writes).toEqual([]);
});

it("previews a recent clip, shares only its ID, clears filters, prevents duplicates and removes the share", async () => {
  auto = true;
  recent = [ranked, clip];
  render(view());
  fireEvent.change(await screen.findByLabelText("Race"), { target: { value: "T" } });
  expect(reads).toEqual(["/v1/game-clips"]);
  fireEvent.click(button("Add a clip"));
  const picker = await screen.findByLabelText("Recent clips from your channel");
  fireEvent.change(picker, { target: { value: ranked.id } });
  expect(screen.getByText(/already on the wall through automatic sharing/)).toBeDefined();
  expect(button("Share publicly").hasAttribute("disabled")).toBe(true);
  fireEvent.change(picker, { target: { value: clip.id } });
  expect(screen.getByRole("link", { name: "Preview on Twitch" }).getAttribute("href")).toBe(clip.url);
  expect(writes).toEqual([]);
  fireEvent.click(button("Share publicly"));
  await screen.findByRole("heading", { name: clip.title });
  expect((screen.getByLabelText("Race") as HTMLSelectElement).value).toBe("");
  fireEvent.change(picker, { target: { value: clip.id } });
  expect(button("Share publicly").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("Remove Last second comeback from the wall"));
  await screen.findByText(/original clip is still on Twitch/);
  await waitFor(() => expect(screen.queryByRole("heading", { name: clip.title })).toBeNull());
  expect(writes).toEqual([{ method: "POST", body: { clipId: clip.id } }, { method: "DELETE", body: { clipId: clip.id } }]);
});

it("offers a link when the picker is empty, rejects deceptive URLs and keeps the input on provider errors", async () => {
  recent = [];
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Add a clip" }));
  const input = await screen.findByLabelText("Twitch clip link") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "https://clips.twitch.tv.example.com/Bad" } });
  fireEvent.click(button("Share publicly"));
  expect(screen.getByRole("alert").textContent).toMatch(/Paste a Twitch clip link/);
  expect(writes).toEqual([]);
  const link = "https://m.twitch.tv/mychannel/clip/My-clip_1?share=ignore";
  fireEvent.change(input, { target: { value: link } });
  reject = true;
  fireEvent.click(button("Share publicly"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/connected channel/);
  expect(input.value).toBe(link);
  expect(writes).toEqual([{ method: "POST", body: { clipId: clip.id } }]);
});

it("allows removal while closed or disconnected without exposing clips on the public wall", async () => {
  available = permission = false;
  shared = [clip];
  render(view());
  await screen.findByText("The clip wall is currently closed.");
  expect(screen.queryByRole("listitem")).toBeNull();
  fireEvent.click(button("Manage my clips"));
  fireEvent.click(await screen.findByRole("button", { name: "Remove Last second comeback from the wall" }));
  await screen.findByText("You have no active shares.");
  expect(reads).not.toContain(ownerPath + "/recent");
  expect(writes).toEqual([{ method: "DELETE", body: { clipId: clip.id } }]);
});
