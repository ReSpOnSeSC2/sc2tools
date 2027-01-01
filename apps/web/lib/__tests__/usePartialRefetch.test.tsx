import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PARTIAL_REFETCH_DELAYS_MS, usePartialRefetch } from "@/lib/usePartialRefetch";

type Props = { partial: boolean; refetch: () => unknown; scope: string };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(initialProps: Props) {
  return renderHook(({ partial, refetch, scope }: Props) => usePartialRefetch(partial, refetch, scope), { initialProps });
}

/** Move the clock, then let a fired request settle and React apply it. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Run the clock far past every wait. React plans the next wait after each render. */
async function runOut() {
  for (let step = 0; step < 6; step += 1) await advance(60_000);
}

test("the waits are about 2 s, 5 s and 10 s", () => {
  expect(PARTIAL_REFETCH_DELAYS_MS).toEqual([2_000, 5_000, 10_000]);
});

test("nothing is asked again while the answer is complete", async () => {
  const refetch = vi.fn().mockResolvedValue(undefined);
  const { result } = mount({ partial: false, refetch, scope: "a" });
  expect(result.current).toBe(false);
  await advance(120_000);
  expect(refetch).not.toHaveBeenCalled();
  expect(result.current).toBe(false);
});

test("a partial answer is asked again after 2 s, 5 s and 10 s, then never again", async () => {
  const refetch = vi.fn().mockResolvedValue(undefined);
  const { result } = mount({ partial: true, refetch, scope: "a" });
  expect(result.current).toBe(true);
  await advance(1_999);
  expect(refetch).toHaveBeenCalledTimes(0);
  await advance(1);
  expect(refetch).toHaveBeenCalledTimes(1);
  await advance(4_999);
  expect(refetch).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(refetch).toHaveBeenCalledTimes(2);
  expect(result.current).toBe(true);
  await advance(9_999);
  expect(refetch).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(refetch).toHaveBeenCalledTimes(3);
  expect(result.current).toBe(false);
  await runOut();
  expect(refetch).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

test("it stops as soon as an answer is complete", async () => {
  const refetch = vi.fn().mockResolvedValue(undefined);
  const { result, rerender } = mount({ partial: true, refetch, scope: "a" });
  await advance(2_000);
  expect(refetch).toHaveBeenCalledTimes(1);
  rerender({ partial: false, refetch, scope: "a" });
  expect(result.current).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  await runOut();
  expect(refetch).toHaveBeenCalledTimes(1);
});

test("a request that fails counts as one of the three", async () => {
  const rejecting = vi.fn().mockRejectedValue(new Error("offline"));
  const first = mount({ partial: true, refetch: rejecting, scope: "a" });
  await runOut();
  expect(rejecting).toHaveBeenCalledTimes(3);
  expect(first.result.current).toBe(false);
  first.unmount();

  const throwing = vi.fn(() => {
    throw new Error("offline");
  });
  const second = mount({ partial: true, refetch: throwing, scope: "a" });
  await runOut();
  expect(throwing).toHaveBeenCalledTimes(3);
  expect(second.result.current).toBe(false);
});

test("the next wait starts only after the request has settled", async () => {
  let settle: () => void = () => undefined;
  const slow = vi.fn(() => new Promise<void>((resolve) => {
    settle = resolve;
  }));
  const { result } = mount({ partial: true, refetch: slow, scope: "a" });
  await advance(2_000);
  expect(slow).toHaveBeenCalledTimes(1);
  await advance(60_000);
  expect(slow).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(true);
  settle();
  await advance(0);
  await advance(4_999);
  expect(slow).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(slow).toHaveBeenCalledTimes(2);
});

test("another scope starts a new count", async () => {
  const refetch = vi.fn().mockResolvedValue(undefined);
  const { result, rerender } = mount({ partial: true, refetch, scope: "a" });
  await runOut();
  expect(refetch).toHaveBeenCalledTimes(3);
  expect(result.current).toBe(false);
  rerender({ partial: true, refetch, scope: "b" });
  expect(result.current).toBe(true);
  await advance(2_000);
  expect(refetch).toHaveBeenCalledTimes(4);
  await runOut();
  expect(refetch).toHaveBeenCalledTimes(6);
  rerender({ partial: true, refetch, scope: "a" });
  await advance(2_000);
  expect(refetch).toHaveBeenCalledTimes(7);
});

test("a late answer for the previous scope does not restart the next scope's count", async () => {
  const settles: Array<() => void> = [];
  const refetch = vi.fn(() => new Promise<void>((resolve) => {
    settles.push(resolve);
  }));
  const { rerender } = mount({ partial: true, refetch, scope: "a" });
  await advance(2_000);
  expect(refetch).toHaveBeenCalledTimes(1);
  rerender({ partial: true, refetch, scope: "b" });
  await advance(2_000);
  expect(refetch).toHaveBeenCalledTimes(2);
  settles[1]();
  await advance(0);
  // The first scope's request answers only now. The second scope has used one of its three.
  settles[0]();
  await advance(0);
  await advance(4_999);
  expect(refetch).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(refetch).toHaveBeenCalledTimes(3);
});

test("the newest request function is the one that runs", async () => {
  const stale = vi.fn().mockResolvedValue(undefined);
  const fresh = vi.fn().mockResolvedValue(undefined);
  const { rerender } = mount({ partial: true, refetch: stale, scope: "a" });
  await advance(1_000);
  rerender({ partial: true, refetch: fresh, scope: "a" });
  await advance(1_000);
  expect(stale).not.toHaveBeenCalled();
  expect(fresh).toHaveBeenCalledTimes(1);
});

test("nothing is asked after the view is gone", async () => {
  const refetch = vi.fn().mockResolvedValue(undefined);
  const { unmount } = mount({ partial: true, refetch, scope: "a" });
  await advance(1_500);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  await runOut();
  expect(refetch).not.toHaveBeenCalled();
});

test("a request that settles after the view is gone changes nothing", async () => {
  let settle: () => void = () => undefined;
  const slow = vi.fn(() => new Promise<void>((resolve) => {
    settle = resolve;
  }));
  const { result, unmount } = mount({ partial: true, refetch: slow, scope: "a" });
  await advance(2_000);
  unmount();
  settle();
  await runOut();
  expect(slow).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(true);
});
