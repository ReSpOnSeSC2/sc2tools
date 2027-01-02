import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { invitePath, type Room, type RoomInvite } from "@/lib/matchRoom";
import { readRoom, RoomRequestError, writeRoom } from "@/lib/matchRoomClient";
import { readMatchReplay, replayAction } from "@/lib/matchRoomReplay";
import { MatchRoom } from "../MatchRoom";

vi.mock("@/lib/matchRoomClient", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/matchRoomClient")>(),
  readRoom: vi.fn(),
  writeRoom: vi.fn(),
}));
vi.mock("@/lib/matchRoomReplay", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/matchRoomReplay")>(),
  readMatchReplay: vi.fn(),
  replayAction: vi.fn(),
}));

const seatA = { id: "r".repeat(32), role: "a", key: "a".repeat(64) } satisfies RoomInvite;
const host = { id: seatA.id, role: "host", key: "h".repeat(32) } satisfies RoomInvite;
const lobby = { phase: "lobby", ready: { a: false, b: false }, turn: null, deadline: null } satisfies Partial<Room>;
const play = { phase: "play", turn: null, deadline: null, order: [2] } satisfies Partial<Room>;
const turnB = { turn: { seat: "b", kind: "ban" } } satisfies Partial<Room>;
const replay = { replayScoring: true, reports: [], undoBy: null } satisfies Room["replay"];

/** A room in the veto, with Seat A to ban, unless `state` says otherwise. */
function room(rev: number, state: Partial<Room> = {}): Room {
  return {
    config: { format: 1, preset: "standard", maps: ["Alpha", "Bravo", "Charlie"], practice: false },
    rev, expiresAt: 90_000, serverTime: rev, phase: "veto",
    names: { a: "", b: "" }, ready: { a: true, b: true }, score: { a: 0, b: 0 },
    first: "a", turn: { seat: "a", kind: "ban" }, deadline: 30_000, moves: [], order: [], winners: [], ...state,
  };
}

const button = (name: string) => screen.getByRole("button", { name });
const title = (name: string) => screen.getByRole("heading", { name });

async function openRoom(first: Room, invite: RoomInvite = seatA) {
  vi.mocked(readRoom).mockResolvedValueOnce(first).mockResolvedValue(null);
  window.history.replaceState(null, "", invitePath(invite));
  render(<><button type="button">Site menu</button><MatchRoom /></>);
  await screen.findByRole("group", { name: "Series seats" });
}

/** act() holds React back, so a frame passes while the page still shows the old board, as on a slow machine. */
async function save(control: string, saved: Room) {
  vi.mocked(writeRoom).mockResolvedValueOnce(saved);
  await act(async () => {
    fireEvent.click(button(control));
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    expect(title("Map veto")).toBeTruthy();
  });
}

/** Brings in a change that someone else made, or the turn timer, as polling does. */
async function poll(next: Room) {
  vi.mocked(readRoom).mockResolvedValueOnce(next);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}

function chooseReplay() {
  fireEvent.change(screen.getByLabelText("Match replay"), { target: { files: [new File(["replay"], "game.SC2Replay")] } });
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); window.history.replaceState(null, "", "/"); });

test("the last veto focuses the score title when a frame passes before React draws it", async () => {
  await openRoom(room(1));
  await save("Ban Alpha", room(2));
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await save("Ban Bravo", room(3, play));
  expect(document.activeElement).toBe(title("Series score"));
  // Straight to the score title, with no stop at the title that goes. The page may scroll to it.
  expect(focus).toHaveBeenCalledTimes(1);
  expect(focus.mock.calls[0][0]?.preventScroll).toBeFalsy();
});

test("a veto that leaves maps to ban focuses the veto title", async () => {
  await openRoom(room(1));
  await save("Ban Alpha", room(2, turnB));
  expect(document.activeElement).toBe(title("Map veto"));
});

test("a saved replay report focuses the score title, not the button that opened the dialog", async () => {
  const series = { ...play, order: [2, 1, 0], replay } satisfies Partial<Room>;
  vi.mocked(readMatchReplay).mockResolvedValueOnce({ mapKey: "charlie", endedAt: 1, durationSec: 600, digests: { Win: "a", Loss: "b" } });
  vi.mocked(replayAction).mockResolvedValueOnce({ type: "report_replay", mapKey: "charlie", endedAt: 1, durationSec: 600,
    receipt: "r", toonDigests: { a: "a", b: "b" }, winnerSeat: "a" });
  await openRoom(room(1, series));
  chooseReplay();
  const won = await screen.findByRole("button", { name: "I won" });
  won.focus();
  vi.mocked(writeRoom).mockResolvedValueOnce(room(2, { ...series, winners: ["a"], score: { a: 1, b: 0 },
    replay: { ...replay, reports: [{ submittedBy: "a", confirmed: false }] } }));
  await act(async () => { fireEvent.click(won); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("Choose replay")).toBeTruthy();
  expect(document.activeElement).toBe(title("Series score"));
});

test("opening a room, saving a name and readying up leave the focus alone", async () => {
  await openRoom(room(1, lobby));
  expect(document.activeElement).toBe(document.body);
  const ready = button("Ready Seat A");
  ready.focus();
  fireEvent.change(screen.getByRole("textbox", { name: "Seat A name" }), { target: { value: "Blue" } });
  await save("Save name", room(2, { ...lobby, names: { a: "Blue", b: "" } }));
  expect(screen.getByText("Blue")).toBeTruthy();
  expect(document.activeElement).toBe(ready);
  await save("Ready Seat A", room(3, { ...lobby, ready: { a: true, b: false } }));
  expect(ready.textContent).toBe("Unready Seat A");
  expect(document.activeElement).toBe(ready);
});

test("a refused veto leaves the focus alone", async () => {
  await openRoom(room(1));
  vi.mocked(writeRoom).mockRejectedValueOnce(new RoomRequestError(409));
  const ban = button("Ban Alpha");
  ban.focus();
  await act(async () => { fireEvent.click(ban); });
  expect(screen.getByRole("alert").textContent).toMatch(/room changed/i);
  expect(document.activeElement).toBe(ban);
});

test("a veto that the other player finishes does not pull the focus back", async () => {
  await openRoom(room(1));
  await save("Ban Alpha", room(2, turnB));
  const menu = button("Site menu");
  menu.focus();
  await poll(room(3, play));
  expect(title("Series score")).toBeTruthy();
  expect(document.activeElement).toBe(menu);
});

test("the other player's last veto takes the focus from the veto title to the score title and does not scroll", async () => {
  await openRoom(room(1));
  await save("Ban Alpha", room(2, turnB));
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await poll(room(3, play));
  expect(document.activeElement).toBe(title("Series score"));
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
});

test("a map button keeps the focus until another device ends the veto, then the score title takes it", async () => {
  await openRoom(room(1));
  const ban = button("Ban Bravo");
  ban.focus();
  await poll(room(2));
  expect(document.activeElement).toBe(ban);
  await poll(room(3, play));
  expect(document.activeElement).toBe(title("Series score"));
});

test("the focus stays on the board when time runs out on a map button", async () => {
  await openRoom(room(1));
  button("Ban Bravo").focus();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_000);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Ban Bravo" })).toBeNull());
  expect(document.activeElement).toBe(title("Map veto"));
  await poll(room(2, play));
  expect(document.activeElement).toBe(title("Series score"));
});

test("a veto that the turn timer beats keeps the focus, then the score title takes it", async () => {
  await openRoom(room(1));
  let refuse!: (error: RoomRequestError) => void;
  vi.mocked(writeRoom).mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
  const ban = button("Ban Bravo");
  ban.focus();
  fireEvent.click(ban);
  // A browser takes the focus from a disabled button. jsdom does not, so check the button itself.
  expect(ban.getAttribute("aria-disabled")).toBe("true");
  expect(ban.hasAttribute("disabled")).toBe(false);
  vi.mocked(readRoom).mockResolvedValueOnce(room(2, play));
  await act(async () => { refuse(new RoomRequestError(409)); });
  expect(screen.getByRole("alert").textContent).toMatch(/room changed/i);
  expect(document.activeElement).toBe(title("Series score"));
});

test("a map button sends nothing while the room cannot be read", async () => {
  await openRoom(room(1));
  vi.mocked(readRoom).mockRejectedValueOnce(new RoomRequestError(503));
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(button("Retry connection")).toBeTruthy();
  fireEvent.click(button("Ban Bravo"));
  expect(writeRoom).not.toHaveBeenCalled();
});

test("the other player's last veto moves no focus when nothing has it", async () => {
  await openRoom(room(1));
  await save("Ban Alpha", room(2, turnB));
  title("Map veto").blur();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await poll(room(3, play));
  expect(title("Series score")).toBeTruthy();
  expect(document.activeElement).toBe(document.body);
  expect(focus).not.toHaveBeenCalled();
});

test("the open delete dialog keeps the focus when the players end the veto", async () => {
  await openRoom(room(1), host);
  fireEvent.click(button("Delete room now"));
  const cancel = button("Cancel");
  expect(document.activeElement).toBe(cancel);
  await poll(room(2, play));
  expect(title("Series score")).toBeTruthy();
  expect(document.activeElement).toBe(cancel);
});

test("a dialog that opens in the update that ends the veto keeps the focus", async () => {
  await openRoom(room(1), host);
  title("Map veto").focus();
  vi.mocked(readRoom).mockResolvedValueOnce(room(2, play));
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise(resolve => setTimeout(resolve));
    // The new room is here but not drawn yet, so React draws it together with the dialog.
    expect(title("Map veto")).toBeTruthy();
    fireEvent.click(button("Delete room now"));
  });
  expect(title("Series score")).toBeTruthy();
  expect(document.activeElement).toBe(button("Cancel"));
});

test("the open replay dialog keeps the focus when the other player's report ends the series", async () => {
  vi.mocked(readMatchReplay).mockReturnValue(new Promise(() => undefined));
  await openRoom(room(1, turnB));
  title("Map veto").focus();
  await poll(room(2, { ...play, replay }));
  chooseReplay();
  const close = button("Close");
  expect(document.activeElement).toBe(close);
  await poll(room(3, { ...play, phase: "complete", winners: ["b"], score: { a: 0, b: 1 },
    replay: { ...replay, reports: [{ submittedBy: "b", confirmed: false }] } }));
  expect(screen.getByText("Seat B wins the series.")).toBeTruthy();
  expect(document.activeElement).toBe(close);
});
