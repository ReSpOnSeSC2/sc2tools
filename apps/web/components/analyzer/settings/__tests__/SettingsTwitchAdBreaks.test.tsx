import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { delayChoices, gapChoices, lengthChoices, lengthLabel, readAdBreakSettings, receiptText } from "@/lib/twitchAdBreaks";
import { SettingsTwitchAdBreaks } from "../SettingsTwitchAdBreaks";

const auth = vi.hoisted(() => ({ value: { userId: "A" as string | null, isLoaded: true, getToken: vi.fn(async () => "token-A") } }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth.value }));

const settings = { enabled: false, lengthSec: 60, minGapMin: 20, delaySec: 15 };
const ready = { serverEnabled: true, connected: true, permission: true, reason: null, settings, options: { lengths: [30, 60, 90, 120, 150, 180], minGapMin: [10, 120], delaySec: [5, 60] }, last: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let fetcher: ReturnType<typeof vi.fn>;
const calls = (method: string) => fetcher.mock.calls.filter(call => (call[1]?.method ?? "GET") === method);

beforeEach(() => {
  auth.value = { userId: "A", isLoaded: true, getToken: vi.fn(async () => "token-A") };
  fetcher = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === "PUT" ? json({ ...ready, settings: JSON.parse(String(init.body)) }) : json(ready)));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the Settings answer", () => {
  it("is read strictly and shown as plain choices", () => {
    const view = readAdBreakSettings({ ...ready, last: { state: "started", reason: null, at: 5, lengthSec: 90 } });
    expect(view).toMatchObject({ permission: true, reason: null, settings, last: { state: "started", lengthSec: 90 } });
    expect(lengthChoices(view!)).toEqual([30, 60, 90, 120, 150, 180]);
    expect(delayChoices(view!)).toEqual([5, 10, 15, 20, 30, 45, 60]);
    expect(gapChoices(view!)).toEqual([10, 15, 20, 30, 45, 60, 90, 120]);
    expect(gapChoices({ ...view!, settings: { ...settings, minGapMin: 25 }, options: { ...view!.options, minGapMin: [15, 60] } })).toEqual([15, 20, 25, 30, 45, 60]);
    for (const bad of [null, {}, { ...ready, settings: null }, { ...ready, options: { ...ready.options, lengths: [] } }, { ...ready, options: { ...ready.options, delaySec: [60, 5] } },
      { ...ready, settings: { ...settings, lengthSec: "60" } }]) expect(readAdBreakSettings(bad)).toBeNull();
    expect(readAdBreakSettings({ ...ready, reason: "made_up", last: { state: "queued", at: 1 } })).toMatchObject({ reason: null, last: null });
  });

  it("names lengths and the last game's result in plain words", () => {
    expect([30, 60, 90, 180].map(lengthLabel)).toEqual(["30 seconds", "1 minute", "1 minute 30 seconds", "3 minutes"]);
    expect(receiptText(null)).toBe("");
    expect(receiptText({ state: "started", reason: null, at: 1, lengthSec: 90 })).toBe("Last game: an ad break ran for 1 minute 30 seconds.");
    expect(receiptText({ state: "skipped", reason: "min_gap", at: 1, lengthSec: null })).toBe("Last game: no ad break. Your last break was too recent.");
    expect(receiptText({ state: "failed", reason: "worker_expired", at: 1, lengthSec: null })).toBe("Last game: the ad break failed. The server restarted before it could start.");
    expect(receiptText({ state: "failed", reason: "unheard_of", at: 1, lengthSec: null })).toBe("Last game: the ad break failed.");
    expect(receiptText({ state: "unconfirmed", reason: "provider_unconfirmed", at: 1, lengthSec: 90 })).toMatch(/did not confirm.*not sent twice/);
    expect(receiptText({ state: "pending", reason: null, at: 1, lengthSec: null })).toBe("Last game: an ad break is about to start.");
  });
});

describe("SettingsTwitchAdBreaks", () => {
  it("starts off, and the switch saves all four options at once with the saved answer shown", async () => {
    render(<SettingsTwitchAdBreaks />);
    const toggle = await screen.findByRole("switch", { name: /Run an ad break after each game/ });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await screen.findByText(/An ad break follows your next game/);
    expect(JSON.parse(String(calls("PUT")[0][1]?.body))).toEqual({ ...settings, enabled: true });
    expect(String(calls("PUT")[0][0])).toMatch(/\/v1\/me\/twitch-ad-breaks$/);
    expect(calls("PUT")[0][1]?.headers).toMatchObject({ authorization: "Bearer token-A" });
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  });

  it("saves a changed length, wait and gap, each with the other options kept", async () => {
    render(<SettingsTwitchAdBreaks />);
    const pick = async (name: RegExp, value: string) => {
      const select = await screen.findByRole("combobox", { name });
      await waitFor(() => expect(select.hasAttribute("disabled")).toBe(false));
      fireEvent.change(select, { target: { value } });
      await screen.findByText(/Saved\. Ad breaks are off\./);
    };
    await pick(/Break length/, "90");
    await pick(/Wait after the game/, "30");
    await pick(/At most one break every/, "45");
    expect(calls("PUT").map(call => JSON.parse(String(call[1]?.body)))).toEqual([
      { ...settings, lengthSec: 90 }, { ...settings, lengthSec: 90, delaySec: 30 }, { ...settings, lengthSec: 90, delaySec: 30, minGapMin: 45 }]);
    expect((screen.getByRole("combobox", { name: /Break length/ }) as HTMLSelectElement).value).toBe("90");
  });

  it("cannot be switched on before ad breaks are allowed, and says what to do", async () => {
    fetcher.mockResolvedValue(json({ ...ready, permission: false, reason: "ad_permission_required" }));
    render(<SettingsTwitchAdBreaks />);
    await screen.findByText(/ad breaks have not been allowed/);
    expect(screen.getByRole("switch").hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Connect ad breaks" })).toBeTruthy();
  });

  it("can still be switched off when the permission was lost, and shows the last game's result", async () => {
    fetcher.mockResolvedValueOnce(json({ ...ready, permission: false, reason: "ad_permission_required", settings: { ...settings, enabled: true }, last: { state: "skipped", reason: "channel_offline", at: 1, lengthSec: null } }));
    render(<SettingsTwitchAdBreaks />);
    await screen.findByText("Last game: no ad break. Your Twitch channel is not live.");
    const toggle = screen.getByRole("switch");
    expect(toggle.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Connect ad breaks" })).toBeTruthy();
  });

  it("opens Twitch's own page with the ads purpose and nothing else", async () => {
    const opened = { location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => opened));
    fetcher.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === "POST" ? json({ authorizeUrl: "https://id.twitch.tv/oauth2/authorize?scope=x" }) : json(ready)));
    render(<SettingsTwitchAdBreaks />);
    const button = await screen.findByRole("button", { name: "Reconnect ad breaks" });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    await screen.findByText(/Complete the Twitch connection/);
    expect(JSON.parse(String(calls("POST")[0][1]?.body))).toEqual({ purpose: "ads" });
    expect(String(calls("POST")[0][0])).toMatch(/\/v1\/me\/integrations\/twitch\/connect$/);
    expect(opened.location.replace).toHaveBeenCalledWith("https://id.twitch.tv/oauth2/authorize?scope=x");
  });

  it("refuses a connect address that is not Twitch's and shows a server refusal in its own words", async () => {
    const opened = { location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => opened));
    fetcher.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === "POST" ? json({ authorizeUrl: "https://id.twitch.tv.evil.example/oauth2/authorize" })
      : init?.method === "PUT" ? json({ error: { code: "ad_permission_required", message: "Connect Twitch ad breaks in Settings before switching them on." } }, 409) : json(ready)));
    render(<SettingsTwitchAdBreaks />);
    const button = await screen.findByRole("button", { name: "Reconnect ad breaks" });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    await screen.findByText("The Twitch connection address was invalid.");
    expect(opened.location.replace).not.toHaveBeenCalled();
    expect(opened.close).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("switch"));
    await screen.findByText("Connect Twitch ad breaks in Settings before switching them on.");
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  });

  it("asks a signed-out visitor to sign in and calls nothing", () => {
    auth.value = { userId: null, isLoaded: true, getToken: vi.fn(async () => "") };
    render(<SettingsTwitchAdBreaks />);
    expect(screen.getByText("Sign in to manage ad breaks.")).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
