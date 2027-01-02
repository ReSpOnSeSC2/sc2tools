import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  BARCODE,
  HANDLE,
  OTHER_HANDLE,
  bareReadyRecord,
  readyRecord,
  seenName,
  unresolvedRecord,
} from "@/lib/__tests__/opponentAccountRecord.fixture";
import { OpponentAccountEvidence } from "../OpponentAccountEvidence";

const useApiMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clientApi", () => ({ useApi: useApiMock }));

type Answer = { data?: unknown; error?: { status: number; code: string; message: string }; isLoading?: boolean };

const TITLE = "Account record from SC2Pulse";
const CHECKING = "Checking SC2Pulse…";
const UNLISTED = "SC2Pulse could not list this account's characters.";
const NO_RECORD = "Account details are not available.";
const NO_ANSWER = "SC2Pulse may be down or busy. Try again later.";
const mutate = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  mutate.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function failure(status: number): Answer["error"] {
  return { status, code: `http_${status}`, message: "The request failed." };
}

function answerWith(answer: Answer) {
  useApiMock.mockReturnValue({ data: undefined, error: undefined, isLoading: false, mutate, ...answer });
}

function evidence(name = BARCODE, pulseId = HANDLE) {
  return <OpponentAccountEvidence pulseId={pulseId} name={name} />;
}

/** What the closed card shows, as one text. */
function closedText() {
  const card = screen.getByRole("region", { name: TITLE });
  return (card.querySelector("summary") ?? card.lastElementChild)?.textContent;
}

/** What a screen reader is told about the closed card. */
function announced() {
  return screen.getByRole("status").textContent;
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

test("a barcode opponent's record is asked for by its own path, with no automatic retry", () => {
  answerWith({ data: readyRecord() });
  render(evidence());
  expect(useApiMock).toHaveBeenCalledWith(
    `/v1/opponents/${HANDLE}/account-record`,
    { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false },
    { timeoutMs: 30_000 },
  );
  cleanup();
  useApiMock.mockClear();
  render(evidence("lIlIlIlI", "odd id/7"));
  expect(requestedPaths()).toEqual(["/v1/opponents/odd%20id%2F7/account-record"]);
});

test.each(["SampleQuill", "[Demo] SampleQuill", "IlIlIlIx", "", "   "])(
  "an opponent named %j makes no request and shows nothing",
  async (name) => {
    vi.useFakeTimers();
    answerWith({ data: bareReadyRecord({ partial: true }), isLoading: true });
    const { container } = render(evidence(name));
    expect(container.innerHTML).toBe("");
    await runOut();
    expect(requestedPaths().every((path) => path === null)).toBe(true);
    expect(mutate).not.toHaveBeenCalled();
    expect(container.innerHTML).toBe("");
  },
);

const UNAVAILABLE: readonly (readonly [string, Answer])[] = [
  ["a withheld record", { data: { status: "withheld" } }],
  ["another route's answer", { data: { links: {}, partial: false } }],
  ["a profile", { data: { pulseId: HANDLE, name: BARCODE, displayNameSample: BARCODE, games: [] } }],
  ["an unknown status", { data: { status: "pending" } }],
  ["a record with one wrong field", { data: { ...readyRecord(), checkedAt: "yesterday" } }],
  ["an error body", { data: { error: { code: "not_found" } } }],
  ["a 404", { error: failure(404) }],
  ["a 403", { error: failure(403) }],
  ["a 429", { error: failure(429) }],
  ["a 500", { error: failure(500) }],
  ["a 503", { error: failure(503) }],
  ["a 404 after an earlier record", { data: readyRecord(), error: failure(404) }],
  ["a 403 after an earlier record", { data: readyRecord(), error: failure(403) }],
];

// A removed profile must not be told from a request that failed, so all of these read the same, to the letter.
test.each(UNAVAILABLE)("%s reads like any other failed request, and is not asked for again", async (_what, answer) => {
  vi.useFakeTimers();
  answerWith({ error: failure(503) });
  const failed = render(evidence()).container.innerHTML;
  cleanup();
  answerWith(answer);
  const { container } = render(evidence());
  expect(closedText()).toBe(NO_RECORD);
  expect(container.innerHTML).toBe(failed);
  await runOut();
  expect(container.innerHTML).toBe(failed);
  expect(mutate).not.toHaveBeenCalled();
});

test("an opponent whose newest name is readable is said to have another name, and is not asked for again", async () => {
  vi.useFakeTimers();
  answerWith({ data: { status: "not_barcode" } });
  render(evidence());
  expect(closedText()).toBe("Last seen under another nameOpen the opponent's page to see its newest name.");
  await runOut();
  expect(mutate).not.toHaveBeenCalled();
});

test.each([
  ["with an Accounts filter that line says so", "filtered dossier", "Clear the Accounts filter to see its newest name."],
  ["without one that line gives no advice", "dossier", ""],
] as const)("on the opponent's own page %s, and nothing else is different", (_what, page, advice) => {
  const onDossier = <OpponentAccountEvidence pulseId={HANDLE} name={BARCODE} page={page} />;
  answerWith({ data: { status: "not_barcode" } });
  render(onDossier);
  expect(closedText()).toBe(`Last seen under another name${advice}`);
  for (const answer of [{ data: readyRecord() }, { error: failure(503) }, { isLoading: true }]) {
    cleanup();
    answerWith(answer);
    const here = render(onDossier).container.textContent;
    cleanup();
    expect(here).toBe(render(evidence()).container.textContent);
  }
});

test.each<[string, Answer]>([
  ["the first answer is on its way", { isLoading: true }],
  ["the request has not started yet", {}],
  ["a request that failed is asked again", { error: failure(500), isLoading: true }],
])("the card is there, and says it is checking, while %s", (_when, answer) => {
  answerWith(answer);
  render(evidence());
  const card = screen.getByRole("region", { name: TITLE });
  expect(card.getAttribute("aria-busy")).toBe("true");
  expect([closedText(), announced()]).toEqual([CHECKING, CHECKING]);
  expect(card.querySelector("details")).toBeNull();
});

test("a screen reader is told what was found, by the element that said it was checking", () => {
  answerWith({ isLoading: true });
  const view = render(evidence());
  const status = screen.getByRole("status");
  answerWith({ data: readyRecord() });
  view.rerender(evidence());
  expect(screen.getByRole("status")).toBe(status);
  expect(announced()).toBe("Pro profile: DemoNimbus. From SC2Pulse's community player list.");
  answerWith({ data: bareReadyRecord() });
  view.rerender(evidence());
  expect(screen.getByRole("status")).toBe(status);
  expect(announced()).toBe(`No readable name. ${UNLISTED}`);
  answerWith({ error: failure(500) });
  view.rerender(evidence());
  expect(announced()).toBe(NO_RECORD);
});

test("a partial record is asked again after 2 s, 5 s and 10 s, then never again", async () => {
  vi.useFakeTimers();
  answerWith({ data: bareReadyRecord({ partial: true }) });
  render(evidence());
  expect(closedText()).toBe(CHECKING);
  expect(screen.queryByText(UNLISTED)).toBeNull();
  await advance(1_999);
  expect(mutate).toHaveBeenCalledTimes(0);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(1);
  await advance(4_999);
  expect(mutate).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(closedText()).toBe(CHECKING);
  await advance(9_999);
  expect(mutate).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(3);
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

test("once it stops asking, what is still missing is said plainly", async () => {
  vi.useFakeTimers();
  answerWith({ data: bareReadyRecord({ partial: true }) });
  render(evidence());
  const more = () => screen.getByRole("region", { name: TITLE }).querySelector("details");
  // While nothing is known there is nothing to open.
  expect(more()).toBeNull();
  await runOut();
  expect(more()).not.toBeNull();
  expect(screen.queryByText(CHECKING)).toBeNull();
  expect(closedText()).toBe(`No readable name${UNLISTED}`);
});

test("a name that is already known shows while the rest is still being checked", () => {
  answerWith({ data: readyRecord({ partial: true, charactersListed: false, characters: [] }) });
  render(evidence());
  expect(closedText()).toMatch(/^Pro profile: DemoNimbus/);
  const more = screen.getByRole("region", { name: TITLE }).querySelector("details > div");
  expect(more?.textContent).toContain(CHECKING);
  expect(more?.textContent).not.toContain(UNLISTED);
});

test("while SC2Pulse gives no answer it is asked again, and the card says so only at the end", async () => {
  vi.useFakeTimers();
  answerWith({ data: unresolvedRecord("unavailable") });
  render(evidence());
  expect(closedText()).toBe(CHECKING);
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(3);
  expect(closedText()).toBe(`No answer from SC2Pulse${NO_ANSWER}`);
  expect(announced()).toBe(`No answer from SC2Pulse. ${NO_ANSWER}`);
});

test("without an answer from SC2Pulse a name from a replay shows at once, and the rest as being checked", async () => {
  vi.useFakeTimers();
  const label = { name: "TestHarbor", source: "seen_name" } as const;
  answerWith({ data: unresolvedRecord("unavailable", { label, seenNames: [seenName()] }) });
  render(evidence());
  const more = () => screen.getByRole("region", { name: TITLE }).querySelector("details > div")?.textContent;
  expect(closedText()).toMatch(/^Also seen as TestHarbor/);
  expect(more()).toContain(CHECKING);
  expect(more()).not.toContain(NO_ANSWER);
  await runOut();
  expect(closedText()).toMatch(/^Also seen as TestHarbor/);
  expect(more()).toContain(NO_ANSWER);
  expect(more()).not.toContain(CHECKING);
});

test("it stops asking as soon as the record is complete", async () => {
  vi.useFakeTimers();
  answerWith({ data: bareReadyRecord({ partial: true }) });
  const view = render(evidence());
  await advance(2_000);
  expect(mutate).toHaveBeenCalledTimes(1);
  answerWith({ data: readyRecord() });
  view.rerender(evidence());
  expect(screen.queryByText(CHECKING)).toBeNull();
  expect(screen.getByText("Battle.net account name:")).toBeTruthy();
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(1);
});

const SETTLED: readonly (readonly [string, unknown])[] = [
  ["a complete record", readyRecord()],
  ["a character SC2Pulse does not know", unresolvedRecord("unknown_character")],
  ["a region SC2Pulse does not track", { status: "unsupported" }],
];

test.each(SETTLED)("%s is not asked for again", async (_what, data) => {
  vi.useFakeTimers();
  answerWith({ data });
  render(evidence());
  expect(closedText()).not.toBe(NO_RECORD);
  expect(screen.queryByText(CHECKING)).toBeNull();
  await runOut();
  expect(mutate).not.toHaveBeenCalled();
});

test("a record on screen stays when asking again fails", async () => {
  vi.useFakeTimers();
  const record = readyRecord({ partial: true });
  answerWith({ data: record });
  const view = render(evidence());
  await advance(2_000);
  answerWith({ data: record, error: failure(500) });
  view.rerender(evidence());
  expect(screen.getByRole("region", { name: TITLE })).toBeTruthy();
  expect(screen.getByText("Current name on SC2Pulse:")).toBeTruthy();
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(3);
  expect(screen.getByText("Current name on SC2Pulse:")).toBeTruthy();
});

test("a record the API later refuses is taken down and not asked for again", async () => {
  vi.useFakeTimers();
  const record = readyRecord({ partial: true });
  answerWith({ data: record });
  const view = render(evidence());
  await advance(2_000);
  expect(mutate).toHaveBeenCalledTimes(1);
  answerWith({ data: record, error: failure(404) });
  view.rerender(evidence());
  expect(closedText()).toBe(NO_RECORD);
  expect(view.container.textContent).not.toMatch(/Demo|Sample/);
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(1);
});

test("another opponent's card starts closed", () => {
  answerWith({ data: readyRecord() });
  const view = render(evidence());
  const more = () => screen.getByRole("region", { name: TITLE }).querySelector("details") as HTMLDetailsElement;
  more().open = true;
  view.rerender(evidence(BARCODE, OTHER_HANDLE));
  expect(more().open).toBe(false);
});

test("another opponent asks for its own record and gets its own three extra requests", async () => {
  vi.useFakeTimers();
  answerWith({ data: bareReadyRecord({ partial: true }) });
  const view = render(evidence());
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(3);
  view.rerender(evidence(BARCODE, OTHER_HANDLE));
  expect(requestedPaths().at(-1)).toBe(`/v1/opponents/${OTHER_HANDLE}/account-record`);
  await runOut();
  expect(mutate).toHaveBeenCalledTimes(6);
});
