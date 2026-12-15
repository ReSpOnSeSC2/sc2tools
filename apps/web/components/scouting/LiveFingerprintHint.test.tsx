import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { formatDate } from "@/lib/i18n/format";
import type { LiveGameEnvelope } from "@/components/overlay/types";
import { DockScout } from "@/components/dock/DockScout";
import { ScoutingBriefCard } from "./ScoutingBriefCard";

const auth = vi.hoisted(() => ({
  userId: "owner", isLoaded: true, isSignedIn: true, getToken: vi.fn(async () => "owner-token"),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth }));

const fetchMock = vi.fn();
const pulseId = "1-S2-1-42";
function live(id = pulseId) {
  return {
    type: "liveGameState", phase: "match_loading", capturedAt: 1, gameKey: "match",
    players: [
      { name: "Owner", type: "user", race: "Terran", result: "Undecided" },
      { name: "lIlIll", type: "user", race: "Zerg", result: "Undecided" },
    ],
    opponent: { name: "lIlIll", race: "Zerg", toonHandle: id },
    streamerHistory: {
      oppName: "lIlIll", oppRace: "Z", oppPulseId: id,
      opponentIdentityMatched: true, opponentNotesWritable: true,
    },
  } satisfies LiveGameEnvelope;
}

function result() {
  return {
    status: "ready", eligibility: { eligible: true, isBarcode: true },
    target: { pulseId, race: "Zerg", raceCode: "Z" }, assessment: { status: "lead", matchQuality: "close" },
    scope: { community: { status: "searched", compared: 240 } },
    candidates: [{ rank: 1, race: "Zerg", name: "ExampleOpponent", patternMatch: 0.87,
      sample: { targetEvidenceGames: 1, candidateEvidenceGames: 6 } }],
  };
}

function unlikelyResult() {
  return {
    ...result(), assessment: { status: "insufficient", matchQuality: "unlikely" },
    scope: { community: { ...result().scope.community, targetGames: 2 } },
  };
}

function regionalResult() {
  const response = result(), row = response.candidates[0];
  return {
    ...response, candidates: [
      { ...row, pulseId: "98-S2-1-100", region: "PTR" },
      { ...row, pulseId: "2-S2-1-101", region: "EU", rank: 2 },
    ],
    assessment: { status: "ambiguous", matchQuality: "close",
      regionalPair: { unitType: "Hatchery", slots: [2, 5, 7] } },
  };
}

const firstSeen = "2024-05-17T00:00:01.000Z";
const lastSeen = "2026-01-10T20:45:00.000Z";
const date = (value: string) => formatDate(value, { dateStyle: "medium", timeZone: "UTC" });
function withNames() {
  const data = result();
  return {
    ...data,
    target: {
      ...data.target,
      otherNames: [{ name: "PastCharacter", games: 7, firstSeen, lastSeen }],
      associatedNames: [
        { name: "Alongside", games: 1, source: "account", firstSeen, lastSeen: firstSeen },
        { name: "Elsewhere", games: 3, source: "player", lastSeen },
      ],
    },
    candidates: [{
      ...data.candidates[0],
      nameMatches: [{ name: "PastCharacter", source: "character" }, { name: "Alongside", source: "player" }],
      associatedNames: ["ExampleOpponent", "PastCharacter", "OtherAccount", "otheraccount", "MoreNames"],
    }],
  };
}

function pulseLive() {
  return {
    ...live(), streamerHistory: undefined,
    opponent: { name: "lIlIll", race: "Zerg",
      profile: { confidence: 1, pulse_character_id: 123, battle_tag: "lIlIll#4321", region: "US" } },
  } satisfies LiveGameEnvelope;
}

function pulseResult() {
  return { ...result(), target: { ...result().target, livePulseCharacterId: "123" } };
}

function card(value: LiveGameEnvelope, large = false) {
  return <SWRConfig value={{ provider: () => new Map() }}>
    <ScoutingBriefCard live={value} large={large} />
  </SWRConfig>;
}

beforeEach(() => {
  auth.userId = "owner";
  auth.isSignedIn = true;
  auth.isLoaded = true;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("private live barcode comparison", () => {
  it("shows UTC replay dates, exact-source overlaps and expanded associated names beside a gameplay lead", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(withNames()));
    render(card({ ...live(), phase: "match_in_progress" }));
    expect(await screen.findByText("ExampleOpponent")).toBeTruthy();
    const history = screen.getByRole("region", { name: "Replay name history" });
    expect(history.closest("[hidden]")).toBeNull();
    expect(history.textContent).toContain("Names add no points");
    const row = screen.getByText("PastCharacter").closest("li");
    expect(row?.textContent).toContain("This character");
    expect(row?.textContent).toContain(`${date(firstSeen)} – ${date(lastSeen)} · 7 games`);
    expect(row?.textContent).toContain("Name matches gameplay lead");
    const details = screen.getByText("2 more names");
    expect(details.closest("details")?.open).toBe(false);
    fireEvent.click(details);
    const linked = screen.getByText("Alongside").closest("li");
    expect(linked?.textContent).toContain("Same Battle.net account");
    expect(linked?.textContent).toContain(`${date(firstSeen)} · 1 game`);
    expect(linked?.textContent).not.toMatch(/matches gameplay lead|–/);
    expect(screen.getByText("Elsewhere").closest("li")?.textContent).toContain(`Last seen ${date(lastSeen)}`);
    expect(screen.getByText("OtherAccount")).toBeTruthy();
    expect(screen.queryByText("otheraccount")).toBeNull();
    fireEvent.click(screen.getByText("1 more profile name"));
    expect(screen.getByText("MoreNames").closest("details")?.open).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    { status: "insufficient_data" },
    { status: "no_candidates" },
    { assessment: { status: "ambiguous" } },
    { scope: { community: { status: "unavailable" } } },
    { scope: { community: { status: "searched", compared: 60, openingSeconds: 24 } } },
  ])("keeps name records without surfacing a withheld candidate or implying a gameplay match %#", async patch => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...withNames(), ...patch }));
    render(card({ ...live(), phase: "match_in_progress" }));
    expect(await screen.findByText("PastCharacter")).toBeTruthy();
    expect(screen.getByText("Elsewhere")).toBeTruthy();
    expect(screen.queryByText(/ExampleOpponent|OtherAccount|MoreNames|Possible match|matches gameplay lead/)).toBeNull();
  });

  it("indicates partial history and missing dates without treating earlier names as proof of another account", async () => {
    const data = unlikelyResult();
    fetchMock.mockResolvedValueOnce(Response.json({ ...data, target: { ...data.target, nameHistoryIncomplete: true,
      otherNames: [{ name: "OldName", games: 2, firstSeen: "invalid" }, { name: "IIIIIIII", games: 1 }] } }));
    render(card(live()));
    expect(await screen.findByText("OldName")).toBeTruthy();
    expect(screen.getByText(/Dates unavailable/)).toBeTruthy();
    expect(screen.getByText(/history may be incomplete/)).toBeTruthy();
    expect(screen.getByText(/No close gameplay match/)).toBeTruthy();
    expect(screen.queryByText(/likely has no other|Invalid Date|IIIIIIII|ExampleOpponent/)).toBeNull();
  });

  it("labels a tentative Pulse lookup and removes its history before a failed rematch", async () => {
    const names = withNames();
    fetchMock.mockResolvedValueOnce(Response.json({ ...names, target: { ...names.target, livePulseCharacterId: "123" } }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }));
    const view = render(card(pulseLive()));
    const history = await screen.findByRole("region", { name: "Replay name history" });
    expect(history.textContent).toContain("Tentative SC2Pulse lookup");
    view.rerender(card({ ...pulseLive(), gameKey: "next-game" }));
    expect(screen.queryByText("PastCharacter")).toBeNull();
    expect(await screen.findByText(/Possible identities stay hidden/)).toBeTruthy();
    expect(screen.queryByText(/PastCharacter|Alongside|OtherAccount/)).toBeNull();
  });

  it.each([{ pulseId: "1-S2-1-77" }, { raceCode: "P" }, { livePulseCharacterId: "345" }])(
    "suppresses history for the wrong target, race or Pulse account %#", async patch => {
      const data = withNames();
      fetchMock.mockResolvedValueOnce(Response.json({ ...data, target: { ...data.target, livePulseCharacterId: "123", ...patch } }));
      render(card({ ...pulseLive(), streamerHistory: live().streamerHistory }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      await waitFor(() => expect(screen.queryByText("Comparing prior replays…")).toBeNull());
      expect(screen.queryByText(/PastCharacter|Alongside|OtherAccount|ExampleOpponent/)).toBeNull();
    },
  );

  it.each([
    { assignmentTimingPriority: true },
    { evidence: { assignmentTiming: { unitType: "Drone", profiles: 1, compared: 912 } } },
  ])("suppresses an inconsistent lead when assignment timing requires review %#", async patch => {
    const data = result();
    fetchMock.mockResolvedValueOnce(Response.json({
      ...data, candidates: [{ ...data.candidates[0], ...patch }],
    }));
    render(card(live()));
    expect(await screen.findByText("Opening assignment timing needs review.")).toBeTruthy();
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    expect(screen.queryByText(/Possible match|Provisional match/)).toBeNull();
  });

  it("labels the recent fit separately from the full history for a new encounter", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...result(),
      scope: { community: { ...result().scope.community, targetGames: 19, fullTimelineGames: 8 } } }));
    render(card({ ...live(), streamerHistory: undefined }));
    expect(await screen.findByText(/87% recent pattern similarity · 1 barcode game · 6 candidate games/)).toBeTruthy();
    expect(screen.queryByText(/19 barcode games/)).toBeNull();
  });

  it("shows a previous character name in a compact brief and drops it on a changed account", async () => {
    const record = { ...result(), status: "linked_identity", candidates: [],
      identity: { source: "previous_name", name: "FormerName", games: 1 } };
    fetchMock.mockResolvedValueOnce(Response.json(record)).mockResolvedValueOnce(Response.json(record));
    const view = render(card({ ...live(), phase: "match_in_progress" }));
    expect((await screen.findByText("FormerName")).closest("[hidden]")).toBeNull();
    expect(screen.getByText("Previous name on this character · 1 game")).toBeTruthy();
    expect(screen.queryByText(/Possible match|pattern similarity|Tentative SC2Pulse lookup/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Review fingerprint" })).toBeNull();
    view.rerender(card(live("1-S2-1-41")));
    expect(screen.queryByText("FormerName")).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Comparing prior replays…")).toBeNull());
    expect(screen.queryByText("FormerName")).toBeNull();
  });

  it("keeps the tentative Pulse warning beside a previous name and drops it on a failed rematch lookup", async () => {
    const record = { ...pulseResult(), status: "linked_identity", candidates: [],
      identity: { source: "previous_name", name: "FormerName", games: 9 } };
    fetchMock.mockResolvedValueOnce(Response.json(record)).mockResolvedValueOnce(Response.json({}, { status: 503 }));
    const view = render(card(pulseLive()));
    const status = (await screen.findByText("FormerName")).closest("[role=status]");
    expect(status?.textContent).toContain("Tentative SC2Pulse lookup");
    expect(status?.textContent).not.toContain("%");
    view.rerender(card({ ...pulseLive(), gameKey: "second" }));
    expect(screen.queryByText("FormerName")).toBeNull();
    expect(await screen.findByText(/Possible identities stay hidden/)).toBeTruthy();
    expect(screen.queryByText("FormerName")).toBeNull();
  });

  it.each([{ race: "Protoss" }, { livePulseCharacterId: "234" }])("withholds a previous name for a conflicting live target %#", async patch => {
    const record = pulseResult();
    fetchMock.mockResolvedValueOnce(Response.json({ ...record, target: { ...record.target, ...patch },
      status: "linked_identity", candidates: [], identity: { source: "previous_name", name: "FormerName", games: 9 } }));
    render(card(pulseLive()));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText("Comparing prior replays…")).toBeNull());
    expect(screen.queryByText("FormerName")).toBeNull();
  });

  it("checks prior replays once per active account and keeps a lead visible in the compact brief", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(result()));
    const view = render(card(live()));
    expect(screen.getByText("Comparing prior replays…")).toBeTruthy();
    expect(await screen.findByText("ExampleOpponent")).toBeTruthy();
    expect(screen.getByText(/Unverified, based on prior replays/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Review fingerprint" });
    expect(link.getAttribute("href")).toBe(`/app/opponents/${pulseId}#dossier-identity`);
    for (let t = 1; t <= 8; t++) view.rerender(card({ ...live(), phase: "match_in_progress", displayTime: t }));
    expect(screen.getByText("ExampleOpponent").closest("[hidden]")).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/v1\/opponents\/1-S2-1-42\/identity-candidates\?live=1#match$/);
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe("Bearer owner-token");
    view.rerender(card({ ...live(), opponent: { ...live().opponent, revealedName: "Confirmed" } }));
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
  });

  it("searches on first sight of an exact account without linking a nonexistent dossier", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(result()));
    const view = render(card({ ...live(), streamerHistory: undefined }));
    expect(await screen.findByText("ExampleOpponent")).toBeTruthy();
    expect(screen.getByText(/87% pattern similarity · 1 barcode game · 6 candidate games · Limited evidence/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Review fingerprint" })).toBeNull();
    view.rerender(card({ ...live(), streamerHistory: { ...live().streamerHistory, opponentNotesWritable: false } }));
    expect(screen.queryByRole("link", { name: "Review fingerprint" })).toBeNull();
    expect(screen.getByText("ExampleOpponent")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("scopes a tentative Pulse lookup to the match and requires a fresh result for a rematch", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(pulseResult())).mockResolvedValueOnce(Response.json({}, { status: 404 }));
    const view = render(card(pulseLive()));
    expect(await screen.findByText("ExampleOpponent")).toBeTruthy();
    expect(screen.getByText(/Tentative SC2Pulse lookup, based on prior replays/)).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/v1\/opponents\/pulse-123\/identity-candidates\?live=1#match$/);
    expect(screen.queryByRole("link", { name: "Review fingerprint" })).toBeNull();
    expect(document.body.textContent).not.toContain(pulseId);
    view.rerender(card({ ...pulseLive(), gameKey: "Owner#2|lIlIll|2000" }));
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    expect(await screen.findByText("Too little prior Zerg replay data.")).toBeTruthy();
    expect(fetchMock.mock.calls[1][0]).toMatch(/live=1#Owner%232%7ClIlIll%7C2000$/);
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  it("links an existing dossier only after both the Pulse id and the owned handle agree", async () => {
    const value = { ...pulseLive(), streamerHistory: {
      ...live().streamerHistory, oppMmr: 6560, headToHead: { wins: 1, losses: 0 },
      opponentNotes: { text: "Unconfirmed note", readAloud: true },
    } };
    fetchMock.mockResolvedValueOnce(Response.json(pulseResult()));
    const view = render(card(value));
    expect(await screen.findByText("ExampleOpponent")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review fingerprint" }).getAttribute("href"))
      .toBe("/app/opponents/1-S2-1-42#dossier-identity");
    expect(screen.queryByRole("link", { name: "Open dossier" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add note" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/Unconfirmed note|6,560|Your record/);
    view.rerender(card({ ...value, streamerHistory: live("1-S2-1-78").streamerHistory }));
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    expect(screen.queryByRole("link", { name: "Review fingerprint" })).toBeNull();
  });

  it.each([
    { livePulseCharacterId: undefined }, { livePulseCharacterId: "999" }, { pulseId: "name-only" },
  ])("suppresses a mismatched Pulse result %#", async patch => {
    const response = pulseResult();
    fetchMock.mockResolvedValueOnce(Response.json({ ...response, target: { ...response.target, ...patch } }));
    render(card(pulseLive()));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText("Comparing prior replays…")).toBeNull());
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
  });

  it("never fetches for name-only history, tied Pulse matches, partial tags or unusable regions, even with a writable dossier", async () => {
    const value = pulseLive();
    const view = render(card({ ...value, opponent: { ...value.opponent, profile: undefined }, streamerHistory: live().streamerHistory }));
    for (const patch of [
      { confidence: 0.5 }, { confidence: 0.99 }, { confidence: undefined },
      { pulse_character_id: 0 }, { pulse_character_id: 12.5 }, { pulse_character_id: Number.MAX_SAFE_INTEGER + 1 },
      { battle_tag: "lilill#4321" }, { battle_tag: "lIlI#4321" }, { battle_tag: undefined },
      { region: "PTR" }, { region: undefined }, { top_race: "Protoss" },
    ]) {
      const opponent = { ...value.opponent, profile: { ...value.opponent.profile, ...patch } };
      view.rerender(card({ ...value, opponent }));
      view.rerender(card({ ...value, opponent, streamerHistory: live().streamerHistory }));
    }
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never fetches a fingerprint for a stale account, unverified history, reveal, unknown race, replay or signed-out owner", async () => {
    const value = live();
    const opp = (patch: Partial<LiveGameEnvelope["opponent"]>) => ({ ...value, opponent: { ...value.opponent, ...patch } });
    const history = (patch: Partial<LiveGameEnvelope["streamerHistory"]>) =>
      ({ ...value, streamerHistory: { ...value.streamerHistory, ...patch } });
    const excluded: Array<LiveGameEnvelope & { isObserver?: boolean }> = [
      opp({ name: "Readable" }), opp({ race: "Random" }), opp({ race: "Pending" }),
      opp({ race: undefined }), opp({ toonHandle: "1-S2-1-555" }), opp({ revealedName: "Known" }),
      history({ oppRevealedName: "Known" }), history({ oppPulseId: "malformed" }),
      opp({ toonHandle: "../test" }), opp({ toonHandle: undefined }), history({ opponentIdentityMatched: false }),
      history({ opponentIdentityMatched: undefined }), history({ oppName: "IIII" }),
      history({ oppRace: "T" }), { ...value, isReplay: true }, { ...value, phase: "menu" },
      { ...value, gameKey: " " }, { ...value, gameKey: undefined },
      { ...value, synthetic: true }, { ...value, isObserver: true },
      { ...value, players: undefined }, { ...value, players: [...value.players, value.players[0]] },
      { ...value, players: [value.players[0], { ...value.players[1], type: "computer" }] },
    ];
    const view = render(card(excluded[0]));
    for (const entry of excluded) view.rerender(card(entry));
    auth.isSignedIn = false;
    view.rerender(card(value));
    auth.isSignedIn = true;
    auth.isLoaded = false;
    view.rerender(card(value));
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/Comparing prior replays/)).toBeNull();
  });

  it("keeps candidate names and lookup activity out of the Dock", async () => {
    render(<DockScout live={live()} lastUpdatedAt={Date.now()} />);
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/fingerprint/i)).toBeNull();
    expect(document.body.textContent).not.toContain(pulseId);
  });

  it.each([
    ["ambiguous", "ready", /Several players/],
    ["insufficient", "ready", /don’t show a clear match/],
    ["lead", "insufficient_data", /Too little prior Zerg/],
    ["lead", "no_candidates", /don’t show a clear match/],
  ] as const)("withholds a name for %s / %s", async (assessment, status, copy) => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...result(), status, assessment: { status: assessment } }));
    render(card(live(), true));
    expect(await screen.findByText(copy)).toBeTruthy();
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
  });

  it.each([
    { target: { pulseId: "1-S2-1-43", race: "Zerg" } },
    { target: { pulseId, race: "Protoss", raceCode: "P" } },
    { target: { pulseId, race: "Zerg", raceCode: "T" } },
    { status: "not_eligible" },
    { mode: "aliases" },
    { eligibility: { eligible: true, isBarcode: false } },
    { eligibility: { eligible: false, isBarcode: true } },
    { candidates: [{ rank: 1, name: "ExampleOpponent", race: "Protoss" }] },
  ])("suppresses incompatible server results %#", async patch => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...result(), ...patch }));
    render(card(live(), true));
    await waitFor(() => expect(screen.queryByText("Comparing prior replays…")).toBeNull());
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
  });

  it("never leaves an earlier account's lead on screen while a second lookup is pending", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(result())).mockImplementation(() => new Promise(() => {}));
    const view = render(card(live()));
    expect(await screen.findByText("ExampleOpponent")).toBeTruthy();
    view.rerender(card(live("1-S2-1-43")));
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    expect(screen.getByText("Comparing prior replays…")).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    auth.userId = "second-owner";
    view.rerender(card(live()));
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  });

  it("allows manual retry without replacing the scouting brief", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(Response.json(result()));
    render(card(live(), true));
    expect(await screen.findByText(/Possible identities stay hidden/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("ExampleOpponent")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("mentions a corroborated regional pair without naming a non-lead in a large brief (%s)", async large => {
    fetchMock.mockResolvedValueOnce(Response.json(regionalResult()));
    render(card({ ...live(), phase: "match_in_progress" }, large));
    const hint = await screen.findByText("The top two regional profiles may belong to one player.");
    expect(hint.closest("[hidden]")).toBeNull();
    expect(document.body.textContent).not.toMatch(/ExampleOpponent|Several players|Possible match|Provisional match/);
  });

  it.each([undefined, { unitType: "Hatchery", slots: [1, 2] }])("keeps name-only ambiguity at the profile level %#", async regionalPair => {
    const data = regionalResult();
    fetchMock.mockResolvedValueOnce(Response.json({ ...data, assessment: { ...data.assessment, regionalPair } }));
    render(card(live(), true));
    expect(await screen.findByText("Several profiles have similar replay patterns.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ExampleOpponent|one player|Several players/);
  });

  it("does not infer a regional pair from a partial site-wide comparison", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...regionalResult(), scope: { community: { status: "unavailable" } } }));
    render(card(live(), true));
    expect(await screen.findByText(/Possible identities stay hidden/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ExampleOpponent|one player|Several players/);
  });

  it("keeps a weak match anonymous and reviewable in compact mode after a site-wide search", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(unlikelyResult()));
    render(card({ ...live(), phase: "match_in_progress" }));
    const message = await screen.findByText(/No close match. This player likely has no other recognizable account/);
    expect(message.closest("[hidden]")).toBeNull();
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    expect(screen.getByRole("link", { name: "Review fingerprint" }).getAttribute("href"))
      .toBe(`/app/opponents/${pulseId}#dossier-identity`);
  });

  it.each([
    { assessment: { status: "lead", matchQuality: "inconclusive" } },
    { assessment: { status: "lead", matchQuality: "unlikely" } },
    { scope: { community: { ...result().scope.community, compared: 0 } } },
    { scope: { community: { ...result().scope.community, openingSeconds: 30 } } },
  ])("suppresses an unsupported lead even if the server marks it first %#", async patch => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...result(), ...patch }));
    render(card(live()));
    expect(await screen.findByText(/don’t show a clear match/)).toBeTruthy();
    expect(screen.queryByText(/ExampleOpponent|No close match/)).toBeNull();
  });

  it.each([
    { targetGames: 1 }, { targetGames: undefined }, { compared: 0 }, { openingSeconds: 30 },
  ])("does not infer an absent account from sparse evidence %#", async patch => {
    const data = unlikelyResult();
    fetchMock.mockResolvedValueOnce(Response.json({ ...data,
      scope: { community: { ...data.scope.community, ...patch } } }));
    render(card(live()));
    expect(await screen.findByText(/don’t show a clear match/)).toBeTruthy();
    expect(screen.queryByText(/ExampleOpponent|No close match/)).toBeNull();
  });

  it("requires assignment timing review even with an unlikely assessment", async () => {
    const data = unlikelyResult();
    fetchMock.mockResolvedValueOnce(Response.json({ ...data,
      candidates: [{ ...data.candidates[0], assignmentTimingPriority: true }] }));
    render(card(live()));
    expect(await screen.findByText("Opening assignment timing needs review.")).toBeTruthy();
    expect(screen.queryByText(/ExampleOpponent|No close match/)).toBeNull();
  });

  it("requires a complete database search before showing a personal lead", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...result(), scope: { source: "your_replay_history" } }));
    render(card(live()));
    expect(await screen.findByText(/Possible identities stay hidden/)).toBeTruthy();
    expect(screen.queryByText(/ExampleOpponent|No close match/)).toBeNull();
  });

  it("waits through a queued live comparison, reports preparation and reveals the result only after completion", async () => {
    const pending = (stage: string, profiles: number) => Response.json({ ...result(), scope: { community: {
      status: "unavailable", reason: "index_building", preparation: { stage, profiles }, retryAfterMs: 7_000,
    } } });
    fetchMock.mockResolvedValueOnce(pending("queued", 0))
      .mockResolvedValueOnce(pending("building", 1820))
      .mockResolvedValueOnce(Response.json(result()));
    vi.useFakeTimers();
    const game = () => card({ ...live(), phase: "match_in_progress" });
    const view = render(game());
    await act(async () => {});
    expect(screen.getByText("Site-wide replay search queued")).toBeTruthy();
    expect(screen.queryByText(/ExampleOpponent|retry automatically|prepared so far/i)).toBeNull();
    for (let second = 1; second <= 7; second++) {
      view.rerender(game());
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(fetchMock).toHaveBeenCalledTimes(second === 7 ? 2 : 1);
    }
    expect(screen.getByText("1,820 Zerg profiles prepared so far.")).toBeTruthy();
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText("ExampleOpponent")).toBeTruthy();
    expect(screen.queryByText(/prepared so far/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("respects the live index delay and a subsequent HTTP retry limit without leaking a partial result", async () => {
    const cold = { ...unlikelyResult(), scope: { community: {
      status: "unavailable", reason: "index_building", retryAfterMs: 8_000,
    } } };
    fetchMock.mockResolvedValueOnce(Response.json(cold))
      .mockResolvedValueOnce(new Response("Too many searches", { status: 429, headers: { "Retry-After": "20" } }))
      .mockResolvedValueOnce(Response.json(result()));
    vi.useFakeTimers();
    await act(async () => { render(card(live())); });
    expect(screen.getByText(/Preparing the site-wide replay search/)).toBeTruthy();
    expect(screen.queryByText(/ExampleOpponent|No close match/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(7_999); });
    expect(fetchMock).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByText(/Too many searches/)).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(19_999); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(retry.hasAttribute("disabled")).toBe(false);
    await act(async () => { fireEvent.click(retry); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByText("ExampleOpponent")).toBeTruthy();
  });

  it("bounds automatic retries for a lost connection during a live game", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    vi.useFakeTimers();
    await act(async () => { render(card(live())); });
    expect(screen.getByText(/connection to SC2 Tools was interrupted/)).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    for (const delay of [5_000, 15_000, 30_000, 90_000]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    }
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("withholds a partial database lead even in compact mode and retries without a second clock tick", async () => {
    const cold = { ...result(), scope: { community: { status: "unavailable" } } };
    fetchMock.mockResolvedValueOnce(Response.json(cold)).mockResolvedValueOnce(Response.json(result()));
    vi.useFakeTimers();
    await act(async () => { render(card({ ...live(), phase: "match_in_progress" })); });
    expect(screen.getByRole("button", { name: "Retry database search" })).toBeTruthy();
    expect(screen.getByText(/Possible identities stay hidden/)).toBeTruthy();
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("ExampleOpponent")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("supports a manual retry of a first encounter and deactivates its timer when the match ends", async () => {
    const cold = { ...pulseResult(), scope: { community: { status: "unavailable" } } };
    fetchMock.mockImplementation(() => Promise.resolve(Response.json(cold)));
    vi.useFakeTimers();
    const view = render(card(pulseLive()));
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry database search" })); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("ExampleOpponent")).toBeNull();
    view.rerender(card({ ...pulseLive(), phase: "menu" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
