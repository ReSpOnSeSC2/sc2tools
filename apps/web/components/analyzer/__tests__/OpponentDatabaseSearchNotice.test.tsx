import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpponentIdentityCandidates } from "../OpponentIdentityCandidates";

const mock = vi.hoisted(() => ({
  retry: vi.fn(), rev: 1, available: false, validating: false,
  error: undefined as unknown, reason: undefined as string | undefined,
}));
vi.mock("@/lib/filterContext", () => ({ useFilters: () => ({ dbRev: mock.rev }) }));
vi.mock("@/lib/clientApi", () => ({
  useApi: (path: string | null) => ({
    mutate: mock.retry,
    isValidating: mock.validating,
    error: mock.error,
    data: mock.error ? undefined : {
      status: mock.reason ? "insufficient_data" : "no_candidates",
      insufficiency: mock.reason && { code: "database_unavailable", message: "The search has not finished." },
      target: { pulseId: path?.split("/")[3], games: 2, race: "Protoss" },
      candidates: [],
      scope: {
        searchedOpponents: 0, searchedGames: 0,
        community: { status: mock.available ? "searched" : "unavailable", reason: mock.reason, profiles: 1, compared: 1, games: 1 },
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
  mock.reason = undefined;
  mock.error = undefined;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("automatic fingerprint database retries", () => {
  it("gives the site-wide index two minutes to prepare without reporting an empty search or suggesting a re-sync", async () => {
    mock.reason = "index_building";
    render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    expect(screen.getByRole("status").textContent).toContain("preparing the site-wide replay search");
    expect(screen.queryByText(/The search has not finished|More replay evidence|No credible same-race|Your replay history|Re-sync/)).toBeNull();
    for (const [index, delay] of [5_000, 10_000, 15_000, 20_000, 30_000, 40_000].entries()) {
      await advance(delay - 1);
      expect(mock.retry).toHaveBeenCalledTimes(index);
      await advance(1);
      expect(mock.retry).toHaveBeenCalledTimes(index + 1);
    }
    await advance(3_600_000);
    expect(mock.retry).toHaveBeenCalledTimes(6);
    expect(screen.getByRole("status").textContent).not.toContain("automatically");
  });

  it("explains a dropped connection, waits for connectivity and shares the retry budget with unavailable results", async () => {
    mock.error = new TypeError("Failed to fetch");
    const online = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const view = render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    expect(screen.getByRole("alert").textContent).toContain("connection to SC2 Tools was interrupted");
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" }).hasAttribute("disabled")).toBe(true);
    await advance(60_000);
    expect(mock.retry).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    await advance(5_000);
    expect(mock.retry).toHaveBeenCalledTimes(1);
    mock.error = undefined;
    view.rerender(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    await advance(14_999);
    expect(mock.retry).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(mock.retry).toHaveBeenCalledTimes(2);
  });

  it("observes a busy search's Retry-After before sending a retry", async () => {
    mock.error = { status: 503, code: "identity_busy", retryAfterMs: 12_000, message: "Busy" };
    render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    expect(screen.getByRole("alert").textContent).toContain("site-wide replay search is busy");
    await advance(11_999);
    expect(mock.retry).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Try again" }).hasAttribute("disabled")).toBe(true);
    await advance(1);
    expect(mock.retry).toHaveBeenCalledTimes(1);
  });

  it("never retries 429s automatically and blocks manual attempts until Retry-After expires", async () => {
    mock.error = { status: 429, code: "rate_limited", retryAfterMs: 12_000, message: "Too many requests" };
    render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    const button = screen.getByRole("button", { name: "Try again" });
    expect(screen.getByRole("alert").textContent).toContain("Too many searches");
    await advance(11_999);
    expect(button.hasAttribute("disabled")).toBe(true);
    await advance(1);
    expect(button.hasAttribute("disabled")).toBe(false);
    await advance(600_000);
    expect(mock.retry).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(button); });
    expect(mock.retry).toHaveBeenCalledTimes(1);
  });

  it("retries timeouts but does not retry after permission is denied", async () => {
    mock.error = { status: 0, code: "request_timeout", message: "Timeout" };
    const view = render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    expect(screen.getByRole("alert").textContent).toContain("site-wide replay search timed out");
    await advance(5_000);
    expect(mock.retry).toHaveBeenCalledTimes(1);
    mock.error = { status: 403, code: "forbidden", message: "Not allowed." };
    view.rerender(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    expect(screen.getByRole("alert").textContent).not.toContain("automatically");
    await advance(600_000);
    expect(mock.retry).toHaveBeenCalledTimes(1);
  });

  it("backs off three times, then waits for manual retry without resetting the automatic budget", async () => {
    render(<OpponentIdentityCandidates pulseId="barcode" enabled />);
    expect(screen.queryByText("No credible same-race candidates yet")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("site-wide replay search is temporarily unavailable");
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
