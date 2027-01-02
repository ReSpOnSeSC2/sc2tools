import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { invitePath, type Room, type RoomInvite } from "@/lib/matchRoom";
import { readRoom, RoomRequestError, writeRoom } from "@/lib/matchRoomClient";
import { MatchRoom } from "../MatchRoom";

vi.mock("@/lib/matchRoomClient", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/matchRoomClient")>(),
  readRoom: vi.fn(),
  writeRoom: vi.fn(),
}));

const seatA = { id: "r".repeat(32), role: "a", key: "a".repeat(64) } satisfies RoomInvite;
const lobby = { phase: "lobby", ready: { a: false, b: false }, turn: null, deadline: null } satisfies Partial<Room>;
const play = { phase: "play", turn: null, deadline: null, order: [2] } satisfies Partial<Room>;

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

async function openRoom(first: Room) {
  vi.mocked(readRoom).mockResolvedValueOnce(first).mockResolvedValue(null);
  window.history.replaceState(null, "", invitePath(seatA));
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

afterEach(() => { cleanup(); vi.resetAllMocks(); window.history.replaceState(null, "", "/"); });

test("the last veto focuses the score title when a frame passes before React draws it", async () => {
  await openRoom(room(1));
  await save("Ban Alpha", room(2));
  await save("Ban Bravo", room(3, play));
  expect(document.activeElement).toBe(title("Series score"));
});

test("a veto that leaves maps to ban focuses the veto title", async () => {
  await openRoom(room(1));
  await save("Ban Alpha", room(2, { turn: { seat: "b", kind: "ban" } }));
  expect(document.activeElement).toBe(title("Map veto"));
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
  await save("Ban Alpha", room(2, { turn: { seat: "b", kind: "ban" } }));
  const menu = button("Site menu");
  menu.focus();
  vi.mocked(readRoom).mockResolvedValueOnce(room(3, play));
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(title("Series score")).toBeTruthy();
  expect(document.activeElement).toBe(menu);
});
