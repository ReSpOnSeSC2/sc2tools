import { describe, expect, it } from "vitest";
import { render, within } from "@testing-library/react";
import { ScoutingWidget } from "../ScoutingWidget";
import type {
  LiveGameEnvelope,
  LiveGamePayload,
  OpponentPhases,
  PlayerCardProfile,
} from "../../types";

/**
 * Pre-game scouting card coverage. The post-game card (LAST GAMES list,
 * best-answer, cheese chip) is exercised by the existing widget tests
 * against ``LiveGamePayload``; this file covers the new
 * ``ScoutingPreGameCard`` branch driven by the agent's
 * ``LiveGameEnvelope``.
 */

function envelope(extra: Partial<LiveGameEnvelope> = {}): LiveGameEnvelope {
  return {
    type: "liveGameState",
    phase: "match_started",
    capturedAt: 0,
    ...extra,
  };
}

function playerCard(sampleSize = 5): PlayerCardProfile {
  return {
    version: 1,
    sampleSize,
    totalGames: sampleSize ? 12 : 0,
    sampleLimit: 5,
    sampled: sampleSize > 0,
    axes: [
      { key: "earlyFinish", label: "Early finish", value: 20 },
      { key: "expansion", label: "Expansion", value: 100 },
      { key: "economy", label: "Economy", value: 60 },
      { key: "tech", label: "Tech", value: 40 },
      { key: "air", label: "Air", value: null },
    ].map((axis) => ({
      ...axis,
      value: sampleSize ? axis.value : null,
      matches: sampleSize && axis.value !== null ? Math.round(axis.value * sampleSize / 100) : 0,
      samples: sampleSize && axis.value !== null ? sampleSize : 0,
      detail: `Observed ${axis.label.toLowerCase()} tendency`,
    })),
  };
}

type OpponentNotes = {
  text: string;
  readAloud: boolean;
};

type StreamerHistoryWithNotes = NonNullable<
  LiveGameEnvelope["streamerHistory"]
> & {
  opponentNotes: OpponentNotes;
};

function historyWithNotes(
  history: NonNullable<LiveGameEnvelope["streamerHistory"]>,
  opponentNotes: OpponentNotes,
): StreamerHistoryWithNotes {
  return { ...history, opponentNotes };
}

describe("ScoutingWidget — live envelope path", () => {
  it.each([false, true])("stays transparent during loading, including synthetic=%s", (synthetic) => {
    const { container } = render(<ScoutingWidget live={null} liveGame={envelope({
      phase: "match_loading", synthetic,
      opponent: { name: "Opponent", race: "Terran" },
      streamerHistory: { oppName: "Opponent", headToHead: { wins: 2, losses: 1 } },
    })} />);
    expect(container.textContent).toBe("");
  });

  it("stays transparent after match end before replay results arrive", () => {
    const { container } = render(<ScoutingWidget live={null} liveGame={envelope({
      phase: "match_ended", opponent: { name: "Opponent" },
      streamerHistory: { oppName: "Opponent" },
    })} />);
    expect(container.textContent).toBe("");
  });

  it("renders nothing when there's no payload at all", () => {
    const { container } = render(
      <ScoutingWidget live={null} liveGame={null} />,
    );
    expect(container.textContent || "").toBe("");
  });

  it("renders nothing when the bridge is idle/menu", () => {
    const { container } = render(
      <ScoutingWidget
        live={null}
        liveGame={envelope({ phase: "menu" })}
      />,
    );
    expect(container.textContent || "").toBe("");
  });

  it("renders 'Looking up opponent…' before Pulse responds", () => {
    const env = envelope({
      phase: "match_started",
      opponent: { name: "Reynor", race: "Zerg" },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).toContain("Reynor");
    expect(container.textContent).toContain("Looking up opponent…");
  });

  it("renders MMR + league once Pulse responds", () => {
    const env = envelope({
      phase: "match_started",
      opponent: {
        name: "Reynor",
        race: "Zerg",
        profile: {
          mmr: 6850,
          league: "Grandmaster",
          confidence: 1,
        },
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).toContain("6850 MMR");
    expect(container.textContent).toContain("Grandmaster");
  });

  it("keeps the observed barcode rating when the replay radar arrives", () => {
    const opponent = {
      name: "IIlIllII", race: "Protoss", mmr: 5200, toonHandle: "1-S2-1-90",
      profile: { mmr: 6560, confidence: 1, league: "Grandmaster" },
    };
    const { container, rerender } = render(
      <ScoutingWidget live={null} liveGame={envelope({ opponent })} />,
    );
    expect(container.textContent).toContain("5200 MMR");
    expect(container.textContent).not.toMatch(/6560|Grandmaster/);

    const streamerHistory = {
      oppName: opponent.name, oppMmr: 6560, playerCard: playerCard(0),
      opponentIdentityMatched: true, oppPulseId: "1-S2-1-90",
    };
    rerender(<ScoutingWidget live={null} liveGame={envelope({ opponent, streamerHistory })} />);
    expect(container.querySelector('[data-testid="scouting-radar-panel"]')?.textContent).toContain("5200 MMR");
    expect(container.textContent).not.toContain("6560");
  });

  it("hides a guessed barcode rating on both the thin and enriched card", () => {
    const opponent = { name: "llllllllllll", race: "Protoss", profile: { mmr: 6560, confidence: 0.4 } };
    const { container, rerender } = render(
      <ScoutingWidget live={null} liveGame={envelope({ opponent })} />,
    );
    expect(container.textContent).toContain("Profile lookup unavailable");
    expect(container.textContent).not.toContain("6560");
    const streamerHistory = {
      oppName: opponent.name, oppMmr: 6560, playerCard: playerCard(),
      headToHead: { wins: 0, losses: 0 },
      oppRevealedName: "Wrong account", opponentNotes: { text: "Private note", readAloud: true },
    };
    rerender(<ScoutingWidget live={null} liveGame={envelope({ opponent, streamerHistory })} />);
    expect(container.textContent).not.toMatch(/6560|first meeting|0W-0L|Wrong account|Private note/i);
    expect(container.textContent).toContain("Protoss");
    expect(container.textContent).toContain("Record unavailable");
    rerender(<ScoutingWidget live={null} liveGame={envelope({
      opponent: { ...opponent, mmr: 5200 },
      streamerHistory: { oppName: opponent.name, opponentIdentityMatched: false },
    })} />);
    expect(container.textContent).toContain("5200 MMR");
    expect(container.textContent).not.toMatch(/6560|first meeting|0W-0L/i);
  });

  it("falls back to 'Profile lookup unavailable' when Pulse returned without an MMR row", () => {
    // The agent surfaces this case as ``profile`` set with no ``mmr``
    // — the widget must be honest rather than misleadingly stuck on
    // 'Looking up'.
    const env = envelope({
      phase: "match_started",
      opponent: {
        name: "Reynor",
        race: "Zerg",
        profile: { confidence: 0.6, alternatives: ["Reynor#1234"] },
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).toContain("Profile lookup unavailable");
  });

  it("stays transparent until the started match identifies its opponent", () => {
    const env = envelope({ phase: "match_started" });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).toBe("");
  });

  it("hides itself when the bridge moves back to idle", () => {
    const live = envelope({
      phase: "match_started",
      opponent: { name: "Cure", race: "Terran" },
    });
    const { container, rerender } = render(
      <ScoutingWidget live={null} liveGame={live} />,
    );
    expect(container.textContent).toContain("Cure");
    rerender(
      <ScoutingWidget
        live={null}
        liveGame={envelope({ phase: "idle" })}
      />,
    );
    expect(container.textContent || "").toBe("");
  });

  it("uses a resultless live payload for the full card during a confirmed match", () => {
    const post: LiveGamePayload = {
      oppName: "Serral",
      oppRace: "Zerg",
      headToHead: { wins: 1, losses: 0 },
      recentGames: [
        {
          result: "Win",
          lengthText: "12:34",
          map: "Goldenaura LE",
          myBuild: "PvZ - 3 Stargate Phoenix",
          oppBuild: "Zerg - 2-Base Lurker",
        },
      ],
    };
    const env = envelope({
      phase: "match_started",
      opponent: {
        name: "Serral",
        race: "Zerg",
        profile: { mmr: 7000 },
      },
    });
    const { container } = render(<ScoutingWidget live={post} liveGame={env} />);
    expect(container.textContent).toContain("Serral");
    // Post-game LAST GAMES list is unique to the full card.
    expect(container.textContent).toContain("LAST GAMES");
    expect(container.textContent).toContain("12:34");
    // Live-card text must NOT appear when the post-game wins.
    expect(container.textContent).not.toContain("Looking up opponent…");
    expect(container.textContent).not.toContain("Profile lookup unavailable");
  });

  it("shows alternatives when the bridge's confidence < 1 AND there are real alternatives", () => {
    const env = envelope({
      phase: "match_started",
      opponent: {
        name: "Maru",
        race: "Terran",
        profile: {
          mmr: 6500,
          confidence: 0.6,
          alternatives: ["Maru#1234", "Maru#5678"],
        },
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).toContain("best guess");
    expect(container.textContent).toContain("Maru#1234");
  });

  it("hides the 'best guess' line when alternatives are agent-stub placeholders ('? (?)' etc)", () => {
    // Reproduces a real ladder match where SC2Pulse returned no
    // matches for an unranked opponent; the agent's bridge surfaced a
    // low-confidence stub with `alternatives: ["? (?)", "? (?)"]`.
    // Rendering those literal placeholder strings on the OBS scene
    // looks broken to viewers — filter them out so the card simply
    // omits the disambiguation line.
    const env = envelope({
      phase: "match_started",
      opponent: {
        name: "Negod",
        race: "Terran",
        profile: {
          confidence: 0.1,
          alternatives: ["? (?)", "? (?)"],
        },
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).not.toContain("best guess");
    expect(container.textContent).not.toContain("? (?)");
    // The widget is still rendered with the rest of the card —
    // headline + 'Profile lookup unavailable'.
    expect(container.textContent).toContain("Negod");
    expect(container.textContent).toContain("Profile lookup unavailable");
  });

  it("filters bare '?' entries from the alternatives list while keeping real ones", () => {
    const env = envelope({
      phase: "match_started",
      opponent: {
        name: "Maru",
        race: "Terran",
        profile: {
          confidence: 0.6,
          alternatives: ["?", "Maru#1234", " ", "? (?)"],
        },
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).toContain("best guess");
    expect(container.textContent).toContain("Maru#1234");
    expect(container.textContent).not.toContain("? (?)");
    // The bare '?' from the alternatives list must not leak through
    // — with two placeholders adjacent, an unfiltered join would
    // render '?, Maru#1234'.
    const text = container.textContent || "";
    const altMatches = text.match(/also: (.*?)$/m)?.[1] || "";
    expect(altMatches).not.toMatch(/(^|, )\?(,|$)/);
  });

  it("hides 'best guess' entirely when confidence is < 1 but there are no alternatives at all", () => {
    // Confidence-only signal with no real alternatives is just noise.
    const env = envelope({
      phase: "match_started",
      opponent: {
        name: "Negod",
        race: "Terran",
        profile: {
          confidence: 0.1,
          alternatives: [],
        },
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).not.toContain("best guess");
  });

  it("renders the rich pre-game card (LAST GAMES, RIVAL, H2H, best-answer) when streamerHistory is set", () => {
    // Cloud-side enrichment populated streamerHistory with the full
    // post-game-shaped payload. The widget should render the same
    // rich JSX as the post-game branch — that's the whole point of
    // the enrichment layer.
    const env = envelope({
      phase: "match_started",
      opponent: { name: "Future", race: "Terran" },
      streamerHistory: {
        oppName: "Future",
        oppRace: "Terran",
        myRace: "Protoss",
        matchup: "PvT",
        headToHead: { wins: 3, losses: 5 },
        rival: {
          name: "Future",
          headToHead: { wins: 3, losses: 5 },
        },
        recentGames: [
          {
            result: "Win",
            lengthText: "20:39",
            map: "Ghost River LE",
            myBuild: "PvT - Phoenix into Robo",
            oppBuild: "Banshee Rush",
          },
          {
            result: "Loss",
            lengthText: "8:14",
            map: "Lightshade LE",
            myBuild: "PvT - Macro Transition (Unclassified)",
            oppBuild: "1-1-1 Standard",
          },
        ],
        bestAnswer: {
          build: "PvT - Phoenix into Robo",
          winRate: 0.66,
          total: 9,
        },
        cheeseProbability: 0.55,
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    // Header carries the H2H summary the user asked for ("3W-5L 38%").
    expect(container.textContent).toContain("Future");
    expect(container.textContent).toContain("3W-5L");
    expect(container.textContent).toContain("38%");
    // RIVAL/FAMILIAR tag with prior result.
    expect(container.textContent).toMatch(/RIVAL|FAMILIAR/);
    // LAST GAMES list with build labels.
    expect(container.textContent).toContain("LAST GAMES");
    expect(container.textContent).toContain("20:39");
    expect(container.textContent).toContain("Ghost River LE");
    expect(container.textContent).toContain("PvT - Phoenix into Robo");
    expect(container.textContent).toContain("Banshee Rush");
    // Best-answer + cheese rows.
    expect(container.textContent).toContain("YOUR BEST ANSWER");
    expect(container.textContent).toContain("66%");
    expect(container.textContent).toContain("CHEESE");
  });

  it("shows the replay radar, sample size, and missing evidence alongside the rich pre-game card", () => {
    const { container } = render(
      <ScoutingWidget
        live={null}
        liveGame={envelope({
          opponent: { name: "Future", race: "Terran" },
          streamerHistory: {
            oppName: "Future",
            oppMmr: 5123,
            playerCard: playerCard(),
            favOpening: { name: "Banshee Rush", share: 0.6, samples: 5 },
            opponentNotes: { text: "Scout the natural early", readAloud: false },
            recentGames: [{ result: "Win", lengthText: "12:34" }],
          },
        })}
      />,
    );
    const panel = container.querySelector('[data-testid="scouting-radar-panel"]');
    expect(panel).not.toBeNull();
    expect(within(panel as HTMLElement).getByRole("img", { name: "Future replay tendencies" })).toBeTruthy();
    expect(panel?.textContent).toContain("OBSERVED TENDENCIES");
    expect(panel?.textContent).toContain("Latest 5 replays");
    expect(panel?.textContent).toContain("missing data shown as —");
    expect(panel?.textContent).toContain("Banshee Rush");
    expect(panel?.textContent).toContain("5123 MMR");
    expect(container.textContent).toContain("Scout the natural early");
    expect(container.textContent).toContain("LAST GAMES");
    expect(container.textContent).toContain("12:34");
  });

  it("shows the first-meeting radar with unknown evidence instead of skill ratings", () => {
    const { container } = render(
      <ScoutingWidget
        live={null}
        liveGame={envelope({
          opponent: { name: "New opponent", race: "Zerg" },
          streamerHistory: { oppName: "New opponent", playerCard: playerCard(0) },
        })}
      />,
    );
    const panel = container.querySelector('[data-testid="scouting-radar-panel"]');
    expect(panel?.textContent).toContain("No replay history yet");
    expect(panel?.textContent).toContain("Tendencies appear as replay evidence becomes available.");
    expect(panel?.textContent).not.toContain("0%");
    expect(panel?.textContent).not.toMatch(/micro|strategy|tactics/i);
    expect(panel?.querySelector('[data-testid="radar-area"]')).toBeNull();
    expect(panel?.querySelector('[data-testid="radar-point"]')).toBeNull();
  });

  it("clears the graph when the next opponent is still loading history", () => {
    const { container, rerender } = render(
      <ScoutingWidget
        live={null}
        liveGame={envelope({
          gameKey: "old-game",
          opponent: { name: "Future", race: "Terran" },
          streamerHistory: { oppName: "Future", playerCard: playerCard() },
        })}
      />,
    );
    expect(container.querySelector('[data-testid="scouting-radar-panel"]')).not.toBeNull();
    rerender(
      <ScoutingWidget
        live={null}
        liveGame={envelope({
          gameKey: "next-game",
          opponent: { name: "Reynor", race: "Zerg" },
        })}
      />,
    );
    expect(container.querySelector('[data-testid="scouting-radar-panel"]')).toBeNull();
    expect(container.textContent).toContain("Reynor");
    expect(container.textContent).not.toContain("Future");
  });

  it("hides the replay radar on real post-game results but keeps it in settings previews", () => {
    const live: LiveGamePayload = {
      oppName: "Future",
      result: "win",
      playerCard: playerCard(),
    };
    const { container, rerender } = render(<ScoutingWidget live={live} />);
    expect(container.textContent).toBe("");
    rerender(<ScoutingWidget live={{ ...live, isTest: true }} />);
    expect(container.querySelector('[data-testid="scouting-radar-panel"]')).not.toBeNull();
  });

  it("keeps the opponent notes panel visible when read-aloud is disabled", () => {
    const env = envelope({
      phase: "match_started",
      opponent: { name: "NightMare", race: "Protoss" },
      streamerHistory: historyWithNotes(
        {
          oppName: "NightMare",
          oppRace: "Protoss",
          headToHead: { wins: 2, losses: 3 },
        },
        {
          text: "Checks the natural at 2:10, then hides a proxy tech structure.",
          readAloud: false,
        },
      ),
    });

    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );

    expect(container.textContent).toMatch(/opponent notes/i);
    expect(container.textContent).toContain(
      "Checks the natural at 2:10, then hides a proxy tech structure.",
    );
  });

  it("caps the LAST GAMES list at three rows when notes consume card space", () => {
    const env = envelope({
      phase: "match_started",
      opponent: { name: "DensityTest", race: "Terran" },
      streamerHistory: historyWithNotes(
        {
          oppName: "DensityTest",
          oppRace: "Terran",
          headToHead: { wins: 1, losses: 4 },
          recentGames: [
            { result: "Win", lengthText: "10:01", map: "Map One LE" },
            { result: "Loss", lengthText: "10:02", map: "Map Two LE" },
            { result: "Win", lengthText: "10:03", map: "Map Three LE" },
            { result: "Loss", lengthText: "10:04", map: "Map Four LE" },
            { result: "Win", lengthText: "10:05", map: "Map Five LE" },
          ],
        },
        {
          text: "Expect a compact two-base timing after the first scout.",
          readAloud: true,
        },
      ),
    });

    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );

    expect(container.textContent).toContain("Map One LE");
    expect(container.textContent).toContain("Map Two LE");
    expect(container.textContent).toContain("Map Three LE");
    expect(container.textContent).not.toContain("Map Four LE");
    expect(container.textContent).not.toContain("Map Five LE");
  });

  it("hides entirely on a real post-game payload (live.result set, no isTest)", () => {
    // Streamer ask: scouting is a PRE-GAME widget. Once the just-
    // finished match's post-game payload arrives, the match-result /
    // post-game / mmr-delta widgets handle the wrap-up — scouting
    // gets out of the way.
    const post: LiveGamePayload = {
      oppName: "Future",
      oppRace: "Terran",
      result: "loss",
      durationSec: 720,
      headToHead: { wins: 5, losses: 1 },
      recentGames: [
        {
          result: "Win",
          lengthText: "12:00",
          map: "Tourmaline LE",
          myBuild: "PvT - Disruptor Drop",
        },
      ],
    };
    const env = envelope({
      phase: "match_ended",
      opponent: { name: "Future", race: "Terran" },
    });
    const { container } = render(<ScoutingWidget live={post} liveGame={env} />);
    // Nothing rendered — the result widgets own the post-game scene.
    expect(container.textContent || "").toBe("");
  });

  it("renders test fires (live.isTest) so the streamer can preview the layout", () => {
    // Test fires from Settings → Overlay → Test pass through `live`
    // with isTest=true. Those should still render so the streamer
    // can verify their OBS layout without queueing a real match.
    const test: LiveGamePayload = {
      isTest: true,
      oppName: "Future",
      oppRace: "Terran",
      result: "win",
      headToHead: { wins: 5, losses: 1 },
      recentGames: [
        {
          result: "Win",
          lengthText: "12:00",
          map: "Tourmaline LE",
          myBuild: "PvT - Disruptor Drop",
        },
      ],
    };
    const { container } = render(
      <ScoutingWidget live={test} liveGame={null} />,
    );
    expect(container.textContent).toContain("Future");
    expect(container.textContent).toContain("5W-1L");
    expect(container.textContent).toContain("LAST GAMES");
    expect(container.textContent).toContain("Disruptor Drop");
  });

  it("renders opponentPhases as one footer line, never the old medians strip", () => {
    // The phase forecast is one compact line on stream: where games
    // usually end plus the streamer's own army. The trajectory strip and
    // its median labels stay off the card.
    const opponentPhases: OpponentPhases = {
      typicalFinalPhase: "midLate",
      trajectory: {
        sampleSize: { early: 6, earlyMid: 6, mid: 6, midLate: 5, late: 2 },
        crossings: {
          earlyMidAt: 240,
          midAt: 420,
          midLateAt: 660,
          lateAt: 900,
        },
        finalPhaseDistribution: {
          early: 0,
          earlyMid: 0,
          mid: 1,
          midLate: 3,
          late: 2,
        },
        durationP95Sec: 1080,
      },
      typicalLateComp: {
        units: ["Carrier", "Tempest", "Mothership"],
        sampleCount: 4,
        winRate: 0.73,
      },
    };
    const env = envelope({
      phase: "match_started",
      opponent: { name: "Future", race: "Terran" },
      streamerHistory: {
        oppName: "Future",
        oppRace: "Terran",
        myRace: "Protoss",
        matchup: "PvT",
        headToHead: { wins: 3, losses: 5 },
        opponentPhases,
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(
      container.querySelector('[data-testid="opponent-phase-strip"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="phase-trajectory-strip"]'),
    ).toBeNull();
    expect(container.textContent).not.toContain("Usually reaches");
    expect(container.textContent).not.toContain("Plays into");
    expect(container.textContent).toContain("GAMES USUALLY END");
    expect(
      container.querySelector('[data-testid="opponent-phase-line"]')?.textContent,
    ).toBe("Mid/Late game · Your army: Carrier, Tempest, Mothership");
  });

  it("renders no phase line when opponentPhases is missing", () => {
    // Sanity check: even without the legacy payload the rest of the
    // card renders.
    const env = envelope({
      phase: "match_started",
      opponent: { name: "Future", race: "Terran" },
      streamerHistory: {
        oppName: "Future",
        oppRace: "Terran",
        headToHead: { wins: 1, losses: 1 },
        recentGames: [
          {
            result: "Win",
            lengthText: "8:14",
            map: "Lightshade LE",
          },
        ],
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(
      container.querySelector('[data-testid="opponent-phase-strip"]'),
    ).toBeNull();
    expect(container.textContent).not.toContain("Usually reaches");
    expect(container.textContent).not.toContain("Plays into");
    expect(container.textContent).not.toContain("GAMES USUALLY END");
    expect(container.textContent).toContain("Future");
    expect(container.textContent).toContain("LAST GAMES");
  });

  it("falls back to thin pre-game card when streamerHistory hasn't arrived yet", () => {
    // Brief window between the agent's POST and the cloud's
    // enrichment completing — render the placeholder so the panel
    // reserves its slot.
    const env = envelope({
      phase: "match_started",
      opponent: { name: "Reynor", race: "Zerg" },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).toContain("Reynor");
    expect(container.textContent).toContain("Looking up opponent…");
    // Rich-card markers must NOT appear yet.
    expect(container.textContent).not.toContain("LAST GAMES");
    expect(container.textContent).not.toContain("RIVAL");
  });

  it("labels a revealed barcode with its SC2Pulse pro name on the rich card", () => {
    // Cloud-enriched history carries the reveal; the envelope's opponent
    // name stays the raw bars. The rich scouting card surfaces both.
    const env = envelope({
      phase: "match_started",
      opponent: { name: "llllllllll", race: "Terran", toonHandle: "1-S2-1-90" },
      streamerHistory: {
        oppName: "llllllllll",
        oppPulseId: "1-S2-1-90",
        oppRace: "Terran",
        oppRevealedName: "THERIDDLER",
        headToHead: { wins: 0, losses: 1 },
      },
    });
    const { container } = render(
      <ScoutingWidget live={null} liveGame={env} />,
    );
    expect(container.textContent).toContain("THERIDDLER");
  });
});
