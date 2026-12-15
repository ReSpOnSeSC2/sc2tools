import type { IdentityCandidate } from "../OpponentIdentityCandidates.types";

export function candidate(rank = 1, overrides: Partial<IdentityCandidate> = {}): IdentityCandidate {
  return {
    rank,
    pulseId: rank === 1 ? "candidate/a" : `candidate-${rank}`,
    pulseCharacterId: String(100 + rank),
    name: rank === 1 ? "Clem" : `Player ${rank}`,
    race: "Terran",
    region: "EU",
    mmr: 6123 - rank,
    gamesInProfile: 18 + rank,
    likelihood: rank === 1 ? 0.42 : 0.2 / rank,
    patternMatch: rank === 1 ? 0.91 : 0.78 - rank * 0.02,
    confidence: rank === 1 ? "high" : "medium",
    evidenceQuality: rank === 1 ? 0.84 : 0.62,
    sample: { targetGames: 6, candidateGames: 12, targetEvidenceGames: 5, candidateEvidenceGames: 9 },
    evidence: {
      coverage: 1,
      buildOrders: {
        score: 0.86,
        targetSamples: 5,
        candidateSamples: 8,
        sharedBuilds: ["2-1-1", "Reaper expand"],
        sharedMilestones: [{ name: "Factory", deltaSec: 8 }],
        highlights: ["Shared builds: 2-1-1, Reaper expand"],
      },
      controlGroups: {
        score: 0.96,
        targetSamples: 4,
        candidateSamples: 7,
        matchedSlots: [1, 4],
        highlights: ["Similar control-group double-tap rhythm"],
      },
    },
    caveats: [],
    ...overrides,
  };
}

export function detailedCandidate(rank: number, apm: number) {
  const base = candidate(rank);
  const rate = (key: string, targetValue: number, candidateValue: number, score: number) => ({
    key, label: key, targetValue, candidateValue, score,
    unit: "per_minute", targetSamples: 3, candidateSamples: 6,
  });
  return candidate(rank, {
    source: "history",
    evidence: {
      ...base.evidence,
      controlGroups: {
        ...base.evidence.controlGroups!,
        slotHabits: [{
          slot: 0, targetGames: 3, candidateGames: 5,
          targetRecallShare: 1, candidateRecallShare: 0.75,
          targetAbilities: ["TrainMarine"], candidateAbilities: ["TrainSCV"],
        }, {
          slot: 1, targetGames: 0, candidateGames: 6,
          targetRecallShare: 0, candidateRecallShare: 0.25,
          targetAbilities: [], candidateAbilities: [],
        }],
      },
      actions: {
        score: 0.9, targetSamples: 3, candidateSamples: 6, highlights: [],
        dimensions: [
          rate("apm", 327, apm, 0.99), rate("spm", 58, 56, 0.96),
          rate("screen_rate", 0, 10.8, 0.09), rate("target_rate", 45, 43, 0.94),
          { ...rate("queued_commands", 0.153, 0.172, 0.708), unit: "ratio", label: "Queued command share" },
          { key: "camera_saved_slots", label: "Saved camera bookmark slots", score: null, targetSamples: 0, candidateSamples: 6 },
          { key: "flow", label: "Action sequences", score: null, targetSamples: 0, candidateSamples: 6 },
        ],
        cameraHabits: {
          targetSamples: 0, candidateSamples: 6, returnAttribution: "position_only",
          slots: [{ slot: 7, targetGames: 0, candidateGames: 3 }],
        },
      },
    },
    caveats: ["single_candidate_replay", "conflicting_habits", "partial_mechanics"],
  });
}
