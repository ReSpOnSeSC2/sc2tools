import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DockTwitchClips } from "../DockTwitchClips";

const path = "/v1/overlay/multichat/opaque-token/twitch-clips";
const directClip = { id: "Fixture", title: "Baneling hit", url: "https://clips.twitch.tv/Fixture", channel: "Fixture channel",
  race: "Zerg", unit: "Baneling", kills: 12, createdAt: "2026-11-30T12:00:00Z", state: "created" };

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("explains an empty list and follows new and pending clips only while open", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ available: true, clips: [], reason: "archive_missing" }))
    .mockResolvedValueOnce(Response.json({ available: true, clips: [{ ...directClip, state: "pending", url: null }] }))
    .mockResolvedValueOnce(Response.json({ available: true, clips: [directClip] }));
  vi.stubGlobal("fetch", fetch);
  const { container } = render(<DockTwitchClips token="opaque-token" />);
  const details = container.querySelector("details")!;
  details.open = true;
  await act(async () => { fireEvent(details, new Event("toggle")); });
  expect(screen.getByText(/stores and publishes past broadcasts/)).toBeDefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByText("Waiting for Twitch to confirm")).toBeDefined();
  expect(screen.queryByText(/publishes past broadcasts/)).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(screen.getByRole("link", { name: "Open on Twitch" }).getAttribute("href")).toBe(directClip.url);
  details.open = false;
  fireEvent(details, new Event("toggle"));
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("keeps the manual refresh and never renders arbitrary provider text", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ available: true, clips: [], reason: "disabled" }))
    .mockResolvedValueOnce(Response.json({ available: true, clips: [], reason: "raw-provider-text" }));
  vi.stubGlobal("fetch", fetch);
  const { container } = render(<DockTwitchClips token="opaque-token" />);
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect(await screen.findByText(/Automatic clips are off/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Refresh Twitch clips" }));
  expect(await screen.findByText(/Waiting for a new live 1v1/)).toBeDefined();
  expect(screen.queryByText(/raw-provider-text/)).toBeNull();
});

it("lists confirmed clips on demand and fetches a fresh link for each download", async () => {
  const popup = { close: vi.fn(), location: { replace: vi.fn() }, opener: null };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  let downloads = 0;
  const fetch = vi.fn(async (input: string) => {
    const requested = new URL(input, "http://localhost").pathname;
    if (requested === path) return Response.json({ available: true, clips: [directClip,
      { ...directClip, id: "Pending", title: "Another moment", state: "pending", url: null }] });
    if (requested === `${path}/Fixture/download`) {
      downloads += 1;
      return Response.json({ landscape: `https://clips-media-assets2.twitch.tv/landscape.mp4?attempt=${downloads}`,
        portrait: `https://clips-media-assets2.twitch.tv/portrait.mp4?attempt=${downloads}` });
    }
    throw new Error("unexpected request");
  });
  vi.stubGlobal("fetch", fetch);
  const { container } = render(<DockTwitchClips token="opaque-token" />);
  expect(fetch).not.toHaveBeenCalled();
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  const landscape = await screen.findByRole("button", { name: "Download landscape" });
  const wall = screen.getByRole("link", { name: "Open Clip Wall" });
  expect(wall.getAttribute("href")).toBe("/clip-wall");
  expect(wall.getAttribute("target")).toBe("_blank");
  expect(wall.getAttribute("rel")).toBe("noopener noreferrer");
  const share = screen.getByRole("link", { name: "Add to Clip Wall" });
  expect(share.getAttribute("href")).toBe("/clip-wall#add-clip=Fixture");
  expect(share.getAttribute("rel")).toBe("noopener noreferrer");
  expect(screen.getByText("Waiting for Twitch to confirm")).toBeDefined();
  fireEvent.click(landscape);
  await waitFor(() => expect(popup.location.replace).toHaveBeenCalledWith("https://clips-media-assets2.twitch.tv/landscape.mp4?attempt=1"));
  fireEvent.click(screen.getByRole("button", { name: "Download vertical" }));
  await waitFor(() => expect(popup.location.replace).toHaveBeenCalledWith("https://clips-media-assets2.twitch.tv/portrait.mp4?attempt=2"));
  expect(downloads).toBe(2);
});
