"use strict";

const { regionFromToonHandle } = require("../util/regionFromToonHandle");
const { CommunityFingerprints, MATCHABLE_GAME, distinctGames, poolGames, fromGames } = require("./communityFingerprints");
const { layoutReport, paceForGames, incompatiblePace, APM_GAP_LIMIT } = require("./opponentRaceFingerprint");
const { routineReport, routineMatch, preferRoutine } = require("./opponentRoutines");
const { preferAssignmentTiming } = require("./opponentAssignmentTiming");
const { openingStyleReport, refineShortlist } = require("./opponentOpeningStyle");
const { breakReplayTies } = require("./opponentReplayContext");
const { isLowActivity, lowActivityFilter } = require("./opponentFingerprintScreen");
const { combine, measurements } = require("./opponentRaceComparison");
const { normalizedName, readable } = require("./opponentPreviousName");
const { targetNameHistory, annotateCandidates } = require("./opponentIdentityNames");
const { candidateLinkKeys } = require("./opponentCandidateLinks");
const { regionalPair } = require("./opponentRegionalPair");
const { canonicalBuildMilestone } = require("./opponentSignatureUpload");
const { compareChanges } = require("./opponentGroupChanges");
const { layoutRank } = require("./opponentLayoutRanking");
const { assessMatchQuality } = require("./opponentMatchQuality");
const { OpponentSampleCache } = require("./opponentSampleCache");

const { controlGroupComponent, actionComponent, validControlGroups, validActions, validCamera,
  hasIncompatibleLegacySteals, prepareBehavior } = require("./opponentBehavior");
const { OPP_INTENT_LABEL_PROJECTION, opponentDetectorView } = require("./buildIntentShape");

/** @typedef {'P'|'T'|'Z'} RaceCode */
/** @typedef {Record<string, any>} LooseRecord */
/** @typedef {{limit?: number, live?: LooseRecord|null, layoutFor?: string, aliases?: boolean}} SearchOptions */
/** @typedef {{eligibilityMs?:number, ownerGamesMs?:number, nameHistoryMs?:number, directoryMs?:number,
 * scoringMs?:number, annotationsMs?:number, community?:Record<string,number>}} SearchTimings */
/** @param {number} start */
const elapsed = start => Math.round(performance.now() - start);
/** @typedef {{name: string, key: string, atSec: number}} Milestone */
/** @typedef {Milestone[]} MilestoneSet */
/** @typedef {{weight: number, target: number, candidate: number, quality?: number}} ComponentSample */
/**
 * @typedef {{
 *   key: string,
 *   docs: LooseRecord[],
 *   pulseIds: Set<string>,
 *   characterIds: Set<string>,
 *   games: LooseRecord[],
 *   race: RaceCode|null,
 *   representative?: LooseRecord,
 *   name?: string,
 * }} CandidateGroup
 */
/**
 * @typedef {{
 *   buildGames: number,
 *   controlGroupGames: number,
 *   actionGames: number,
 *   advancedControlGroupGames: number,
 *   membershipGames: number,
 *   cameraGames: number,
 *   paceGames: number,
 *   targetingGames: number,
 *   screenGames: number,
 *   flowGames: number,
 *   signatureVersion: number,
 *   evidenceMode: string,
 * }} EvidenceSummary
 */
/** @typedef {{accountId?: string|null, proId?: string|null, proNickname?: string|null}} CharacterLink */

/**
 * Private replay-behavior matcher for barcodes and possible aliases.
 *
 * Scope and privacy
 * -----------------
 * Only the signed-in user's own unresolved opponents can be queried.
 * The same-race search uses both player positions across the database,
 * including single observations. Only aggregated results are returned.
 * Neither a shared replay nor contributor details can appear in a lead.
 *
 * Evidence
 * --------
 * New/reprocessed replays carry ``opponent.playSignature`` with bounded
 * logical control-group habits, phase timing, command/selection/camera
 * observations and opening milestones. Legacy rows still
 * contribute their classified ``strategy`` / ``opening`` labels. The
 * strategy is always the classifier's label, never the user's correction of
 * the opponent's build: mixing the two would make identical behaviour look
 * different. Missing evidence remains missing and component weights are
 * re-normalized.
 *
 * Probability language
 * --------------------
 * ``patternMatch`` is raw behavioral closeness. ``likelihood`` is an open-set
 * heuristic share across every searched candidate plus an explicit unknown
 * hypothesis; it is deliberately marked ``calibrated: false``. The UI must
 * keep those two values separate and call the latter an estimate, not proof.
 */

const TARGET_GAME_LIMIT = 20;
const CANDIDATE_DOCUMENT_LIMIT = 500;
const CANDIDATE_GAME_SCAN_LIMIT = 12_000;
const GAMES_PER_CANDIDATE_LIMIT = 24;
const MILESTONE_GAME_SAMPLE_LIMIT = 8;
const DEFAULT_RESULT_LIMIT = 5;
const MAX_RESULT_LIMIT = 5;
const MIN_CREDIBLE_PATTERN_MATCH = 0.35;
const METHODOLOGY_VERSION = "behavior_match_v9";
const DEFAULT_PULSE_LINK_DEADLINE_MS = 350;

// Keep legacy evidence coverage comparable across upgrades. Ranking gives
// much less weight to matchup-specific openings than to repeatable inputs.
/** @type {Readonly<Record<string, number>>} */
const COVERAGE_WEIGHTS = Object.freeze({
  buildOrders: 0.20,
  controlGroups: 0.55,
  actions: 0.25,
});
/** @type {Readonly<Record<string, number>>} */
const COMPONENT_WEIGHTS = Object.freeze({
  buildOrders: 0.05,
  controlGroups: 0.55,
  actions: 0.40,
});

/** @type {Readonly<Record<RaceCode, string>>} */
const RACE_NAMES = Object.freeze({ P: "Protoss", T: "Terran", Z: "Zerg" });

class OpponentIdentityMatcherService {
  /**
   * @param {{opponents: import('mongodb').Collection, games: import('mongodb').Collection, communityReports?: import('mongodb').Collection}} db
   * @param {{
   *   now?: () => Date,
   *   logger?: any,
   *   pulseLinks?: import('./pulseCharacterLinks').PulseCharacterLinkService|null,
   *   pulseLinkDeadlineMs?: number,
   *   playerIdentities?: Pick<import('./playerIdentities').PlayerIdentitiesService, "resolveMany">|null,
   *   archivedLayout?: Pick<import('./archivedGroupLayout').ArchivedGroupLayout, "compare">|null,
   * }} [opts]
   */
  constructor(db, opts = {}) {
    this.db = db;
    this.archivedLayout = opts.archivedLayout || null;
    this.sampleCache = new OpponentSampleCache();
    this.community = db.communityReports
      ? new CommunityFingerprints({ games: db.games, communityReports: db.communityReports }, name => !readable(name))
      : null;
    this.now = typeof opts.now === "function" ? opts.now : () => new Date();
    this.logger = opts.logger || null;
    this.pulseLinks = opts.pulseLinks || null;
    this.playerIdentities = opts.playerIdentities || null;
    this.pulseLinkDeadlineMs = Number.isFinite(opts.pulseLinkDeadlineMs)
      ? Math.max(25, Math.min(1_000, Number(opts.pulseLinkDeadlineMs)))
      : DEFAULT_PULSE_LINK_DEADLINE_MS;
  }

  /**
   * @param {string} userId
   * @param {string} pulseId
   * @param {SearchOptions} [opts]
   * @returns {Promise<Record<string, any>|null>}
   */
  async findCandidates(userId, pulseId, opts = {}) {
    const started = performance.now();
    /** @type {SearchTimings} */
    const durations = {};
    const result = await this._findCandidates(userId, pulseId, opts, durations);
    // Name history overlaps gameplay. Only the wall-clock total represents
    // elapsed time. Neither the request nor the result goes to the logger.
    if (result && durations.community) {
      try { this.logger?.info?.({ ...durations, totalMs: elapsed(started) }, "opponent_fingerprint_timing"); }
      catch { /* Diagnostics must not affect a completed comparison. */ }
    }
    return result;
  }

  /** @param {string} userId @param {string} pulseId @param {SearchOptions} opts
   * @param {SearchTimings} durations @returns {Promise<Record<string, any>|null>} */
  async _findCandidates(userId, pulseId, opts, durations) {
    const started = performance.now();
    const requestId = cleanString(pulseId);
    if (!requestId) return null;
    const limit = clampResultLimit(opts.limit);
    const live = opts.live;
    const aliases = opts.aliases === true;
    if (aliases && live !== undefined) return null;
    const cleanPulseId = live === undefined ? requestId : await resolveLiveTarget(this.db.games, live, requestId);
    if (!cleanPulseId) return null;
    const liveCharacter = live && requestId.startsWith("pulse-") ? requestId.slice(6) : null;
    const stored = await this.db.opponents.findOne(
      { userId, pulseId: cleanPulseId },
      { projection: IDENTITY_DOCUMENT_PROJECTION },
    );
    if (liveCharacter && stored?.pulseCharacterId && stored.pulseCharacterId !== liveCharacter) return null;
    const targetDoc = live ? {
      ...stored, pulseId: cleanPulseId, race: live.opponent.race,
      pulseCharacterId: liveCharacter || stored?.pulseCharacterId,
      displayNameSample: live.opponent.name,
      // A previous display name on the same character is a replay observation.
      revealedName: readableName(stored?.revealedName) || readableName(live.opponent.revealedName),
    } : stored;
    if (!targetDoc) return null;

    const eligibility = identityEligibility(targetDoc);
    if (aliases) {
      eligibility.eligible = Boolean(readable(targetDoc.displayNameSample) && !readableName(targetDoc.revealedName));
      if (eligibility.eligible && this.playerIdentities) {
        const [known] = await this.playerIdentities.resolveMany([targetDoc]);
        if (known?.groupKey) eligibility.eligible = false;
      }
    }
    const base = {
      status: "not_eligible",
      ...(aliases ? { mode: "aliases" } : {}),
      calibrated: false,
      methodologyVersion: METHODOLOGY_VERSION,
      apmGapLimit: APM_GAP_LIMIT,
      generatedAt: this.now().toISOString(),
      eligibility,
      target: targetSummary(targetDoc, []),
      candidates: [],
      unknownLikelihood: 1,
      otherCandidatesLikelihood: 0,
      otherLikelihood: 0,
      scope: {
        source: "your_replay_history",
        searchedOpponents: 0,
        searchedGames: 0,
        truncated: false,
      },
    };
    if (!eligibility.eligible) return base;
    durations.eligibilityMs = elapsed(started);

    // Name history remains available even when gameplay is insufficient or
    // the comparison index is still warming. Never stop at the first name.
    const lookup = performance.now();
    const [{ targetRace, raceGames, targetGames, shared }, history] = await Promise.all([
      this._targetGameplay(userId, targetDoc, cleanPulseId, live, durations),
      this.community && (!opts.layoutFor || aliases)
        ? targetNameHistory(this.community.db, targetDoc, this.playerIdentities).then(names => {
          durations.nameHistoryMs = elapsed(lookup);
          return names;
        })
        : null,
    ]);
    const target = targetSummary(targetDoc, targetGames, targetRace);
    if (liveCharacter) target.livePulseCharacterId = liveCharacter;
    if (history) Object.assign(target, history);
    if (!targetRace) {
      return {
        ...base,
        status: "insufficient_data",
        target,
        insufficiency: {
          code: "race_missing",
          message: "The replay does not identify this opponent's race yet.",
        },
      };
    }

    const pooledTarget = poolGames(targetGames, shared?.pooled || []);
    const combined = pooledTarget.games;
    const targetEvidence = summarizeEvidence(combined);
    target.communityGames = pooledTarget.additional;
    const raceSearch = shared && "query" in shared ? shared : null;
    if (raceSearch?.timings) {
      const { targetMs, indexMs, screenMs, sampleMs, verifyMs, compiled, decoded, reused } = raceSearch.timings;
      durations.community = Object.fromEntries(Object.entries({ targetMs, indexMs, screenMs, sampleMs, verifyMs, compiled, decoded, reused })
        .filter(([, ms]) => Number.isFinite(ms) && ms >= 0));
    }
    const community = shared ? { status: shared.status, profiles: shared.profiles,
      ...("preparation" in shared && shared.preparation ? { preparation: shared.preparation } : {}),
      ...("reason" in shared ? { reason: shared.reason, retryAfterMs: shared.retryAfterMs } : {}),
      compared: raceSearch?.ranks.size || 0, detailed: 0, games: shared.games,
      paceExcluded: raceSearch?.paceExcluded.size || 0,
      openingSeconds: raceSearch?.openingSeconds,
      targetGames: raceSearch?.query.games, fullTimelineGames: raceSearch?.query.timelines } : null;
    const source = shared?.status === "searched" ? "replay_history_and_community" : "your_replay_history";
    // A cold or failed index cannot establish either a lead or an absent
    // account. Never substitute a much smaller (and expensive) local scan.
    if (shared && "reason" in shared) {
      return {
        ...base, status: "insufficient_data", target: { ...target, ...targetEvidence },
        scope: { ...base.scope, community },
        insufficiency: { code: "database_unavailable", message: "The site-wide replay search has not finished." },
      };
    }
    if (!targetEvidence.buildGames && !targetEvidence.controlGroupGames && !targetEvidence.actionGames) {
      if (raceGames.length > targetGames.length || (!shared && this.community
        && await this.community.hasLowActivity(raceVariants(targetRace), cleanPulseId).catch(() => false))) {
        return { ...base, target, status: "insufficient_data", insufficiency: {
          code: "insufficient_activity",
          message: "Too little gameplay was recorded to compare this opponent. Try again after another active game.",
        } };
      }
      return {
        ...base,
        status: "insufficient_data",
        scope: { ...base.scope, source, ...(community ? { community } : {}) },
        target: { ...target, ...targetEvidence },
        insufficiency: {
          code: "target_signature_missing",
          message: "Run a full Re-sync with the latest desktop app to extract this opponent’s replay habits.",
        },
      };
    }

    if (this.community && !raceSearch) {
      return { ...base, status: "insufficient_data", target: { ...target, ...targetEvidence },
        insufficiency: { code: "comparison_unavailable",
          message: "This character has too little eligible same-race gameplay for a site-wide comparison." } };
    }

    // The database already includes the caller's games on both sides.
    // Resolve links to their own dossiers only after ranking the entire
    // cohort. A personal recency cap must never select site-wide candidates.
    const directoryStart = performance.now();
    const candidateDocsResult = await this._candidateDocuments(userId, targetDoc, raceSearch?.candidates);
    const documents = [...candidateDocsResult.documents, ...(raceSearch ? [] : [targetDoc]), ...(shared?.candidates || [])];
    const links = new Map(await this._candidateLinks(documents));
    // Consolidate equivalent references after ranking. A public roster
    // link to the barcode must neither promote nor remove the right answer.
    // Exact character and direct opponent exclusions still apply.
    if (raceSearch) {
      links.delete(targetDoc.pulseCharacterId);
      for (const game of combined) links.delete(game.opponent?.pulseCharacterId);
    }
    // Use one key per verified character in both copies of a finalist.
    // The uploader perspective often lacks a Pulse ID in the replay.
    const playerKeys = raceSearch ? await candidateLinkKeys(this.playerIdentities, documents, links) : undefined;
    durations.directoryMs = elapsed(directoryStart);
    const scoringStart = performance.now();
    const groups = buildCandidateGroups(candidateDocsResult.documents, targetDoc, links, targetRace, playerKeys);
    const scan = raceSearch ? { games: 0, truncated: false } : await this._candidateGames(userId, targetRace, groups);
    const targetFacingRace = live ? canonicalRace(live.user?.race) : canonicalRace(targetGames[0]?.myRace);
    const merged = mergeProfiles(groups, shared?.candidates || [], combined, targetDoc, links, targetRace, shared?.faced, playerKeys);
    if (raceSearch) {
      for (const { group, database, owned } of merged) {
        if (!owned) continue;
        group.games = distinctGames(database.filter(game => game.owned === true));
        scan.games += group.games.length;
      }
    }
    const comparableGroups = groups.filter((group) => group.games.length > 0);
    /** @type {Array<Record<string, any>>} */
    const scored = [];
    /** @type {Map<LooseRecord, number>} */
    const contextBonuses = new Map();
    /** @type {Map<string,string[]>} */
    const candidateHandles = new Map();
    /** @type {LooseRecord[]|undefined} */
    let layoutGames;
    const targetKeys = new Set();
    distinctGames(combined, targetKeys);
    const queryPace = raceSearch?.query ?? paceForGames(combined);
    const existingNames = aliases ? new Set([target.name, ...(history?.otherNames || []).map(r => r.name)]
      .map(name => normalizedName(readable(name) || ""))) : null;
    const scoreAgainstTarget = this.sampleCache.scorer(combined, targetFacingRace,
      candidateScorer(combined, targetFacingRace));
    for (const [index, { group, database, owned }] of merged.entries()) {
      // Yield between CPU-heavy comparisons on large personal histories.
      if (index && index % 16 === 0) await new Promise((resolve) => setImmediate(resolve));
      if (existingNames) {
        const name = normalizedName(readable(group.name) || "");
        if (!name || existingNames.has(name)) continue;
      }
      // Personal history and linked aliases must not reintroduce a
      // profile that failed the full-history pace check.
      if (raceSearch && [...group.pulseIds].some(id => raceSearch.paceExcluded.has(id))) continue;
      const local = distinctGames(group.games, new Set(targetKeys));
      const extra = distinctGames(database, new Set(targetKeys));
      const ids = new Set([...group.pulseIds, ...extra.map(g => g.opponent.pulseId)]);
      // Keep the full and recent comparisons on the same character. An
      // owned sibling can supply the dossier link, never extra evidence.
      const ranked = raceSearch ? [...ids].filter(id => raceSearch.ranks.has(id))
        .sort((a, b) => (raceSearch.ranks.get(b) || 0) - (raceSearch.ranks.get(a) || 0)
          || a.localeCompare(b)) : [];
      const selected = (/** @type {LooseRecord} */ game) => !ranked.length || game.opponent.pulseId === ranked[0];
      const pooled = poolGames(local.filter(selected), extra.filter(selected));
      if (!pooled.games.length) continue;
      if (!database.length && incompatiblePace(queryPace, paceForGames(pooled.games))) continue;
      const score = scoreAgainstTarget(pooled.games, !!raceSearch && (pooled.usedDatabase || pooledTarget.usedDatabase));
      if (!score) continue;
      let contextBonus = 0;
      if (community && database.length) community.detailed++;
      if (raceSearch) {
        // Aliases are eligibility/deduplication information only. Never add
        // similarity points for a name, a link or a number of aliases.
        const profile = raceSearch.histories.get(ranked[0]) || fromGames(pooled.games);
        const rank = raceSearch.ranks.get(ranked[0]) ?? combine(measurements(raceSearch.query, profile, raceSearch.frequencies));
        if (rank == null) continue;
        score.recentRank = score.rankScore;
        if (raceSearch.openingSeconds) score.shortOpening = true;
        score.rankScore = round6(rank);
        // Only the exact character supplying this score can supply its
        // historical rating. Never borrow a sibling's dates or MMR.
        if (!aliases) contextBonus = raceSearch.contextBonuses?.get(ranked[0]) || 0;
        const style = openingStyleReport(raceSearch.query, profile);
        if (style && !score.shortOpening) score.evidence.openingStyle = style;
        const bonus = raceSearch.bonuses.get(ranked[0]);
        if (bonus && bonus > 0) score.routineBonus = round6(bonus);
        if (raceSearch.timing && raceSearch.timing.profile === profile) {
          score.evidence.assignmentTiming = raceSearch.timing.evidence;
        }
        const presets = { target: raceSearch.query.presets, candidate: profile.presets };
        if (Object.values(presets.target).some(Boolean) || Object.values(presets.candidate).some(Boolean)) {
          score.evidence.hotkeyProfiles = presets;
        }
        if (raceSearch.histories.has(ranked[0]) && routineMatch(profile, raceSearch.routines)) {
          score.routineMatch = true;
        }
        if (score.evidence.controlGroups && profile.games) {
          score.evidence.controlGroups.layoutHabits = layoutReport(
            raceSearch.query, profile, raceSearch.frequencies, raceSearch.routines,
          );
        } else if (raceSearch.routines?.length && profile.games) {
          score.evidence.routines = routineReport(raceSearch.query, profile, raceSearch.routines);
        }
      } else if (score.patternMatch < MIN_CREDIBLE_PATTERN_MATCH) continue;
      score.sample.databaseGames = pooled.additional;
      score.sample.databaseTargetGames = target.communityGames;
      if ((pooled.usedDatabase || pooledTarget.usedDatabase) && score.evidence.controlGroups) {
        delete score.evidence.controlGroups.openingExamples;
      }
      const identity = publicCandidateIdentity(group);
      const regions = [...new Set(ranked.map(regionFromToonHandle).filter(Boolean))];
      if (raceSearch) identity.region = regionFromToonHandle(identity.pulseId) || identity.region;
      if (ranked.length > 1 && ranked[0] !== identity.pulseId) {
        // Never display a rating belonging to a different ladder character.
        identity.mmr = null;
        if (!owned) {
          const winner = group.docs.find(doc => doc.pulseId === ranked[0]);
          if (winner && readable(winner.displayNameSample)) {
            identity.pulseId = ranked[0];
            identity.name = winner.displayNameSample;
            identity.region = regionFromToonHandle(ranked[0]);
          }
        }
      }
      if (opts.layoutFor && opts.layoutFor === identity.pulseId) layoutGames = pooled.games;
      if (!owned) {
        identity.pulseCharacterId = null;
        identity.gamesInProfile = score.sample.candidateGames;
      }
      const result = { source: owned ? "history" : "community", ...identity, ...score,
        ...(regions.length > 1 ? { linkedRegions: regions } : {}) };
      scored.push(result);
      if (identity.pulseId) candidateHandles.set(identity.pulseId, [...ids]);
      if (contextBonus) contextBonuses.set(result, contextBonus);
    }
    const scope = {
      source, searchedOpponents: comparableGroups.length, searchedGames: scan.games,
      truncated: candidateDocsResult.truncated || scan.truncated,
      ...(community ? { community } : {}),
    };

    durations.scoringMs = elapsed(scoringStart);
    if (scored.length === 0) {
      return {
        ...base,
        status: "no_candidates",
        target: { ...target, ...targetEvidence },
        insufficiency: community?.paceExcluded && !community.compared ? {
          code: "incompatible_apm",
          message: `No comparable profile remained after checking the ${APM_GAP_LIMIT} APM difference limit.`,
        } : !groups.length && !community?.compared ? {
          code: "known_same_race_profiles_missing",
          message: `No readable ${RACE_NAMES[targetRace]} profiles are available in the searched history yet.`,
        } : {
          code: "comparable_evidence_missing",
          message:
            "Known same-race opponents exist, but none has enough comparable replay evidence yet.",
        },
        scope,
      };
    }

    refineShortlist(scored);
    scored.sort(candidateSort);
    preferRoutine(scored);
    preferAssignmentTiming(scored);
    if (breakReplayTies(scored, contextBonuses)) scored.sort(candidateSort);
    const separation = assessCandidates(scored, scope.truncated);
    const assessment = !aliases && raceSearch && community?.detailed
      ? assessMatchQuality(scored, separation, raceSearch.ranks, raceSearch.query.games)
      : separation;
    // Assess the full field first. Hiding weak aliases cannot promote the
    // runner-up or make a contested match look more certain.
    const visible = aliases ? possibleAliases(scored, limit) : scored.slice(0, limit);
    if (!visible.length) {
      if (opts.layoutFor) return null;
      return {
        ...base, status: "no_candidates", target: { ...target, ...targetEvidence }, scope,
        insufficiency: {
          code: "no_close_alias",
          message: "No close match with repeated assignments and consistent actions. This check needs at least two opponent games and four candidate games.",
        },
      };
    }
    const probabilityMass = attachOpenSetLikelihoods(scored, targetEvidence);
    /** @type {LooseRecord[]} */
    const top = visible.map(({ baseRankScore: _base, recentRank: _recent, mechanicsRank: _mechanics,
      gameplayRank: _gameplay, routineMatch: _routine, shortOpening: _short, ...candidate }, index) => ({
      ...candidate,
      likelihood: round4(candidate.likelihood),
      rank: index + 1,
    }));
    const visibleMass = visible.reduce(
      (sum, candidate) => sum + finiteOr(candidate.likelihood, 0),
      0,
    );
    const hiddenCandidateMass = scored.reduce(
      (sum, candidate) => sum + finiteOr(candidate.likelihood, 0),
      0,
    ) - visibleMass;

    // A client may select only a current visible candidate in this owner's
    // comparison. Never accept a replay ID, archive owner or file from it.
    if (opts.layoutFor) {
      if (!this.archivedLayout || !layoutGames || !top.some(p => p.pulseId === opts.layoutFor)) return null;
      const layouts = await this.archivedLayout.compare(combined, layoutGames, RACE_NAMES[targetRace]);
      return { status: "layout", ...(aliases ? { mode: "aliases" } : {}),
        targetId: cleanPulseId, candidateId: opts.layoutFor, ...compareChanges(layouts) };
    }

    // Regional comparison reads the fixed ranking and its gameplay only.
    // Name annotations can finish independently without affecting either.
    const annotationStart = performance.now();
    const [pair] = await Promise.all([
      !aliases && raceSearch && playerKeys && assessment.status === "ambiguous"
        && !raceSearch.openingSeconds && !raceSearch.timing && !top[0]?.routinePriority
        ? regionalPair(this.db.games, top, raceSearch, candidateHandles, playerKeys) : null,
      this.community && annotateCandidates(this.community.db, target, top, candidateHandles),
    ]);
    durations.annotationsMs = elapsed(annotationStart);
    return {
      ...base,
      status: "ready",
      rankingSignals: Boolean(raceSearch),
      archiveLayoutsAvailable: Boolean(this.archivedLayout && !live),
      assessment: pair ? { ...assessment, regionalPair: pair,
        reason: "The two leading profiles share a name and similar control-group assignments across regions. They may belong to one player." } : assessment,
      target: {
        ...target,
        ...targetEvidence,
        matchup: targetFacingRace
          ? `${targetRace}v${targetFacingRace}`
          : null,
      },
      candidates: top,
      unknownLikelihood: probabilityMass.unknownLikelihood,
      otherCandidatesLikelihood: round4(clamp01(hiddenCandidateMass)),
      // Known candidates below the visible top five. Kept separate from the
      // explicit unknown hypothesis so the probability display is auditable.
      otherLikelihood: round4(clamp01(hiddenCandidateMass)),
      scope,
    };
  }

  /** Only the owner's replays and current game determine which race to
   * search. The name lookup has separate access and moderation checks.
   * @param {string} userId @param {LooseRecord} targetDoc
   * @param {string} pulseId @param {LooseRecord|null|undefined} live @param {SearchTimings} durations */
  async _targetGameplay(userId, targetDoc, pulseId, live, durations) {
    const started = performance.now();
    const allTargetGames = distinctGames(await this._targetGames(userId, targetDoc));
    durations.ownerGamesMs = elapsed(started);
    // A current game takes precedence, then the newest replay. Aggregates store
    // only one last-known race, so preferring that row would contaminate a
    // race-switching/Random player's signature with games from another race.
    const activeGames = allTargetGames.filter(game => !isLowActivity(game.opponent?.playSignature));
    const replayRace = (activeGames.length ? activeGames : allTargetGames)
      .map((game) => canonicalRace(game?.opponent?.race))
      .find(Boolean) || null;
    const targetRace = canonicalRace(live?.opponent?.race)
      || replayRace || (allTargetGames.length ? null : canonicalRace(targetDoc.race));
    const raceGames = allTargetGames.filter(
      (game) => targetRace && canonicalRace(game?.opponent?.race) === targetRace,
    );
    const targetGames = raceGames.filter(game => !isLowActivity(game.opponent?.playSignature));
    const shared = targetRace ? await this._communitySearch(targetRace, pulseId, targetGames, userId) : null;
    return { targetRace, raceGames, targetGames, shared };
  }

  /** @param {RaceCode} race @param {string} pulseId @param {LooseRecord[]} games @param {string} userId */
  async _communitySearch(race, pulseId, games, userId) {
    if (!this.community) return null;
    try {
      const result = await this.community.search(raceVariants(race), pulseId, games, userId);
      return result ? { status: "searched", ...result } : null;
    } catch (error) {
      const building = error instanceof Error && error.message === "fingerprint_index_building";
      if (error instanceof Error && error.message === "fingerprint_profile_invalid") this.community.catalog?.invalidate(race);
      // No private query inputs, contributor IDs or names in operational logs.
      if (!building) this.logger?.warn?.({ race }, "opponent_fingerprint_community_unavailable");
      return { status: "unavailable", reason: building ? "index_building" : "failed",
        preparation: building ? this.community.index.preparation(race) : undefined,
        retryAfterMs: building ? 5000 : 30000, profiles: 0, games: 0, candidates: [], pooled: [], faced: new Set() };
    }
  }

  /**
   * @param {string} userId
   * @param {LooseRecord} targetDoc
   * @returns {Promise<LooseRecord[]>}
   */
  async _targetGames(userId, targetDoc) {
    const identity = opponentIdentityClauses(targetDoc);
    if (identity.length === 0) return [];
    const rows = await this.db.games
      .find(
        {
          userId,
          ...MATCHABLE_GAME,
          $or: identity,
        },
        { projection: MATCH_GAME_PROJECTION },
      )
      .sort({ date: -1 })
      .limit(TARGET_GAME_LIMIT)
      .toArray();
    // If idle games filled recent slots, give older active games a chance.
    if (rows.length < TARGET_GAME_LIMIT || !rows.some(row => isLowActivity(row.opponent?.playSignature))) return rows;
    const active = await this.db.games.find({
      userId, ...MATCHABLE_GAME, $or: identity, $nor: [lowActivityFilter("opponent.playSignature")],
    }, { projection: MATCH_GAME_PROJECTION }).sort({ date: -1 }).limit(TARGET_GAME_LIMIT).toArray();
    return active.length ? active : rows;
  }

  /**
   * @param {string} userId
   * @param {LooseRecord} targetDoc
   * @param {LooseRecord[]} [finalists]
   * @returns {Promise<{documents: LooseRecord[], truncated: boolean}>}
   */
  async _candidateDocuments(userId, targetDoc, finalists) {
    if (finalists) {
      const ids = finalists.map(row => row.pulseId);
      const documents = ids.length ? await this.db.opponents.find(
        { userId, pulseId: { $in: ids } }, { projection: IDENTITY_DOCUMENT_PROJECTION },
      ).toArray() : [];
      return { documents, truncated: false };
    }
    const rows = await this.db.opponents
      .find(
        {
          userId,
          pulseId: { $ne: targetDoc.pulseId },
        },
        { projection: IDENTITY_DOCUMENT_PROJECTION },
      )
      .sort({ lastSeen: -1 })
      .limit(CANDIDATE_DOCUMENT_LIMIT + 1)
      .toArray();
    return {
      documents: rows.slice(0, CANDIDATE_DOCUMENT_LIMIT),
      truncated: rows.length > CANDIDATE_DOCUMENT_LIMIT,
    };
  }

  /**
   * @param {LooseRecord[]} documents
   * @returns {Promise<Map<string, CharacterLink>>}
   */
  async _candidateLinks(documents) {
    if (!this.pulseLinks) return new Map();
    const characterIds = documents
      .map((doc) => cleanString(doc?.pulseCharacterId))
      .filter((id) => id !== null);
    if (characterIds.length === 0) return new Map();
    // Linkage is an optional dedupe enhancement, never a reason to make an
    // unresolved-barcode profile wait on SC2Pulse's eight-second network
    // timeout. Cached hits normally finish inside this short deadline; a miss
    // keeps warming the shared cache in the background for the next request.
    const lookup = this.pulseLinks.getLinks(characterIds).catch((err) => {
      this.logger?.warn?.({ err }, "opponent_identity_links_failed");
      return null;
    });
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timeoutId;
    const deadline = new Promise((resolve) => {
      timeoutId = setTimeout(() => resolve(null), this.pulseLinkDeadlineMs);
    });
    const result = await Promise.race([lookup, deadline]);
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (!result) {
      this.logger?.debug?.(
        { characterIds: characterIds.length, deadlineMs: this.pulseLinkDeadlineMs },
        "opponent_identity_links_deferred",
      );
      return new Map();
    }
    return result.links instanceof Map ? result.links : new Map();
  }

  /**
   * @param {string} userId
   * @param {RaceCode} race
   * @param {CandidateGroup[]} groups
   * @returns {Promise<{games: number, truncated: boolean}>}
   */
  async _candidateGames(userId, race, groups) {
    const byPulse = new Map();
    const byCharacter = new Map();
    for (const group of groups) {
      for (const id of group.pulseIds) byPulse.set(id, group);
      for (const id of group.characterIds) byCharacter.set(id, group);
    }
    const identityClauses = [];
    if (byPulse.size > 0) {
      identityClauses.push({
        "opponent.pulseId": { $in: [...byPulse.keys()] },
      });
    }
    if (byCharacter.size > 0) {
      identityClauses.push({
        "opponent.pulseCharacterId": { $in: [...byCharacter.keys()] },
      });
    }
    if (identityClauses.length === 0) return { games: 0, truncated: false };
    const rows = this.db.games
      .find(
        {
          userId,
          ...MATCHABLE_GAME,
          "opponent.race": { $in: raceVariants(race) },
          $or: identityClauses,
          $nor: [lowActivityFilter("opponent.playSignature")],
        },
        { projection: MATCH_GAME_PROJECTION },
      )
      .sort({ date: -1 })
      .limit(CANDIDATE_GAME_SCAN_LIMIT + 1);
    let games = 0;
    for await (const game of rows) {
      if (games === CANDIDATE_GAME_SCAN_LIMIT) return { games, truncated: true };
      games++;
      const charId = cleanString(game?.opponent?.pulseCharacterId);
      const candidatePulseId = cleanString(game?.opponent?.pulseId);
      const group = (charId && byCharacter.get(charId))
        || (candidatePulseId && byPulse.get(candidatePulseId));
      if (!group || group.games.length >= GAMES_PER_CANDIDATE_LIMIT || isLowActivity(game.opponent?.playSignature)) continue;
      group.games.push(game);
    }
    return { games, truncated: false };
  }
}

const IDENTITY_DOCUMENT_PROJECTION = Object.freeze({
  _id: 0,
  pulseId: 1,
  pulseCharacterId: 1,
  toonHandle: 1,
  displayNameSample: 1,
  revealedName: 1,
  race: 1,
  mmr: 1,
  leagueId: 1,
  region: 1,
  gameCount: 1,
  lastSeen: 1,
});

/** Prefer an exact toon. Current desktop builds can instead supply a Pulse
 * search result. Even the highest search score is provisional. Require
 * independent replay evidence for the character, spelling, race and region.
 * @param {import("mongodb").Collection} games
 * @param {LooseRecord|null} live @param {string} requestId @returns {Promise<string|null>} */
async function resolveLiveTarget(games, live, requestId) {
  const race = canonicalRace(live?.opponent?.race);
  if (!live || !race || !cleanString(live.gameKey) || live.synthetic || live.isReplay || live.isObserver
    || !["match_loading", "match_started", "match_in_progress"].includes(live.phase)
    || !isBarcodeLikeName(live.opponent.name) || readableName(live.opponent.revealedName)) return null;
  if (live.players != null && (!Array.isArray(live.players) || live.players.length !== 2
    || live.players.some((/** @type {LooseRecord} */ p) => p?.type !== "user"))) return null;
  const { toonHandle, profile, name } = live.opponent;
  if (toonHandle) return /^\d+-S2-\d+-\d+$/.test(requestId) && toonHandle === requestId ? requestId : null;
  if (!/^pulse-[1-9]\d{0,19}$/.test(requestId) || profile?.confidence !== 1
    || !Number.isSafeInteger(profile.pulse_character_id) || requestId.slice(6) !== String(profile.pulse_character_id)
    || cleanString(profile.battle_tag)?.split("#")[0] !== name
    || (profile.top_race && canonicalRace(profile.top_race) !== race)) return null;
  const region = profile.region === "US" ? "NA" : profile.region;
  if (!["NA", "EU", "KR", "CN"].includes(region)) return null;
  const ids = await games.distinct("opponent.pulseId", {
    ...MATCHABLE_GAME, "opponent.pulseCharacterId": requestId.slice(6),
    "opponent.displayName": name, "opponent.race": { $in: raceVariants(race) },
    "opponent.pulseId": /^\d+-S2-\d+-\d+$/,
  }, { maxTimeMS: 1500 });
  return ids.length === 1 && regionFromToonHandle(ids[0]) === region ? ids[0] : null;
}

const MATCH_GAME_PROJECTION = Object.freeze({
  _id: 1,
  gameId: 1,
  myToonHandle: 1,
  "replayFile.sha256": 1,
  playSignatureSha256: 1,
  date: 1,
  myRace: 1,
  gameBuild: 1,
  "opponent.pulseId": 1,
  "opponent.pulseCharacterId": 1,
  "opponent.race": 1,
  "opponent.mmr": 1,
  "opponent.opening": 1,
  "opponent.strategy": 1,
  "opponent.playSignature": 1,
  // Opponent-build correction label fields for ``behaviorStrategy``.
  ...OPP_INTENT_LABEL_PROJECTION,
});

/**
 * @param {LooseRecord} doc
 * @returns {LooseRecord}
 */
function identityEligibility(doc) {
  const rawName = cleanString(doc?.displayNameSample) || "";
  const revealedName = readableName(doc?.revealedName);
  const isBarcode = isBarcodeLikeName(rawName);
  const pulseResolved = Boolean(cleanString(doc?.pulseCharacterId));
  const mmrPresent = validMmr(doc?.mmr) !== null;
  const reasons = [];
  if (!pulseResolved) reasons.push("pulse_unresolved");
  if (!mmrPresent) reasons.push("mmr_missing");
  return {
    // Pulse linkage and MMR identify/enrich the ladder character, not the
    // person behind an unreadable display name. Keep them as diagnostics,
    // but continue matching until SC2Pulse supplies a readable reveal.
    eligible: isBarcode && !revealedName,
    isBarcode,
    pulseResolved,
    mmrPresent,
    reasons,
  };
}

/**
 * @param {LooseRecord} doc
 * @param {LooseRecord[]} games
 * @param {RaceCode|null|undefined} [forcedRace]
 * @returns {LooseRecord}
 */
function targetSummary(doc, games, forcedRace) {
  const race = forcedRace === undefined
    ? canonicalRace(doc?.race) || canonicalRace(games[0]?.opponent?.race)
    : forcedRace;
  return {
    pulseId: cleanString(doc?.pulseId),
    name: cleanString(doc?.displayNameSample),
    race: race ? RACE_NAMES[race] : null,
    raceCode: race,
    games: games.length,
  };
}

/**
 * @param {LooseRecord[]} games
 * @returns {EvidenceSummary}
 */
function summarizeEvidence(games) {
  let buildGames = 0;
  let controlGroupGames = 0;
  let actionGames = 0;
  let advancedControlGroupGames = 0;
  let membershipGames = 0;
  let cameraGames = 0;
  let paceGames = 0;
  let targetingGames = 0;
  let screenGames = 0;
  let flowGames = 0;
  let signatureVersion = 0;
  for (const game of games) {
    const signature = game?.opponent?.playSignature;
    if ([1, 2, 3].includes(signature?.version)) signatureVersion = Math.max(signatureVersion, signature.version);
    if (gameHasBuildEvidence(game)) buildGames += 1;
    if (validControlGroups(game?.opponent?.playSignature?.controlGroups)) {
      controlGroupGames += 1;
      if (game?.opponent?.playSignature?.version >= 2) advancedControlGroupGames += 1;
      if (game?.opponent?.playSignature?.version === 3
        && game.opponent.playSignature.controlGroups.membershipCoverage?.decodedAssignments > 0) membershipGames += 1;
    }
    if (signature?.version === 3) {
      if (signature.actions?.pace?.apm > 0) paceGames += 1;
      if (signature.actions?.targeting) targetingGames += 1;
      if (typeof signature.camera?.screenJumps === "number") screenGames += 1;
      if (signature.actions?.flow?.length === 25) flowGames += 1;
    }
    if (signature?.version === 3 && validCamera(signature.camera)) cameraGames += 1;
    if (signature?.version >= 2 && (validActions(signature.actions) || (signature.version === 3 && validCamera(signature.camera)))) actionGames += 1;
  }
  return {
    buildGames,
    controlGroupGames,
    actionGames,
    advancedControlGroupGames,
    membershipGames,
    cameraGames,
    signatureVersion,
    paceGames,
    targetingGames,
    screenGames,
    flowGames,
    evidenceMode: actionGames > 0
      ? (buildGames > 0 || controlGroupGames > 0 ? "behavioral" : "actions_only")
      : buildGames > 0 && controlGroupGames > 0
        ? "build_and_control_groups"
        : controlGroupGames > 0
          ? "control_groups_only"
          : buildGames > 0
            ? "build_only"
            : "none",
  };
}

/**
 * @param {LooseRecord[]} documents
 * @param {LooseRecord} targetDoc
 * @param {Map<string, CharacterLink>} [links]
 * @param {RaceCode|null} [race]
 * @param {Map<string,string>} [playerKeys]
 * @returns {CandidateGroup[]}
 */
function buildCandidateGroups(documents, targetDoc, links = new Map(), race = null, playerKeys) {
  const targetPulseId = cleanString(targetDoc?.pulseId);
  const targetCharacterId = cleanString(targetDoc?.pulseCharacterId);
  const targetLinkKey = linkGroupKey(
    targetCharacterId ? links.get(targetCharacterId) : null,
  );
  /** @type {Map<string, CandidateGroup>} */
  const byKey = new Map();
  for (const doc of documents) {
    const pulseId = cleanString(doc?.pulseId);
    const characterId = cleanString(doc?.pulseCharacterId);
    if (!pulseId || pulseId === targetPulseId) continue;
    if (targetCharacterId && characterId === targetCharacterId) continue;
    const linkedKey = playerKeys?.get(pulseId) || linkGroupKey(characterId ? links.get(characterId) : null);
    if (targetLinkKey && linkedKey === targetLinkKey) continue;
    const key = linkedKey
      || (characterId ? `character:${characterId}` : `pulse:${pulseId}`);
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        docs: [],
        pulseIds: new Set(),
        characterIds: new Set(),
        games: [],
        race,
      };
      byKey.set(key, group);
    }
    group.docs.push(doc);
    group.pulseIds.add(pulseId);
    if (characterId) group.characterIds.add(characterId);
  }
  /** @type {CandidateGroup[]} */
  const out = [];
  for (const group of byKey.values()) {
    group.docs.sort((a, b) => dateValue(b.lastSeen) - dateValue(a.lastSeen));
    const representative = group.docs.find(
      (doc) => readableName(doc.revealedName) || readableName(doc.displayNameSample),
    );
    if (!representative) continue;
    const name = readableName(representative.revealedName)
      || readableName(representative.displayNameSample);
    if (!name) continue;
    group.representative = representative;
    group.name = name;
    out.push(group);
  }
  return out;
}

/**
 * @param {CandidateGroup} group
 * @returns {LooseRecord}
 */
function publicCandidateIdentity(group) {
  const doc = /** @type {LooseRecord} */ (group.representative);
  const groupRace = canonicalRace(group.race);
  const docRace = canonicalRace(doc.race);
  const candidateGames = /** @type {LooseRecord[]} */ (group.games);
  const sameRaceReplayMmr = candidateGames
    .map((game) => validMmr(game?.opponent?.mmr))
    .find((mmr) => mmr !== null) ?? null;
  // The aggregate is last-known across all races. A Random/race-switching
  // account must not show another race's rating beside this match.
  const aggregateMmr = groupRace && docRace === groupRace
    ? validMmr(doc.mmr)
    : null;
  return {
    pulseId: cleanString(doc.pulseId),
    pulseCharacterId: cleanString(doc.pulseCharacterId),
    name: group.name,
    race: (groupRace ? RACE_NAMES[groupRace] : null)
      || (docRace ? RACE_NAMES[docRace] : null)
      || cleanString(doc.race),
    region: cleanString(doc.region),
    mmr: sameRaceReplayMmr ?? aggregateMmr,
    gamesInProfile: boundedCount(
      group.docs.reduce(
        (total, profile) => total + boundedCount(profile.gameCount),
        0,
      ),
    ),
  };
}

/**
 * Preserve an owned dossier as the link destination while pooling its
 * database samples and any linked aliases into a single comparison.
 * @param {CandidateGroup[]} groups @param {LooseRecord[]} profiles
 * @param {LooseRecord[]} target @param {LooseRecord} targetDoc
 * @param {Map<string,CharacterLink>} links @param {RaceCode} race
 * @param {Set<string>} [faced]
 * @param {Map<string,string>} [playerKeys]
 */
function mergeProfiles(groups, profiles, target, targetDoc, links, race, faced = new Set(), playerKeys) {
  const excludedToons = new Set([targetDoc.pulseId, targetDoc.toonHandle, ...faced,
    ...target.flatMap((g) => [g.opponent?.pulseId, g.myToonHandle])]);
  const targetToons = new Set([targetDoc.pulseId, targetDoc.toonHandle, ...target.map(g => g.opponent?.pulseId)].filter(Boolean));
  for (const profile of profiles) {
    if (profile.games.some((/** @type {LooseRecord} */ g) => targetToons.has(g.myToonHandle))) excludedToons.add(profile.pulseId);
  }
  const excludedIds = new Set([targetDoc.pulseCharacterId, ...target.map((g) => g.opponent?.pulseCharacterId)]);
  const excludedLinks = new Set([...excludedIds].map((id) => linkGroupKey(links.get(id))).filter(Boolean));
  for (const group of groups) {
    if ([...group.pulseIds].some(id => excludedToons.has(id))) excludedLinks.add(group.key);
  }
  const merged = groups.filter((group) =>
    !excludedLinks.has(group.key) && ![...group.pulseIds].some((id) => excludedToons.has(id))
    && ![...group.characterIds].some((id) => excludedIds.has(id)))
    .map((group) => ({ group, owned: true, database: /** @type {LooseRecord[]} */ ([]) }));
  const byKey = new Map(merged.map((item) => [item.group.key, item]));
  const byToon = new Map();
  for (const item of merged) for (const id of item.group.pulseIds) byToon.set(id, item);
  const docs = profiles.map((profile) => ({
    pulseId: profile.pulseId, displayNameSample: profile.name, race,
    pulseCharacterId: profile.pulseCharacterId, region: regionFromToonHandle(profile.pulseId),
    samples: profile.games,
  }));
  for (const group of buildCandidateGroups(docs, targetDoc, links, race, playerKeys)) {
    if (excludedLinks.has(group.key) || [...group.pulseIds].some((id) => excludedToons.has(id))
      || [...group.characterIds].some((id) => excludedIds.has(id))) continue;
    let item = byKey.get(group.key) || [...group.pulseIds].map((id) => byToon.get(id)).find(Boolean);
    if (!item) {
      item = { group, owned: false, database: [] };
      merged.push(item);
    }
    item.database.push(...group.docs.flatMap((doc) => doc.samples));
  }
  return merged;
}

/**
 * @param {LooseRecord[]} targetGames
 * @param {LooseRecord[]} candidateGames
 * @param {RaceCode|null} targetFacingRace
 * @returns {LooseRecord|null}
 */
function scoreCandidate(targetGames, candidateGames, targetFacingRace) {
  return candidateScorer(targetGames, targetFacingRace)(candidateGames);
}

/** Prepare one target for the entire shortlist. Never share a candidate's
 * replay deduplication keys or evidence with another candidate.
 * @param {LooseRecord[]} games @param {RaceCode|null} targetFacingRace */
function candidateScorer(games, targetFacingRace) {
  const race = games.map(g => canonicalRace(g.opponent?.race)).find(Boolean);
  const sameRace = (/** @type {LooseRecord} */ game) => !race || canonicalRace(game.opponent?.race) === race;
  const seen = new Set();
  const targetGames = distinctGames(games.filter(sameRace), seen);
  const target = { targetGames, targetFacingRace, behavior: prepareBehavior(targetGames), layout: {},
    builds: buildSample(targetGames, targetFacingRace) };
  return (/** @type {LooseRecord[]} */ candidates) => scorePreparedCandidate(target,
    distinctGames(candidates.filter(sameRace), new Set(seen)));
}

/** @param {{targetGames:LooseRecord[],targetFacingRace:RaceCode|null,
 * behavior:ReturnType<typeof prepareBehavior>,layout:import("./opponentLayoutRanking").LayoutCache,
 * builds:ReturnType<typeof buildSample>}} target
 * @param {LooseRecord[]} candidateGames @returns {LooseRecord|null} */
function scorePreparedCandidate(target, candidateGames) {
  const { targetGames, targetFacingRace, behavior, layout, builds } = target;
  const buildOrders = builds.games.length ? buildOrderComponent(builds, buildSample(candidateGames, targetFacingRace)) : null;
  const controlGroups = controlGroupComponent(targetGames, candidateGames, behavior);
  const actions = actionComponent(targetGames, candidateGames, behavior);
  /** @type {Record<string, LooseRecord|null>} */
  const components = { buildOrders, controlGroups, actions };
  const fit = combineComponents(components);
  if (!fit) return null;
  const { patternMatch, rankScore, coverage } = fit;
  /** @type {ComponentSample[]} */
  const componentSamples = Object.entries(components).flatMap(
    ([key, component]) => component
      ? [{
          weight: COMPONENT_WEIGHTS[key],
          target: component.targetSamples || 0,
          candidate: component.candidateSamples || 0,
          quality: finiteOr(component.reliability, 1),
        }]
      : [],
  );
  const targetSamples = Math.max(0, ...componentSamples.map((row) => row.target));
  const candidateSamples = Math.max(
    0,
    ...componentSamples.map((row) => row.candidate),
  );
  const reliability = evidenceReliability(componentSamples, coverage);
  return {
    patternMatch: round4(patternMatch),
    baseRankScore: round6(rankScore),
    rankScore: round6(layoutRank(round6(rankScore), round4(patternMatch), controlGroups, actions, targetGames, candidateGames, layout)),
    confidence: confidenceBand({
      targetSamples,
      candidateSamples,
      coverage,
      patternMatch,
      componentSamples,
    }),
    evidenceQuality: round4(reliability),
    sample: {
      targetGames: targetGames.length,
      candidateGames: candidateGames.length,
      targetEvidenceGames: targetSamples,
      candidateEvidenceGames: candidateSamples,
    },
    evidence: {
      buildOrders,
      controlGroups,
      actions,
      coverage: round4(coverage),
    },
    caveats: [...candidateCaveats(buildOrders, controlGroups, targetSamples, actions),
      ...(candidateSamples <= 1 ? ["single_candidate_replay"] : []),
      ...(hasIncompatibleLegacySteals(targetGames, candidateGames) ? ["legacy_steal_events_reprocess"] : [])],
  };
}

/**
 * Preserve a pure fit score for the evidence view. A near-perfect match on
 * a single family (e.g. one common opening) should never displace a close
 * multi-family match. Depth primarily affects confidence, so a veteran with
 * hundreds of games has no built-in advantage over a newer opponent.
 * @param {Record<string, LooseRecord|null>} components
 */
function combineComponents(components) {
  let fit = 0;
  let quality = 0;
  let coverage = 0;
  let total = 0;
  for (const [key, component] of Object.entries(components)) {
    if (!component || !Number.isFinite(component.score)) continue;
    const measured = clamp01(component.reliability);
    const weight = COMPONENT_WEIGHTS[key] * (key === "buildOrders" ? measured : 1);
    coverage += COVERAGE_WEIGHTS[key];
    fit += component.score * weight;
    quality += measured * weight;
    total += weight;
  }
  if (!total) return null;
  const patternMatch = clamp01(fit / total);
  const { controlGroups, actions } = components;
  const breadth = controlGroups && actions ? 1 : controlGroups ? 0.73 : actions ? 0.55 : 0.32;
  const rankScore = patternMatch * breadth * (0.9 + 0.1 * quality / total);
  return { patternMatch, rankScore, coverage: clamp01(coverage) };
}

/** Parse each replay's build once. The cap applies to timing prototypes,
 * while every eligible game still counts toward label and sample coverage.
 * @param {LooseRecord[]} rows @param {RaceCode|null} facingRace */
function buildSample(rows, facingRace) {
  const games = [], milestones = [];
  if (facingRace) for (const game of rows) {
    if (canonicalRace(game.myRace) !== facingRace) continue;
    const steps = validMilestones(game.opponent?.playSignature?.build?.milestones);
    if (!steps.length && !validBehaviorLabel(behaviorStrategy(game)) && !validBehaviorLabel(game.opponent?.opening)) continue;
    games.push(game);
    if (steps.length && milestones.length < MILESTONE_GAME_SAMPLE_LIMIT) milestones.push(steps);
  }
  return { games, milestones };
}

/** @param {ReturnType<typeof buildSample>} left @param {ReturnType<typeof buildSample>} right
 * @returns {LooseRecord|null} */
function buildOrderComponent(left, right) {
  const { games: target, milestones: targetMilestones } = left;
  const { games: candidate, milestones: candidateMilestones } = right;
  if (!target.length || !candidate.length) return null;

  const strategy = distributionOverlap(
    target.map(behaviorStrategy),
    candidate.map(behaviorStrategy),
  );
  const opening = distributionOverlap(
    target.map((game) => game?.opponent?.opening),
    candidate.map((game) => game?.opponent?.opening),
  );
  const milestones = targetMilestones.length > 0 && candidateMilestones.length > 0
    ? prototypeSetSimilarity(targetMilestones, candidateMilestones)
    : null;

  /** @type {{value: number|null, weight: number}[]} */
  const measures = [
    { value: milestones, weight: 0.55 },
    { value: strategy, weight: 0.30 },
    { value: opening, weight: 0.15 },
  ].filter(
    (item) => typeof item.value === "number" && Number.isFinite(item.value),
  );
  if (measures.length === 0) return null;
  const denominator = measures.reduce((sum, item) => sum + item.weight, 0);
  const rawScore = measures.reduce(
    (sum, item) => sum + finiteOr(item.value, 0) * item.weight,
    0,
  ) / denominator;
  // A shared category is common across many players; it cannot represent a
  // perfect behavioral fingerprint. Retain it as weak scouting evidence.
  const detailLevel = milestones === null ? "labels_only" : "timed_milestones";
  const score = milestones === null ? Math.min(0.55, rawScore * 0.55) : rawScore;
  const milestoneDepth = Math.min(
    mean(targetMilestones.map((rows) => rows.length)),
    mean(candidateMilestones.map((rows) => rows.length)),
  );
  const reliability = milestones === null ? 0.15 :
    (0.35 + 0.65 * Math.min(1, milestoneDepth / 8)) * Math.sqrt(
      Math.min(targetMilestones.length / target.length, candidateMilestones.length / candidate.length),
    );
  const sharedBuilds = sharedLabels(
    target.map(behaviorStrategy),
    candidate.map(behaviorStrategy),
    3,
  );
  const sharedMilestones = milestoneHighlights(
    targetMilestones,
    candidateMilestones,
    4,
  );
  const highlights = [];
  if (sharedBuilds.length > 0) {
    highlights.push(
      `${sharedBuilds.length === 1 ? "Shared build" : "Shared builds"}: ${sharedBuilds.join(", ")}`,
    );
  }
  for (const row of sharedMilestones.slice(0, 2)) {
    highlights.push(`${row.name} timing within ${row.deltaSec}s`);
  }
  return {
    score: round4(clamp01(score)),
    detailLevel,
    reliability: round4(reliability),
    targetSamples: target.length,
    candidateSamples: candidate.length,
    milestoneSamples: {
      target: targetMilestones.length,
      candidate: candidateMilestones.length,
    },
    sharedBuilds,
    sharedMilestones,
    highlights,
  };
}

/**
 * @param {LooseRecord} game
 * @returns {boolean}
 */
function gameHasBuildEvidence(game) {
  return Boolean(
    validBehaviorLabel(behaviorStrategy(game))
    || validBehaviorLabel(game?.opponent?.opening)
    || validMilestones(game?.opponent?.playSignature?.build?.milestones).length,
  );
}

/**
 * @param {unknown} rows
 * @returns {Milestone[]}
 */
function validMilestones(rows) {
  if (!Array.isArray(rows)) return [];
  /** @type {Milestone[]} */
  const out = [];
  for (const row of rows.slice(0, 18)) {
    const name = cleanString(row?.name);
    const atSec = finiteNumber(row?.atSec);
    if (!name || atSec === null || atSec <= 0 || atSec > 600) continue;
    // Older agents filled all 18 entries with frame-zero reward and beacon
    // upgrades. These are race defaults or cosmetics, never build choices.
    const key = canonicalBuildMilestone(name, atSec);
    if (!key) continue;
    out.push({ name, key, atSec });
  }
  return out;
}

/**
 * @param {MilestoneSet[]} left
 * @param {MilestoneSet[]} right
 * @returns {number}
 */
function prototypeSetSimilarity(left, right) {
  /**
   * @param {MilestoneSet[]} source
   * @param {MilestoneSet[]} candidates
   * @returns {number}
   */
  const directional = (source, candidates) => {
    /** @type {number[]} */
    const scores = [];
    for (const prototype of source) {
      const matches = candidates
        .map((candidate) => milestoneSequenceSimilarity(prototype, candidate))
        .sort((a, b) => b - a)
        .slice(0, Math.min(3, candidates.length));
      if (matches.length > 0) scores.push(mean(matches));
    }
    return scores.length > 0 ? mean(scores) : 0;
  };
  return clamp01((directional(left, right) + directional(right, left)) / 2);
}

/**
 * @param {MilestoneSet} left
 * @param {MilestoneSet} right
 * @returns {number}
 */
function milestoneSequenceSimilarity(left, right) {
  if (!left.length || !right.length) return 0;
  const used = new Set();
  let matched = 0;
  for (const a of left) {
    let bestIndex = -1;
    let best = 0;
    for (let index = 0; index < right.length; index += 1) {
      if (used.has(index) || right[index].key !== a.key) continue;
      const delta = Math.abs(a.atSec - right[index].atSec);
      const similarity = Math.exp(-0.5 * Math.pow(delta / 35, 2));
      if (similarity > best) {
        best = similarity;
        bestIndex = index;
      }
    }
    if (bestIndex >= 0) {
      used.add(bestIndex);
      matched += milestoneWeight(a.key) * best;
    }
  }
  const leftWeight = left.reduce((sum, row) => sum + milestoneWeight(row.key), 0);
  const rightWeight = right.reduce((sum, row) => sum + milestoneWeight(row.key), 0);
  return clamp01((2 * matched) / Math.max(1e-9, leftWeight + rightWeight));
}

/**
 * @param {MilestoneSet[]} targetSets
 * @param {MilestoneSet[]} candidateSets
 * @param {number} limit
 * @returns {Array<{name: string, deltaSec: number}>}
 */
function milestoneHighlights(targetSets, candidateSets, limit) {
  // Compare stable mean timings per milestone instead of searching every
  // replay-pair combination. Besides being much cheaper, this avoids calling
  // one coincidental pair a highlight when the player's usual timing differs.
  /**
   * @param {MilestoneSet[]} sets
   * @returns {Map<string, {name: string, totalSec: number, count: number}>}
   */
  const summarize = (sets) => {
    /** @type {Map<string, {name: string, totalSec: number, count: number}>} */
    const byKey = new Map();
    for (const rows of sets) {
      for (const row of rows) {
        const prior = byKey.get(row.key) || {
          name: row.name,
          totalSec: 0,
          count: 0,
        };
        prior.totalSec += row.atSec;
        prior.count += 1;
        byKey.set(row.key, prior);
      }
    }
    return byKey;
  };
  const target = summarize(targetSets);
  const candidate = summarize(candidateSets);
  /** @type {Array<{name: string, deltaSec: number}>} */
  const shared = [];
  for (const [key, left] of target) {
    const right = candidate.get(key);
    if (!right) continue;
    shared.push({
      name: left.name,
      deltaSec: Math.round(Math.abs(
        left.totalSec / left.count - right.totalSec / right.count,
      )),
    });
  }
  return shared
    .sort((a, b) => a.deltaSec - b.deltaSec || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/**
 * @param {unknown[]} left
 * @param {unknown[]} right
 * @returns {number|null}
 */
function distributionOverlap(left, right) {
  const a = frequencyMap(left);
  const b = frequencyMap(right);
  if (a.total === 0 || b.total === 0) return null;
  const keys = new Set([...a.counts.keys(), ...b.counts.keys()]);
  let overlap = 0;
  for (const key of keys) {
    overlap += Math.min(
      (a.counts.get(key) || 0) / a.total,
      (b.counts.get(key) || 0) / b.total,
    );
  }
  return clamp01(overlap);
}

/**
 * @param {unknown[]} values
 * @returns {{counts: Map<string, number>, total: number}}
 */
function frequencyMap(values) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  let total = 0;
  for (const value of values) {
    const label = validBehaviorLabel(value);
    if (!label) continue;
    const key = label.toLocaleLowerCase("en-US");
    counts.set(key, (counts.get(key) || 0) + 1);
    total += 1;
  }
  return { counts, total };
}

/**
 * @param {unknown[]} left
 * @param {unknown[]} right
 * @param {number} limit
 * @returns {string[]}
 */
function sharedLabels(left, right, limit) {
  /** @type {Map<string, string>} */
  const a = new Map();
  for (const raw of left) {
    const label = validBehaviorLabel(raw);
    if (label) a.set(label.toLocaleLowerCase("en-US"), label);
  }
  const b = new Set(
    right
      .map(validBehaviorLabel)
      .filter((label) => label !== null)
      .map((label) => label.toLocaleLowerCase("en-US")),
  );
  return [...a.entries()]
    .filter(([key]) => b.has(key))
    .map(([, label]) => label)
    .sort((x, y) => x.localeCompare(y))
    .slice(0, limit);
}

/**
 * @param {number[]} left
 * @param {number[]} right
 * @returns {number|null}
 */
function jsSimilarity(left, right) {
  const sumLeft = left.reduce((sum, value) => sum + Math.max(0, value), 0);
  const sumRight = right.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (sumLeft <= 0 || sumRight <= 0) return null;
  let divergence = 0;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const p = Math.max(0, left[index] || 0) / sumLeft;
    const q = Math.max(0, right[index] || 0) / sumRight;
    const m = (p + q) / 2;
    if (p > 0) divergence += 0.5 * p * Math.log(p / m);
    if (q > 0) divergence += 0.5 * q * Math.log(q / m);
  }
  return clamp01(1 - divergence / Math.log(2));
}

/**
 * @param {LooseRecord[]} candidates
 * @param {EvidenceSummary} targetEvidence
 * @returns {{unknownLikelihood: number}}
 */
function attachOpenSetLikelihoods(candidates, targetEvidence) {
  const targetCoverage =
    (targetEvidence.buildGames > 0 ? COMPONENT_WEIGHTS.buildOrders : 0)
    + (targetEvidence.controlGroupGames > 0 ? COMPONENT_WEIGHTS.controlGroups : 0)
    + (targetEvidence.actionGames > 0 ? COMPONENT_WEIGHTS.actions : 0);
  const targetReliability = (
    COMPONENT_WEIGHTS.buildOrders
      * Math.sqrt(Math.min(targetEvidence.buildGames, 5) / 5)
    + COMPONENT_WEIGHTS.controlGroups
      * Math.sqrt(Math.min(targetEvidence.controlGroupGames, 5) / 5)
    + COMPONENT_WEIGHTS.actions
      * Math.sqrt(Math.min(targetEvidence.actionGames, 5) / 5)
  ) * (0.55 + 0.45 * targetCoverage);
  // Candidate hypotheses share a fixed total prior. Adding hundreds of weak
  // lookalikes must not make the unknown-player hypothesis disappear.
  const unknownLogit = 1.1 + 1.4 * (1 - clamp01(targetReliability))
    + Math.log(Math.max(1, candidates.length));
  const logits = candidates.map(
    (candidate) => 12 * (finiteOr(candidate.gameplayRank ?? candidate.rankScore, 0.5) - 0.5)
      * Math.sqrt(clamp01(candidate.evidenceQuality)),
  );
  logits.push(unknownLogit);
  const max = Math.max(...logits);
  const weights = logits.map((value) => Math.exp(value - max));
  const denominator = weights.reduce((sum, value) => sum + value, 0);
  for (let index = 0; index < candidates.length; index += 1) {
    candidates[index].likelihood = weights[index] / denominator;
  }
  return {
    unknownLikelihood: round4(weights[weights.length - 1] / denominator),
  };
}

/**
 * @param {ComponentSample[]} componentSamples
 * @param {number} coverage
 * @returns {number}
 */
function evidenceReliability(componentSamples, coverage) {
  let sampleQuality = 0;
  for (const row of componentSamples) {
    const target = Math.min(Math.max(0, row.target), 5) / 5;
    const candidate = Math.min(Math.max(0, row.candidate), 8) / 8;
    sampleQuality += row.weight * Math.sqrt(target * candidate) * clamp01(row.quality ?? 1);
  }
  return clamp01(sampleQuality * (0.55 + 0.45 * coverage));
}

/**
 * @param {{
 *   targetSamples: number,
 *   candidateSamples: number,
 *   coverage: number,
 *   patternMatch: number,
 *   componentSamples: ComponentSample[],
 * }} input
 * @returns {'low'|'medium'|'high'}
 */
function confidenceBand({
  targetSamples,
  candidateSamples,
  coverage,
  patternMatch,
  componentSamples,
}) {
  const mechanics = componentSamples.filter((row) => row.weight !== COMPONENT_WEIGHTS.buildOrders);
  const everyComponentDeep = mechanics.length === 2 && mechanics.every(
    (row) => row.target >= 4 && row.candidate >= 5 && finiteOr(row.quality, 1) >= 0.65,
  );
  if (
    everyComponentDeep
    && patternMatch >= 0.78
  ) return "high";
  const reliability = evidenceReliability(componentSamples, coverage);
  if (
    mechanics.length === 2
    && targetSamples >= 2
    && candidateSamples >= 3
    && reliability >= 0.28
  ) {
    return "medium";
  }
  return "low";
}

/**
 * @param {LooseRecord|null} buildOrders
 * @param {LooseRecord|null} controlGroups
 * @param {number} targetSamples
 * @param {LooseRecord|null} actions
 * @returns {string[]}
 */
function candidateCaveats(buildOrders, controlGroups, targetSamples, actions) {
  /** @type {string[]} */
  const caveats = [];
  if (!controlGroups && buildOrders && !actions) {
    caveats.push("build_only_reprocess_for_control_groups");
  }
  if (!buildOrders && controlGroups && !actions) caveats.push("control_groups_only_no_build_match");
  if (buildOrders?.detailLevel === "labels_only") caveats.push("labels_only_build_evidence");
  if (controlGroups && (!controlGroups.advancedSamples?.target || !controlGroups.advancedSamples?.candidate)) {
    caveats.push("legacy_control_group_signature");
  }
  if (controlGroups && (controlGroups.targetEvents / controlGroups.targetSamples < 80
    || controlGroups.candidateEvents / controlGroups.candidateSamples < 80)) caveats.push("sparse_control_group_events");
  if (actions && (actions.targetEvents / actions.targetSamples < 200
    || actions.candidateEvents / actions.candidateSamples < 200)) caveats.push("sparse_action_events");
  if (controlGroups || actions) {
    const values = new Map([...(controlGroups?.dimensions || []), ...(actions?.dimensions || [])]
      .filter((d) => d.score !== null).map((d) => [d.key, d.score]));
    // Distinguish genuine disagreements from a missing family, a short
    // observation or a single change of build.
    if (!values.has("slot_recall_intervals") || !values.has("action_intervals")
      || !values.has("phase_0") || !values.has("action_phase_0")) caveats.push("partial_mechanics");
    const conflicts = [
      values.get("slot_recall_intervals") < 0.50,
      values.get("opening_group_sequence") < 0.15,
      values.get("rapid_intervals") < 0.76 || values.get("action_intervals") < 0.78,
      values.get("camera_saved_slots") < 0.25 && values.get("screen_rate") < 0.55,
      values.get("flow") < 0.68,
    ];
    if (conflicts.filter(Boolean).length >= 2) caveats.push("conflicting_habits");
  }
  if ([controlGroups, actions].some((component) => component &&
    [component.consistency?.target, component.consistency?.candidate].some((v) => typeof v === "number" && v < 0.5))) {
    caveats.push("inconsistent_behavior");
  }
  if (targetSamples <= 1) caveats.push("single_target_replay");
  return caveats;
}

const ALIAS_EXCLUSIONS = new Set([
  "partial_mechanics", "sparse_control_group_events", "sparse_action_events",
  "legacy_control_group_signature", "legacy_steal_events_reprocess", "conflicting_habits", "inconsistent_behavior",
]);

/** Only return a consecutive group of close, independently supported matches.
 * A named search must have the database comparison and repeated membership
 * of a unit or building type on the same slot, beyond similar recall counts.
 * @param {LooseRecord[]} scored @param {number} limit */
function possibleAliases(scored, limit) {
  const best = scored[0];
  if (!best || best.shortOpening || best.routinePriority || scored.some(row => row.evidence.assignmentTiming)) return [];
  const visible = [];
  for (const row of scored.slice(0, limit)) {
    const { controlGroups, actions } = row.evidence;
    if (row.recentRank == null || row.rankScore < 0.60 || best.rankScore - row.rankScore > 0.05
      || row.patternMatch < 0.80 || row.caveats.some((/** @type {string} */ key) => ALIAS_EXCLUSIONS.has(key))
      || !controlGroups || !actions || controlGroups.score < 0.75 || actions.score < 0.85
      || Math.min(controlGroups.targetSamples, actions.targetSamples) < 2
      || Math.min(controlGroups.candidateSamples, actions.candidateSamples) < 4
      || !controlGroups.layoutHabits?.rows.some((/** @type {LooseRecord} */ unit) =>
        unit.slots.some((/** @type {LooseRecord} */ slot) => slot.targetGames >= 2 && slot.candidateGames >= 2))) break;
    visible.push(row);
  }
  return visible;
}

/** @param {LooseRecord[]} candidates @param {boolean} truncated @returns {LooseRecord} */
function assessCandidates(candidates, truncated) {
  if (candidates.some(row => row.evidence?.assignmentTiming)) {
    for (const row of candidates) row.confidence = "low";
    return { status: "ambiguous", gap: null,
      reason: "The timing of three group assignments and the camera save order match. Verify the player with more games." };
  }
  if (candidates[0]?.routinePriority) {
    for (const row of candidates) row.confidence = "low";
    return { status: "ambiguous", gap: null,
      reason: "A repeated control-group routine and the overall similarity score favor different players." };
  }
  if (candidates[0]?.shortOpening) {
    for (const row of candidates) row.confidence = "low";
    return { status: "insufficient", gap: null,
      reason: "Only a short opening is available. The comparison can suggest candidates but needs more play for a lead." };
  }
  if (candidates[0]?.recentRank != null) {
    const best = candidates[0], second = candidates[1];
    const gap = second ? round6(best.rankScore - second.rankScore) : null;
    // Require separation on mechanics before routine and style adjustments.
    const baseline = (best.mechanicsRank ?? best.gameplayRank ?? best.rankScore) - (best.routineBonus || 0);
    const contested = candidates.slice(1).some(row =>
      round6(baseline - ((row.mechanicsRank ?? row.gameplayRank ?? row.rankScore) - (row.routineBonus || 0)))
        < (best.confidence === "low" ? 0.07 : 0.05));
    // Full-history similarity determines rank. A lead additionally needs
    // independent agreement from the recent-game evidence checks.
    /** @type {LooseRecord[]} */
    const recent = candidates.map(row => ({ ...row, rankScore: row.recentRank, recentRank: undefined,
      caveats: [...row.caveats], original: row })).sort(candidateSort);
    const check = assessCandidates(recent, truncated);
    const uncertain = contested || (gap !== null && gap < (best.confidence === "low" ? 0.07 : 0.05))
      || recent[0].original !== best;
    for (const row of recent) {
      row.original.caveats = row.caveats;
      if (uncertain && !row.caveats.includes("ambiguous_candidates")) row.caveats.push("ambiguous_candidates");
      row.original.confidence = uncertain && row.original.confidence === "high" ? "medium" : row.confidence;
    }
    if (uncertain) return { status: "ambiguous", gap, reason: recent[0].original === best
      ? "Several players have similar fingerprints. There is too little separation to identify one."
      : "The full fingerprint and the recent replay comparison favor different players." };
    return { ...check, gap };
  }
  const result = assessOrder(candidates, truncated);
  if (result.status !== "lead" || !candidates.some(c => c.baseRankScore != null && c.baseRankScore !== c.rankScore)) {
    return result;
  }
  // A change in order may suggest a closer profile, but it cannot turn a
  // weak or disputed comparison into a lead. Check the unadjusted order too.
  /** @type {LooseRecord[]} */
  const original = candidates.map(row => ({
    ...row, rankScore: row.baseRankScore ?? row.rankScore, caveats: [...row.caveats], source: row,
  })).sort(candidateSort);
  const check = original[0].source === candidates[0]
    ? assessOrder(original, truncated)
    : { status: "ambiguous", reason: "The closest player changes when group layout and timing are considered." };
  if (check.status === "lead") return result;
  if (check.status === "ambiguous") {
    for (const row of candidates) {
      row.caveats.push("ambiguous_candidates");
      if (row.confidence === "high") row.confidence = "medium";
    }
  }
  return { ...check, gap: result.gap };
}

/** @param {LooseRecord[]} candidates @param {boolean} truncated @returns {LooseRecord} */
function assessOrder(candidates, truncated) {
  const best = candidates[0];
  const next = candidates[1];
  const gap = next ? round6(best.rankScore - next.rankScore) : null;
  const sparse = best?.confidence === "low";
  // A high combined score can hide two different players winning the two
  // mechanical comparisons. Check every credible rival, even beyond the
  // visible five. Avoid a veto by a nearly empty trace or a legacy summary.
  const contested = Boolean(best?.evidence?.controlGroups && best.evidence.actions
    && candidates.slice(1).some((rival) => {
      const { controlGroups, actions } = rival.evidence || {};
      if (!controlGroups || !actions || rival.caveats.includes("partial_mechanics")
        || rival.caveats.includes("sparse_control_group_events") || rival.caveats.includes("sparse_action_events")) return false;
      return best.evidence.controlGroups.score - controlGroups.score < 0.03
        || best.evidence.actions.score - actions.score < 0.01;
    }));
  const ambiguous = contested || (gap !== null && gap < (sparse ? 0.07 : 0.05));
  for (const candidate of candidates) {
    if (ambiguous) candidate.caveats.push("ambiguous_candidates");
    if (truncated) candidate.caveats.push("limited_candidate_search");
    if ((ambiguous || truncated || candidate.caveats.includes("conflicting_habits")
      || candidate.caveats.includes("partial_mechanics")) && candidate.confidence === "high") candidate.confidence = "medium";
  }
  if (!best || best.patternMatch < 0.75 || best.rankScore < 0.72) {
    return { status: "insufficient", gap, reason: "The recent replay comparison is too weak to identify a single player." };
  }
  if (ambiguous) return { status: "ambiguous", gap, reason: contested
    ? "Another player matches at least one major habit nearly as well or better. Group use and replay actions need to point to the same player."
    : "Several players have similar habits. Their scores are too close to distinguish them reliably." };
  if (best.caveats.includes("conflicting_habits") || best.caveats.includes("inconsistent_behavior")) {
    return { status: "insufficient", gap, reason: "Important habits disagree or vary between games. More replays may clarify the pattern." };
  }
  const { controlGroups: controls, actions } = best.evidence || {};
  const supported = controls?.candidateSamples >= 3 && actions?.candidateSamples >= 3
    && controls.score >= 0.72 && actions.score >= 0.82 && !best.caveats.some((/** @type {string} */ key) =>
      ["partial_mechanics", "sparse_control_group_events", "sparse_action_events", "legacy_control_group_signature"].includes(key));
  // Low-confidence comparisons need a repeated profile and clear
  // alternatives. Site-wide barcodes also require repeated target evidence.
  const threshold = (sparse ? 0.82 : 0.79) + (truncated ? 0.025 : 0) + (gap === null ? 0.05 : 0);
  if (!supported || best.rankScore < threshold || best.evidenceQuality < (sparse ? 0.22 : 0.28)
    || (sparse && (gap === null || candidates.length < 3))) {
    return { status: "insufficient", gap, reason: "A lead needs consistent group and action patterns, several replays for the candidate and enough separation from other players." };
  }
  return { status: "lead", gap, reason: sparse
    ? "The replay habits stand out against a repeated profile. This lead is tentative because the sample is small."
    : "Group habits and replay actions agree across multiple games. The closest player is an unverified scouting lead." };
}

/**
 * @param {LooseRecord} a
 * @param {LooseRecord} b
 * @returns {number}
 */
function candidateSort(a, b) {
  return finiteOr(b.rankScore, 0) - finiteOr(a.rankScore, 0)
    || finiteOr(b.patternMatch, 0) - finiteOr(a.patternMatch, 0)
    || String(a.name || "").localeCompare(String(b.name || ""));
}

/**
 * @param {LooseRecord} doc
 * @returns {LooseRecord[]}
 */
function opponentIdentityClauses(doc) {
  /** @type {LooseRecord[]} */
  const clauses = [];
  const pulseId = cleanString(doc?.pulseId);
  const characterId = cleanString(doc?.pulseCharacterId);
  if (pulseId) clauses.push({ "opponent.pulseId": pulseId });
  if (characterId) clauses.push({ "opponent.pulseCharacterId": characterId });
  return clauses;
}

/**
 * @param {unknown} value
 * @returns {RaceCode|null}
 */
function canonicalRace(value) {
  const raw = cleanString(value);
  if (!raw) return null;
  if (!/^(?:p|protoss|t|terran|z|zerg)$/i.test(raw)) return null;
  const first = raw[0].toUpperCase();
  return first === "P" || first === "T" || first === "Z" ? first : null;
}

/**
 * @param {RaceCode} race
 * @returns {string[]}
 */
function raceVariants(race) {
  const name = RACE_NAMES[race];
  if (!name) return [];
  return [race, race.toLowerCase(), name, name.toUpperCase(), name.toLowerCase()];
}

/**
 * @param {CharacterLink|null|undefined} link
 * @returns {string|null}
 */
function linkGroupKey(link) {
  if (!link || typeof link !== "object") return null;
  const proId = cleanString(link.proId);
  if (proId) return `pro:${proId}`;
  const accountId = cleanString(link.accountId);
  return accountId ? `acct:${accountId}` : null;
}

/**
 * @param {unknown} value
 * @returns {string|null}
 */
function readableName(value) {
  const clean = cleanString(value);
  return clean && !isBarcodeLikeName(clean) ? clean : null;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isBarcodeLikeName(value) {
  const clean = cleanString(value);
  return Boolean(clean && /^[Il1i|ⅠΙＩｌｉ１｜]+$/u.test(clean));
}

/**
 * @param {string} key
 * @returns {number}
 */
function milestoneWeight(key) {
  if (/(pylon|supplydepot|overlord)$/.test(key)) return 0.65;
  if (
    /(core|lair|hive|spire|factory|starport|robotics|twilight|forge|armory|academy|bay|pit|den|shrine|archives|fleetbeacon|fusioncore|nexus|commandcenter|hatchery)/.test(key)
  ) return 1.35;
  return 1;
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function validMmr(value) {
  const number = finiteNumber(value);
  return number !== null && number > 0 && number <= 9999
    ? Math.round(number)
    : null;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function boundedCount(value) {
  const number = finiteNumber(value);
  return number === null ? 0 : Math.max(0, Math.min(99999, Math.round(number)));
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function finiteOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * @param {unknown} value
 * @returns {string|null}
 */
function cleanString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The classifier's strategy label for the opponent of ``game``.
 * @param {LooseRecord} game
 * @returns {string|null}
 */
function behaviorStrategy(game) {
  return opponentDetectorView(game).strategy;
}

/**
 * @param {unknown} value
 * @returns {string|null}
 */
function validBehaviorLabel(value) {
  const label = cleanString(value);
  if (!label) return null;
  if (/game too short/i.test(label)) return null;
  if (/unclassified/i.test(label)) return null;
  if (/^(?:unknown|unsorted|n\/?a|none)$/i.test(label)) return null;
  return label.replace(/\s+/g, " ");
}

/**
 * @param {Date|string|number|null|undefined} value
 * @returns {number}
 */
function dateValue(value) {
  const date = value instanceof Date ? value : new Date(value || 0);
  const time = date.getTime();
  return Number.isFinite(time) ? time : 0;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function clampResultLimit(value) {
  const parsed = Number.parseInt(String(value ?? DEFAULT_RESULT_LIMIT), 10);
  return Number.isFinite(parsed)
    ? Math.max(1, Math.min(MAX_RESULT_LIMIT, parsed))
    : DEFAULT_RESULT_LIMIT;
}

/**
 * @param {number[]} values
 * @returns {number}
 */
function mean(values) {
  return values.length > 0
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function clamp01(value) {
  return Math.max(0, Math.min(1, finiteOr(value, 0)));
}

/**
 * @param {number} value
 * @returns {number}
 */
function round4(value) {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * @param {number} value
 * @returns {number}
 */
function round6(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

module.exports = {
  OpponentIdentityMatcherService,
  raceVariants,
  identityEligibility,
  isBarcodeLikeName,
  scoreCandidate,
  candidateScorer,
  candidateSort,
  MIN_CREDIBLE_PATTERN_MATCH,
  assessCandidates,
  attachOpenSetLikelihoods,
  milestoneSequenceSimilarity,
  jsSimilarity,
};
