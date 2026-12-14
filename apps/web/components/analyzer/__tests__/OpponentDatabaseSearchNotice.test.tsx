import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpponentIdentityCandidates } from "../OpponentIdentityCandidates";

const mock = vi.hoisted(() => ({ retry: vi.fn(), rev: 1, available: false, validating: false }));
vi.mock("@/lib/filterContext", () => ({ useFilters: () => ({ dbRev: mock.rev }) }));
vi.mock("@/lib/clientApi", () => ({
  useApi: (path: string | null) => ({
    mutate: mock.retry,
    isValidating: mock.validating,
    data: {
      status: "no_candidates",
      target: { pulseId: path?.split("/")[3], games: 2, race: "Protoss" },
      candidates: [],
      scope: {
        searchedOpponents: 0, searchedGames: 0,
        community: { status: mock.available ? "searched" : "unavailable", profiles: 1, compared: 1, games: 1 },
      },
    },
  }),
}));

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  mock.retry.mockReset().mockResolvedValue(undefined);
  mock.rev = 1;
  mock.available = false;
  mock.validating = false;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("automatic fingerprint database retries", () => {
  it("backs off three times, then waits for manual retry without resetting the automatic budget", async () => {
    render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    expect(screen.getByText("No credible same-race candidates yet")).toBeTruthy();
    for (const [index, delay] of [5_000, 15_000, 30_000].entries()) {
      await advance(delay - 1);
      expect(mock.retry).toHaveBeenCalledTimes(index);
      await advance(1);
      expect(mock.retry).toHaveBeenCalledTimes(index + 1);
    }
    await advance(600_000);
    expect(mock.retry).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("status").textContent).not.toContain("automatically");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry database search" })); });
    await advance(600_000);
    expect(mock.retry).toHaveBeenCalledTimes(4);
  });

  it("cancels the previous timer when switching player, revision or availability", async () => {
    const view = render(<OpponentIdentityCandidates pulseId="first" enabled />);
    await advance(4_000);
    view.rerender(<OpponentIdentityCandidates pulseId="second" enabled />);
    await advance(4_000);
    mock.rev++;
    view.rerender(<OpponentIdentityCandidates pulseId="second" enabled />);
    await advance(4_000);
    expect(mock.retry).not.toHaveBeenCalled();
    await advance(1_000);
    expect(mock.retry).toHaveBeenCalledTimes(1);
    mock.available = true;
    view.rerender(<OpponentIdentityCandidates pulseId="second" enabled />);
    await advance(60_000);
    expect(mock.retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Retry database search" })).toBeNull();
  });

  it("never overlaps in-flight work and cancels future retries on unmount", async () => {
    let release!: () => void;
    mock.validating = true;
    mock.retry.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const view = render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    await advance(60_000);
    expect(mock.retry).not.toHaveBeenCalled();
    mock.validating = false;
    view.rerender(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    await advance(5_000);
    await advance(90_000);
    expect(mock.retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Retry database search" }).hasAttribute("disabled")).toBe(true);
    await act(async () => { release(); });
    await advance(14_999);
    view.unmount();
    await advance(60_000);
    expect(mock.retry).toHaveBeenCalledTimes(1);
  });

  it("handles a rejected refresh without unhandled errors or an immediate retry loop", async () => {
    mock.retry.mockRejectedValueOnce(new Error("temporarily unavailable"));
    render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    await advance(5_000);
    await advance(14_999);
    expect(mock.retry).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(mock.retry).toHaveBeenCalledTimes(2);
  });
});
