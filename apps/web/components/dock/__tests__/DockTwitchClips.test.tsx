import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DockTwitchClips } from "../DockTwitchClips";

const path = "/v1/overlay/multichat/opaque-token/twitch-clips";
const directClip = { id: "Fixture", title: "Baneling hit", url: "https://clips.twitch.tv/Fixture", channel: "Fixture channel",
  race: "Zerg", unit: "Baneling", kills: 12, createdAt: "2026-11-30T12:00:00Z", state: "created" };

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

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
  expect(screen.getByText("Waiting for Twitch to confirm")).toBeDefined();
  fireEvent.click(landscape);
  await waitFor(() => expect(popup.location.replace).toHaveBeenCalledWith("https://clips-media-assets2.twitch.tv/landscape.mp4?attempt=1"));
  fireEvent.click(screen.getByRole("button", { name: "Download vertical" }));
  await waitFor(() => expect(popup.location.replace).toHaveBeenCalledWith("https://clips-media-assets2.twitch.tv/portrait.mp4?attempt=2"));
  expect(downloads).toBe(2);
});
