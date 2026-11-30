import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ReplayWatchDialog from "../ReplayWatchDialog";

const fixture = vi.hoisted(() => ({
  call: vi.fn(),
  mutate: vi.fn(),
  devices: [] as { id: string; label: string; online: boolean }[],
  auth: { userId: "user-a", isSignedIn: true, isLoaded: true, getToken: async () => "token" },
}));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => fixture.auth }));
vi.mock("@/lib/clientApi", () => ({
  useApi: () => ({ data: { devices: fixture.devices }, mutate: fixture.mutate }),
  apiCall: fixture.call,
  useOwnerRequestScope: (_owner: string, token: () => Promise<string>) =>
    (_current: string, run: (token: () => Promise<string>, signal: AbortSignal) => Promise<unknown>) =>
      run(token, new AbortController().signal),
}));

afterEach(() => { cleanup(); fixture.call.mockReset(); fixture.devices = []; fixture.auth.isSignedIn = true; });

describe("Replay Watch", () => {
  it("offers the original download fallback and queues only for the chosen offline PC", async () => {
    fixture.devices = [{ id: "pc", label: "Gaming PC", online: false }];
    fixture.call.mockResolvedValue({ code: "queued" });
    const download = vi.fn();
    const close = vi.fn();
    render(<ReplayWatchDialog gameId="r-0123456789abcdefabcdef01" handle="public-owner" close={close} download={download} />);
    expect((screen.getByRole("button", { name: "Open now" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/or use Download replay/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send to my PC" }));
    expect(await screen.findByText(/Added to your PC/)).toBeTruthy();
    expect(JSON.parse(fixture.call.mock.calls[0][2].body)).toEqual({
      gameId: "r-0123456789abcdefabcdef01", handle: "public-owner", deviceId: "pc", action: "save",
    });
    fireEvent.click(screen.getByRole("button", { name: "Download replay" }));
    expect(download).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("reports the precise installed-version problem from the chosen device", async () => {
    fixture.devices = [{ id: "pc", label: "Gaming PC", online: true }];
    fixture.call.mockResolvedValue({ code: "version_missing", build: 75689 });
    render(<ReplayWatchDialog gameId="private-game" close={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Open now" }));
    expect((await screen.findByRole("alert")).textContent).toContain("75689 is missing");
    expect(JSON.parse(fixture.call.mock.calls[0][2].body)).toEqual({ gameId: "private-game", deviceId: "pc", action: "open" });
  });

  it("keeps signed-out public replay visitors on the original download path", () => {
    fixture.auth.isSignedIn = false;
    render(<ReplayWatchDialog gameId="r-0123456789abcdefabcdef01" handle="public-owner" close={() => {}} />);
    expect(screen.getByText(/Sign in to send.*Download replay/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send to my PC" })).toBeNull();
    expect(fixture.call).not.toHaveBeenCalled();
  });
});
