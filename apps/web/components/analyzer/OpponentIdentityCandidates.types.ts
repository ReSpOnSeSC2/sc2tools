export type IdentityMatchStatus =
  | "ready"
  | "linked_identity"
  | "not_eligible"
  | "insufficient_data"
  | "no_candidates";

export type EvidenceMode =
  | "build_and_control_groups"
  | "control_groups_only"
  | "build_only"
  | "actions_only"
  | "behavioral"
  | "none";

export type EvidenceConfidence = "high" | "medium" | "low";

export type IdentityMatchEligibility = {
  eligible: boolean;
  isBarcode: boolean;
  pulseResolved: boolean;
  mmrPresent: boolean;
  reasons: string[];
};

export type IdentityNameSource = "character" | "account" | "player";

export type IdentityNameRecord = {
  name: string;
  games: number;
  /** Observation dates, not the dates on which the player changed names. */
  firstSeen?: string;
  lastSeen?: string;
};

export type AssociatedIdentityName = IdentityNameRecord & {
  source: Exclude<IdentityNameSource, "character">;
};

export type IdentityNameMatch = { name: string; source: IdentityNameSource };

export type IdentityMatchTarget = {
  pulseId?: string | null;
  name?: string | null;
  otherNames?: IdentityNameRecord[];
  associatedNames?: AssociatedIdentityName[];
  nameHistoryIncomplete?: boolean;
  race: string | null;
  raceCode: string | null;
  games: number;
  buildGames?: number;
  controlGroupGames?: number;
  advancedControlGroupGames?: number;
  membershipGames?: number;
  cameraGames?: number;
  actionGames?: number;
  paceGames?: number;
  targetingGames?: number;
  screenGames?: number;
  flowGames?: number;
  /** Additional barcode observations from the replay database. */
  communityGames?: number;
  signatureVersion?: number;
  evidenceMode?: EvidenceMode;
  matchup?: string | null;
};

export type BuildOrderMatchEvidence = {
  score: number;
  targetSamples: number;
  candidateSamples: number;
  sharedBuilds: string[];
  sharedMilestones: Array<{ name: string; deltaSec: number }>;
  highlights: string[];
  milestoneSamples?: { target: number; candidate: number };
  detailLevel?: "labels_only" | "timed_milestones";
  reliability?: number;
};

export type BehaviorMatchDimension = {
  key: string;
  label: string;
  score: number | null;
  targetSamples: number;
  candidateSamples: number;
  targetValue?: number;
  candidateValue?: number;
  unit?: string;
};

export type BehavioralEvidence = {
  score: number;
  targetSamples: number;
  candidateSamples: number;
  highlights: string[];
  dimensions?: BehaviorMatchDimension[];
  targetEvents?: number;
  candidateEvents?: number;
  reliability?: number;
  consistency?: { target: number | null; candidate: number | null };
};

export type ControlGroupMatchEvidence = BehavioralEvidence & {
  matchedSlots: number[];
  layoutHabits?: GroupLayout;
  slotHabits?: Array<{
    slot: number;
    targetGames: number;
    candidateGames: number;
    /** Average per-replay share. Null means there were no decoded recalls. */
    targetRecallShare: number | null;
    candidateRecallShare: number | null;
    targetAbilities: string[];
    candidateAbilities: string[];
  }>;
  advancedSamples?: { target: number; candidate: number };
  membershipSamples?: { target: number; candidate: number };
  membershipHabits?: Array<{
    unitType: string;
    /** Two slots mean that the same decoded unit was present in both groups. */
    slots: number[];
    targetGames: number;
    candidateGames: number;
    targetFirstSec?: number;
    candidateFirstSec?: number;
  }>;
  openingExamples?: {
    target: ControlGroupOpeningStep[];
    candidate: ControlGroupOpeningStep[];
  };
};

export type GroupUsage = {
  slot: number;
  targetGames: number;
  candidateGames: number;
  targetFirstSec?: number;
  candidateFirstSec?: number;
};

type RoutineObservation = { games: number; samples: number; atSec: number | null };
type RoutineStep = { type: string; types?: string[]; slot: number };

export type BarcodeRoutine = {
  kind: "opening" | "shared" | "switch" | "camera";
  steps: RoutineStep[];
  opening?: RoutineStep[];
  cameras: number[];
  profiles: number;
  compared: number;
  target: RoutineObservation;
  candidate: RoutineObservation;
};

export type GroupLayout = {
  targetSamples: number;
  candidateSamples: number;
  routines?: BarcodeRoutine[];
  wholeHistory?: boolean;
  targetTimelineGames?: number;
  candidateTimelineGames?: number;
  truncatedTimelines?: number;
  rows: Array<{ unitType: string; slots: Array<GroupUsage & {
    targetTimedGames: number;
    candidateTimedGames: number;
    frequency?: number;
  }> }>;
};

export type ArchivedGroupChanges = {
  status: "layout";
  mode?: "aliases" | "barcode";
  targetId: string;
  candidateId: string;
  targetSamples: number;
  candidateSamples: number;
  truncatedGames: number;
  gaps: number;
  changes: Array<GroupUsage & {
    action: "set" | "add" | "stealSet" | "stealAdd" | "clear" | "removed";
    before: string[] | null;
    after: string[];
  }>;
};

export type ControlGroupOpeningStep = {
  slot: number;
  action: string;
  atSec: number;
  units: Array<{ name: string; count: number }>;
};

export type ActionMatchEvidence = BehavioralEvidence & {
  cameraHabits?: {
    targetSamples: number;
    candidateSamples: number;
    returnAttribution: "position_only";
    slots: Array<{
      slot: number;
      targetGames: number;
      candidateGames: number;
      targetFirstSaveSec?: number;
      candidateFirstSaveSec?: number;
      targetSavesPerGame?: number;
      candidateSavesPerGame?: number;
      targetReturnsPerGame?: number;
      candidateReturnsPerGame?: number;
    }>;
  };
};

type HotkeyPresetCounts = { custom: number; default: number; gridLeft: number; usDefault: number };

type AssignmentExample = {
  slots: number[];
  gapsMs: number[];
  cameraOrder: number[];
  games: number;
};

export type AssignmentTiming = {
  unitType: string;
  target: AssignmentExample;
  candidate: AssignmentExample;
  profiles: number;
  compared: number;
};

export type IdentityCandidate = {
  /** Name overlaps are annotations supplied after gameplay ranking. */
  nameMatches?: IdentityNameMatch[];
  associatedNames?: string[];
  /** Set after ranking when account or player records already tie this
   * profile to the barcode. A label only: it changes no score or rank. */
  linkedBy?: "account" | "player";
  source?: "history" | "community";
  /** A database match may lack a public community page. */
  communityProfileAvailable?: boolean;
  rank: number;
  rankScore?: number;
  routinePriority?: boolean;
  assignmentTimingPriority?: boolean;
  /** Already included in rankScore, independent of patternMatch. */
  routineBonus?: number;
  /** Positive date and MMR adjustment already included in rankScore, at most 0.01. */
  contextBonus?: number;
  pulseId: string;
  pulseCharacterId: string | null;
  name: string;
  race: string | null;
  region: string | null;
  /** Confirmed linked profiles only. The scoring region is first. */
  linkedRegions?: string[];
  mmr: number | null;
  gamesInProfile: number;
  /** Open-set, uncalibrated estimate. It is not the raw match score. */
  likelihood: number;
  /** Raw behavioral closeness across the evidence components available. */
  patternMatch: number;
  confidence: EvidenceConfidence;
  evidenceQuality: number;
  sample: {
    targetGames: number;
    candidateGames: number;
    targetEvidenceGames: number;
    candidateEvidenceGames: number;
    databaseGames?: number;
    databaseTargetGames?: number;
  };
  evidence: {
    coverage: number;
    openingStyle?: {
      build?: number;
      style?: number;
      commandMix?: number;
      preset?: number;
      targetGames?: number;
      candidateGames?: number;
      facingRaces?: string[];
    };
    assignmentTiming?: AssignmentTiming;
    hotkeyProfiles?: { target: HotkeyPresetCounts; candidate: HotkeyPresetCounts };
    routines?: BarcodeRoutine[];
    buildOrders?: BuildOrderMatchEvidence | null;
    controlGroups?: ControlGroupMatchEvidence | null;
    actions?: ActionMatchEvidence | null;
  };
  caveats: string[];
};

export type OpponentIdentityCandidatesResponse = {
  mode?: "aliases" | "barcode";
  archiveLayoutsAvailable?: boolean;
  status: IdentityMatchStatus;
  identity?: { name: string; source: "reviewed" | "previous_name"; games?: number };
  calibrated: false;
  methodologyVersion: string;
  apmGapLimit?: number;
  rankingSignals?: boolean;
  generatedAt?: string;
  eligibility: IdentityMatchEligibility;
  target: IdentityMatchTarget;
  candidates: IdentityCandidate[];
  /** Probability mass reserved for a player absent from the known candidate set. */
  unknownLikelihood: number;
  /** Probability mass for known candidates ranked below the five returned rows. */
  otherLikelihood: number;
  scope: {
    source: string;
    community?: {
      status: "searched" | "unavailable";
      reason?: "index_building" | "busy" | "failed";
      /** Prepared profiles so far. A final total is not known during the scan. */
      preparation?: { stage: "queued" | "building"; profiles: number };
      retryAfterMs?: number;
      profiles: number;
      /** Included in profiles, excluded before gameplay comparison. */
      paceExcluded?: number;
      compared: number;
      detailed?: number;
      targetGames?: number;
      fullTimelineGames?: number;
      openingSeconds?: number;
      games: number;
    };
    searchedOpponents: number;
    searchedGames: number;
    /** Applies to personal replay details only, independent of the site-wide search. */
    truncated: boolean;
  };
  insufficiency?: { code: string; message: string };
  assessment?: {
    status: "insufficient" | "ambiguous" | "lead";
    matchQuality?: "unlikely" | "inconclusive" | "close";
    reason: string;
    /** Gap between the two highest ranking scores. */
    gap?: number | null;
    /** A direct comparison of two separately ranked regional profiles. */
    regionalPair?: {
      unitType: string;
      slots: number[];
      nextRank?: number;
      /** Fractional gap to the next alternative, measured from #1. */
      nextGap?: number;
    };
  };
};

export interface OpponentIdentityCandidatesProps {
  pulseId: string;
  enabled: boolean;
  aliases?: boolean;
  race?: string | null;
}

