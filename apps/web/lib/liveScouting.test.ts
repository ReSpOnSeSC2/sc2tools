import { describe, expect, it } from "vitest";
import { privateScouting, projectDockScouting } from "./liveScouting";
import type { LiveGameEnvelope } from "@/components/overlay/types";
const live = (): LiveGameEnvelope => ({ type: "liveGameState", phase: "match_loading", capturedAt: 1, gameKey: "one", opponent: { name: "Opponent", race: "Zerg", profile: { mmr: 4200, league: "Master" } }, streamerHistory: { oppName: "Opponent", oppPulseId: "1-S2-1-42", opponentIdentityMatched: true, opponentNotesWritable: true, opponentNotes: { text: "private note", readAloud: false }, headToHead: { wins: 2, losses: 1 }, openingHistory: [{ name: "Hatch first", samples: 5, of: 7 }], recentGames: [{ gameId: "replay-42", result: "Win", lengthText: "8:01", map: "Map", myBuild: "Phoenix", oppBuild: "Hatch first" }] } });
describe("live scouting projection", () => {
  it("keeps every private field and replay identity out of the Dock model", () => {
    const value = live(), safe = projectDockScouting(value)!;
    expect(safe.openings).toEqual([{ name: "Hatch first", samples: 5, of: 7 }]);
    expect(safe.h2h).toEqual({ wins: 2, losses: 1 });
    for (const secret of ["private note", "1-S2-1-42", "replay-42", "opponentNotes", "recentGames", "pulseId"]) expect(JSON.stringify(safe)).not.toContain(secret);
    expect(privateScouting(value).pulseId).toBe("1-S2-1-42");
  });
  it("hides histories with a different direct identity or a legacy name-only match", () => {
    const value = live(); value.opponent!.name = "Different";
    expect(projectDockScouting(value)?.enriched).toBe(false); expect(privateScouting(value).note).toBe("");
    value.opponent!.name = "Opponent"; value.streamerHistory!.opponentIdentityMatched = false;
    expect(projectDockScouting(value)?.h2h).toBeNull(); expect(privateScouting(value).recent).toEqual([]);
  });
  it("does not show replay, ended or idle envelopes; retains first-meeting identity", () => {
    for (const phase of ["idle", "menu", "match_ended"] as const) expect(projectDockScouting({ ...live(), phase })).toBeNull();
    expect(projectDockScouting({ ...live(), isReplay: true })).toBeNull();
    const value = live(); value.streamerHistory!.headToHead = { wins: 0, losses: 0 };
    expect(projectDockScouting(value)).toMatchObject({ name: "Opponent", league: "Master", mmr: 4200, h2h: { wins: 0, losses: 0 } });
  });
  it("bounds malformed samples and uses saved MMR only as a fallback", () => {
    const value = live(); value.opponent!.profile!.mmr = 0; value.streamerHistory!.oppMmr = 4100;
    value.streamerHistory!.openingHistory = [{ name: "Invalid", samples: 6, of: 2 }];
    expect(projectDockScouting(value)).toMatchObject({ mmr: 4100, openings: [] });
  });
  it("rejects an old barcode history when the directly observed toon changes", () => {
    const value = live(); value.opponent!.toonHandle = "1-S2-1-99";
    expect(privateScouting(value).note).toBe(""); expect(privateScouting(value).pulseId).toBeNull();
    expect(projectDockScouting(value)?.enriched).toBe(false);
  });
  it.each(["IIIIIIII", "[Clan] IIlIll", "ＩｌＩｌ#1234", " [XYZ] ||||#123 "])(
    "ignores the rating and league from a name-based Pulse match for %s", name => {
      const value = live();
      value.opponent = { name, profile: { mmr: 6560, confidence: 1, league: "Grandmaster" } };
      value.streamerHistory = {
        oppName: name, oppMmr: 6560, oppPulseId: "1-S2-1-42", opponentIdentityMatched: true,
        headToHead: { wins: 0, losses: 0 },
      };
      expect(projectDockScouting(value)).toMatchObject({ mmr: null, league: "", h2h: null });
      value.opponent.mmr = 5200;
      expect(projectDockScouting(value)).toMatchObject({ mmr: 5200, league: "", h2h: null });
    },
  );
  it("only falls back to an exact directly observed account for barcode history", () => {
    const value = live();
    value.opponent = { name: "IIlIll", toonHandle: "1-S2-1-42", profile: { mmr: 6560 } };
    value.streamerHistory = { oppName: "IIlIll", oppMmr: 5150, oppPulseId: "1-S2-1-42", opponentIdentityMatched: true };
    expect(projectDockScouting(value)?.mmr).toBe(5150);
    for (const conflict of [
      { oppPulseId: "1-S2-1-43" }, { opponentPulseId: "1-S2-1-43" }, { opponentIdentityMatched: false },
      { oppName: "llIllI" }, { oppPulseId: undefined },
    ]) {
      expect(projectDockScouting({ ...value, streamerHistory: { ...value.streamerHistory, ...conflict } })?.mmr).toBeNull();
    }
  });
  it("requires the actual barcode account before unlocking its private note or dossier", () => {
    const value = live();
    value.opponent!.name = value.streamerHistory!.oppName = "IllII";
    value.streamerHistory!.oppRevealedName = "Prior account";
    value.streamerHistory!.opponentNotes!.readAloud = true;
    value.streamerHistory!.privateNotes = {
      note: { text: "private exact note", tags: [], visibility: "private", readAloud: true },
      linked: [{ text: "Linked strategy", account: "Other", tags: [], visibility: "private" }],
    };
    expect(privateScouting(value)).toMatchObject({ pulseId: null, writable: false, note: "", readAloud: false, recent: [], linkedNotes: [] });
    expect(projectDockScouting(value)?.aka).toBe("");
    value.opponent!.toonHandle = "1-S2-1-42";
    expect(privateScouting(value)).toMatchObject({ pulseId: "1-S2-1-42", writable: true, note: "private exact note", readAloud: true, linkedNotes: [{ text: "Linked strategy" }] });
    expect(projectDockScouting(value)?.aka).toBe("Prior account");
  });
  it("prioritizes a valid match rating over ordinary profiles and rejects mismatched history", () => {
    const value = live();
    value.opponent!.mmr = 5200;
    expect(projectDockScouting(value)?.mmr).toBe(5200);
    for (const invalid of [0, -1, 99.5, 10000, NaN, Infinity]) {
      value.opponent!.mmr = invalid;
      expect(projectDockScouting(value)?.mmr).toBe(4200);
    }
    value.opponent!.profile = undefined;
    value.streamerHistory!.oppMmr = 6560;
    value.streamerHistory!.opponentIdentityMatched = false;
    expect(projectDockScouting(value)?.mmr).toBeNull();
  });
  it("shows the account's own private note and linked notes to the owner, never in the Dock model", () => {
    const value = live();
    value.streamerHistory!.opponentNotes = undefined;
    value.streamerHistory!.privateNotes = {
      note: { text: "Private exact note", tags: ["Toxic"], visibility: "private" },
      linked: [{ text: "Main opens proxy", tags: ["Proxy", 7 as unknown as string], visibility: "stream", account: "MainName" }],
    };
    const owner = privateScouting(value);
    expect(owner).toMatchObject({ note: "Private exact note", noteVisibility: "private", readAloud: false });
    expect(owner.linkedNotes).toEqual([{ text: "Main opens proxy", account: "MainName", tags: ["Proxy"] }]);
    expect(JSON.stringify(projectDockScouting(value))).not.toMatch(/Private exact note|Main opens proxy|privateNotes/);
    // An older API sent only the stream note: it was always on stream.
    const legacy = live();
    expect(privateScouting(legacy).noteVisibility).toBe("stream");
  });
});
