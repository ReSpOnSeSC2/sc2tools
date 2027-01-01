import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { listHoldsBarcode, useOpponentAccountLabels } from "@/lib/useOpponentAccountLabels";
import { BARCODE, HANDLE } from "./opponentAccountRecord.fixture";

const useApiMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clientApi", () => ({ useApi: useApiMock }));

type Row = { name?: string; identities?: { name?: string }[] };

const PATH = "/v1/opponents/account-labels";
const LABELS = { [HANDLE]: { name: "DemoNimbus", source: "pro" } };
const BARCODE_ROWS: Row[] = [{ name: "SampleQuill" }, { name: BARCODE }];
const READABLE_ROWS: Row[] = [{ name: "SampleQuill" }, { name: "DemoTalon", identities: [{ name: "DemoTalon" }] }];
const mutate = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  mutate.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function answerWith(data: unknown) {
  useApiMock.mockReturnValue({ data, error: undefined, isLoading: false, mutate });
}

function mount(rows: Row[]) {
  return renderHook(
    ({ list, revision = 7 }: { list: Row[]; revision?: number }) => useOpponentAccountLabels(list, revision),
    { initialProps: { list: rows } as { list: Row[]; revision?: number } },
  );
}

function requestedPaths() {
  return useApiMock.mock.calls.map(([path]) => path as string | null);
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

test("a list holds a barcode when a row, or an account folded into one, is named like one", () => {
  expect(listHoldsBarcode(BARCODE_ROWS)).toBe(true);
  expect(listHoldsBarcode([{ name: "SampleQuill", identities: [{ name: "SampleQuill" }, { name: "lIlIlIlI" }] }])).toBe(true);
  expect(listHoldsBarcode(READABLE_ROWS)).toBe(false);
  expect(listHoldsBarcode([{}, { name: "" }, { identities: [] }, { identities: [{}] }])).toBe(false);
  expect(listHoldsBarcode([])).toBe(false);
});

test("a list with no barcode row makes no request", async () => {
  vi.useFakeTimers();
  answerWith({ labels: LABELS, partial: true });
  const { result, rerender } = mount(READABLE_ROWS);
  rerender({ list: [] });
  rerender({ list: [{ name: "TestHarbor" }] });
  await runOut();
  expect(requestedPaths().every((path) => path === null)).toBe(true);
  expect(mutate).not.toHaveBeenCalled();
  expect(result.current).toBeUndefined();
});

test("a list with a barcode row asks once for every label, with no automatic retry", () => {
  answerWith({ labels: LABELS, partial: false });
  const { result } = mount(BARCODE_ROWS);
  expect(useApiMock).toHaveBeenLastCalledWith(
    PATH,
    { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false },
    { timeoutMs: 30_000 },
  );
  expect(new Set(requestedPaths().filter(Boolean))).toEqual(new Set([PATH]));
  expect(result.current).toEqual(LABELS);
});

test("the labels stay asked for while a search leaves no barcode row on screen", () => {
  answerWith({ labels: LABELS, partial: false });
  const { result, rerender } = mount(READABLE_ROWS);
  expect(requestedPaths().at(-1)).toBeNull();
  rerender({ list: BARCODE_ROWS });
  expect(requestedPaths().at(-1)).toBe(PATH);
  rerender({ list: READABLE_ROWS });
  expect(requestedPaths().at(-1)).toBe(PATH);
  rerender({ list: [] });
  expect(requestedPaths().at(-1)).toBe(PATH);
  expect(result.current).toEqual(LABELS);
});

const UNUSABLE: readonly (readonly [string, unknown])[] = [
  ["no answer yet", undefined],
  ["another route's answer", { links: {}, partial: false }],
  ["an error body", { error: { code: "rate_limited" } }],
  ["labels with no partial flag", { labels: LABELS }],
  ["one label with an unknown source", { labels: { ...LABELS, "2-S2-1-7700002": { name: "DemoTalon", source: "guess" } }, partial: true }],
  ["one label carrying a number sign", { labels: { [HANDLE]: { name: "Demo#1234", source: "account" } }, partial: true }],
  ["one label that is itself a barcode", { labels: { [HANDLE]: { name: "lIlIlIlI", source: "current_name" } }, partial: true }],
];

test.each(UNUSABLE)("%s gives no labels and is not asked for again", async (_what, data) => {
  vi.useFakeTimers();
  answerWith(data);
  const { result } = mount(BARCODE_ROWS);
  expect(result.current).toBeUndefined();
  await runOut();
  expect(mutate).not.toHaveBeenCalled();
});

test("a partial answer is asked again after 2 s, 5 s and 10 s, then never again", async () => {
  vi.useFakeTimers();
  answerWith({ labels: LABELS, partial: true });
  const { result } = mount(BARCODE_ROWS);
  expect(result.current).toEqual(LABELS);
  await advance(1_999);
  expect(mutate).toHaveBeenCalledTimes(0);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(1);
  await advance(4_999);
  expect(mutate).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(2);
  await advance(9_999);
  expect(mutate).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(3);
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

test("a complete answer is never asked for again", async () => {
  vi.useFakeTimers();
  answerWith({ labels: LABELS, partial: false });
  mount(BARCODE_ROWS);
  await runOut();
  expect(mutate).not.toHaveBeenCalled();
});

test("the labels are asked for again when the player's games change, and stay until the answer is in", () => {
  answerWith({ labels: LABELS, partial: false });
  const { result, rerender } = mount(BARCODE_ROWS);
  rerender({ list: [...BARCODE_ROWS] });
  expect(mutate).not.toHaveBeenCalled();
  rerender({ list: BARCODE_ROWS, revision: 8 });
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(result.current).toEqual(LABELS);
  rerender({ list: [...BARCODE_ROWS], revision: 8 });
  expect(mutate).toHaveBeenCalledTimes(1);
  // The same address as before: a new one would take the labels off the page until it is answered.
  expect(new Set(requestedPaths().filter(Boolean))).toEqual(new Set([PATH]));
});

test("games that came in before the first barcode cost no second request", () => {
  answerWith({ labels: LABELS, partial: false });
  const { rerender } = mount(READABLE_ROWS);
  rerender({ list: READABLE_ROWS, revision: 8 });
  rerender({ list: BARCODE_ROWS, revision: 9 });
  expect(requestedPaths().at(-1)).toBe(PATH);
  expect(mutate).not.toHaveBeenCalled();
  rerender({ list: BARCODE_ROWS, revision: 10 });
  expect(mutate).toHaveBeenCalledTimes(1);
});

test("after new games a partial answer gets its three extra requests again", async () => {
  vi.useFakeTimers();
  answerWith({ labels: LABELS, partial: true });
  const { rerender } = mount(BARCODE_ROWS);
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(3);
  rerender({ list: BARCODE_ROWS, revision: 8 });
  expect(mutate).toHaveBeenCalledTimes(4);
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(7);
});

test("it stops asking as soon as an answer is complete, and a changing list does not start over", async () => {
  vi.useFakeTimers();
  answerWith({ labels: {}, partial: true });
  const { result, rerender } = mount(BARCODE_ROWS);
  await advance(2_000);
  expect(mutate).toHaveBeenCalledTimes(1);
  rerender({ list: READABLE_ROWS });
  rerender({ list: [...BARCODE_ROWS] });
  await advance(5_000);
  expect(mutate).toHaveBeenCalledTimes(2);
  answerWith({ labels: LABELS, partial: false });
  rerender({ list: BARCODE_ROWS });
  expect(result.current).toEqual(LABELS);
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(2);
});
