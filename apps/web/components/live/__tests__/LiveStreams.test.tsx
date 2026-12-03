import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { LiveStreams } from "../LiveStreams";

const row = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `twitch:${n}`, platform: "twitch", channel: `Chan${n}`, title: `Title ${n}`, language: "en", viewers: n * 100,
  startedAt: "2026-11-27T10:00:00Z", url: `https://www.twitch.tv/chan${n}`, ...extra,
});
const kick = (n: number) => row(n, { id: `kick:${n}`, platform: "kick", language: "pt", url: `https://kick.com/chan${n}` });
const answer = (streams: unknown[], platforms = { twitch: "ok", kick: "ok" }, fetchedAt = "2026-11-27T12:00:00.000Z") =>
  ({ ok: true, json: async () => ({ streams, platforms, fetchedAt }) });

const fetchMock = vi.fn();
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const titles = () => screen.getAllByRole("heading", { level: 3 }).map(node => node.textContent?.replace(/ \(opens.*$/, ""));

beforeEach(() => { vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); fetchMock.mockReset(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("LiveStreams", () => {
  it("shows a loading state, then cards with the channel, platform and viewers", async () => {
    fetchMock.mockResolvedValue(answer([row(1), kick(2)]));
    render(<LiveStreams />);
    expect(screen.getByText("Loading live streams")).toBeTruthy();
    expect((screen.getByLabelText("Language", { selector: "select" }) as HTMLSelectElement).disabled).toBe(true);
    await settle();
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/v1\/live-streams$/);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: "omit" });
    expect(titles()).toEqual(["Title 2", "Title 1"]);
    expect(screen.queryByRole("heading", { name: "SC2 Tools players" })).toBeNull();
    const link = screen.getByRole("link", { name: /Title 2/ });
    expect(link.getAttribute("href")).toBe("https://kick.com/chan2");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("200 viewers")).toBeTruthy();
    expect(screen.getByText(/2 of 2 live streams/)).toBeTruthy();
  });

  it("keeps player details available when a preview fails", async () => {
    const thumbnailUrl = "https://static-cdn.jtvnw.net/previews-ttv/live_user_chan1-640x360.jpg";
    fetchMock.mockResolvedValue(answer([row(1, { thumbnailUrl, players: { source: "channel", names: ["HeroMarine"] } })]));
    const { container } = render(<LiveStreams />);
    await settle();

    const image = container.querySelector("img")!;
    expect(image.src).toMatch(`${thumbnailUrl}?v=`);
    expect(image.getAttribute("loading")).toBe("lazy");
    fireEvent.error(image);
    expect(screen.getByText("Preview unavailable")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();

    const players = screen.getByRole("button", { name: "Players on Chan1" });
    expect(players.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(players);
    expect(players.getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(players.getAttribute("aria-controls")!);
    expect(details?.hidden).toBe(false);
    expect(within(details!).getByText("Channel player")).toBeTruthy();
    expect(within(details!).getByText("HeroMarine")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(details?.hidden).toBe(true);
    expect(screen.getByRole("link", { name: /Title 1/ }).getAttribute("href")).toBe("https://www.twitch.tv/chan1");
  });

  it("reloads Twitch previews at five-minute boundaries and preserves Kick URLs", async () => {
    vi.useFakeTimers();
    const kickUrl = "https://images.kick.com/channel2.webp?token=fixture";
    const streams = [
      row(1, { thumbnailUrl: "https://static-cdn.jtvnw.net/previews-ttv/live_user_chan1-640x360.jpg" }),
      { ...kick(2), thumbnailUrl: kickUrl },
    ];
    const platforms = { twitch: "ok", kick: "ok" };
    fetchMock.mockResolvedValueOnce(answer(streams, platforms, "2026-11-27T12:03:00Z"))
      .mockResolvedValueOnce(answer(streams, platforms, "2026-11-27T12:04:00Z"))
      .mockResolvedValueOnce(answer(streams, platforms, "2026-11-27T12:05:00Z"));
    const { container } = render(<LiveStreams />);
    await settle();
    const [kickImage, twitchImage] = container.querySelectorAll("img");
    const initial = twitchImage.src;
    expect(kickImage.src).toBe(kickUrl);

    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(twitchImage.src).toBe(initial);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(twitchImage.src).not.toBe(initial);
    expect(kickImage.src).toBe(kickUrl);
  });

  it("filters by platform and by language, and puts small channels first on request", async () => {
    fetchMock.mockResolvedValue(answer([row(1), row(3), kick(2)]));
    render(<LiveStreams />);
    await settle();
    pick("Order", "small");
    expect(titles()).toEqual(["Title 1", "Title 2", "Title 3"]);
    pick("Platform", "kick");
    expect(titles()).toEqual(["Title 2"]);
    pick("Platform", "all");
    pick("Language", "en");
    expect(titles()).toEqual(["Title 1", "Title 3"]);
    expect(within(screen.getByLabelText("Language")).getByRole("option", { name: "Portuguese (1)" })).toBeTruthy();
  });

  it("lists live SC2 Tools players first and applies all filters within each group", async () => {
    fetchMock.mockResolvedValue(answer([
      row(1, { sc2ToolsPlayer: true }),
      { ...kick(2), sc2ToolsPlayer: true },
      row(3, { sc2ToolsPlayer: true }),
      row(4),
      row(5, { language: "ko" }),
    ]));
    render(<LiveStreams />);
    await settle();

    const featured = screen.getByRole("region", { name: "SC2 Tools players" });
    const other = screen.getByRole("region", { name: "Other live streams" });
    expect(within(featured).getAllByRole("listitem")).toHaveLength(3);
    expect(within(other).getAllByRole("listitem")).toHaveLength(2);
    expect(titles()).toEqual(["Title 3", "Title 2", "Title 1", "Title 5", "Title 4"]);
    expect(screen.getByText(/5 of 5 live streams/)).toBeTruthy();

    pick("Order", "small");
    expect(titles()).toEqual(["Title 1", "Title 2", "Title 3", "Title 4", "Title 5"]);
    pick("Platform", "kick");
    expect(titles()).toEqual(["Title 2"]);
    expect(screen.getByRole("region", { name: "SC2 Tools players" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Other live streams" })).toBeNull();

    pick("Platform", "all");
    pick("Language", "ko");
    expect(titles()).toEqual(["Title 5"]);
    expect(screen.getByText(/1 of 5 live streams/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "SC2 Tools players" })).toBeNull();
  });

  it("features only channels a provider confirms are live and leaves stale channels in the regular list", async () => {
    vi.useFakeTimers();
    const twitch = row(1, { sc2ToolsPlayer: true });
    const liveKick = { ...kick(2), sc2ToolsPlayer: true };
    const platforms = { twitch: "stale", kick: "ok" };
    fetchMock.mockResolvedValueOnce(answer([twitch, liveKick], platforms)).mockResolvedValueOnce(answer([twitch], platforms));
    render(<LiveStreams />);
    await settle();

    expect(within(screen.getByRole("region", { name: "SC2 Tools players" })).getByRole("heading", { name: /Title 2/ })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Other live streams" })).getByRole("heading", { name: /Title 1/ })).toBeTruthy();
    expect(screen.getByText(/Twitch could not be refreshed/)).toBeTruthy();

    await act(async () => { vi.advanceTimersByTime(60_000); });
    await settle();
    expect(screen.queryByRole("heading", { name: "SC2 Tools players" })).toBeNull();
    expect(titles()).toEqual(["Title 1"]);
  });

  it("offers a reset when filters hide every stream", async () => {
    fetchMock.mockResolvedValue(answer([row(1)]));
    render(<LiveStreams />);
    await settle();
    pick("Platform", "kick");
    expect(screen.getByText("No live streams match these filters.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all streams" }));
    expect(titles()).toEqual(["Title 1"]);
    expect(document.activeElement).toBe(screen.getByText(/1 of 1 live stream/));
  });

  it("shows every stream again when the chosen language has dropped out of the list", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(answer([row(1), kick(2)])).mockResolvedValueOnce(answer([row(1), row(3)]));
    render(<LiveStreams />);
    await settle();
    pick("Language", "pt");
    expect(titles()).toEqual(["Title 2"]);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await settle();
    expect((screen.getByLabelText("Language") as HTMLSelectElement).value).toBe("all");
    expect(titles()).toEqual(["Title 3", "Title 1"]);
    expect(screen.getByText(/2 of 2 live streams/)).toBeTruthy();
  });

  it("explains an empty list, and a listing that is switched off", async () => {
    fetchMock.mockResolvedValue(answer([]));
    const { unmount } = render(<LiveStreams />);
    await settle();
    expect(screen.getByText(/No StarCraft II streams are live on Twitch and Kick right now/)).toBeTruthy();
    unmount();
    fetchMock.mockResolvedValue(answer([], { twitch: "off", kick: "off" }));
    render(<LiveStreams />);
    await settle();
    expect(screen.getByText(/not switched on/)).toBeTruthy();
  });

  it("names a platform that could not be refreshed", async () => {
    fetchMock.mockResolvedValue(answer([row(1)], { twitch: "ok", kick: "stale" }));
    render(<LiveStreams />);
    await settle();
    expect(screen.getByText(/Kick could not be refreshed, so its channels/)).toBeTruthy();
  });

  it("says their channels when both platforms are stale", async () => {
    fetchMock.mockResolvedValue(answer([row(1)], { twitch: "stale", kick: "stale" }));
    render(<LiveStreams />);
    await settle();
    expect(screen.getByText(/Twitch and Kick could not be refreshed, so their channels/)).toBeTruthy();
  });

  it("does not claim a platform that failed has nothing live", async () => {
    fetchMock.mockResolvedValue(answer([], { twitch: "error", kick: "ok" }));
    render(<LiveStreams />);
    await settle();
    expect(screen.getByText(/No StarCraft II streams are live on Kick right now/)).toBeTruthy();
    expect(screen.queryByText(/live on Twitch/)).toBeNull();
  });

  it("shows an error with Retry, and loads again when it is pressed", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    render(<LiveStreams />);
    await settle();
    expect(screen.getByText(/unavailable right now/)).toBeTruthy();
    fetchMock.mockResolvedValue(answer([row(1)]));
    const region = screen.getByRole("button", { name: "Retry live streams" }).parentElement?.parentElement;
    fireEvent.click(screen.getByRole("button", { name: "Retry live streams" }));
    expect(document.activeElement).toBe(region);
    await settle();
    expect(titles()).toEqual(["Title 1"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("skips the minute reload while the tab is hidden", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(answer([row(1)]));
    render(<LiveStreams />);
    await settle();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { vi.advanceTimersByTime(180_000); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    visibility.mockRestore();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the list but stops featuring unconfirmed channels when a reload fails, then recovers", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(answer([row(1, { sc2ToolsPlayer: true })]))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(answer([row(2, { sc2ToolsPlayer: true })]));
    render(<LiveStreams />);
    await settle();
    expect(screen.getByRole("heading", { name: "SC2 Tools players" })).toBeTruthy();

    await act(async () => { vi.advanceTimersByTime(60_000); });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("heading", { name: "SC2 Tools players" })).toBeNull();
    expect(titles()).toEqual(["Title 1"]);

    await act(async () => { vi.advanceTimersByTime(60_000); });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("heading", { name: "SC2 Tools players" })).toBeTruthy();
    expect(titles()).toEqual(["Title 2"]);
  });
});
