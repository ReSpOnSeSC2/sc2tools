import { RefreshCw, ShieldQuestion, Users } from "lucide-react";
import { Button, EmptyStatePanel } from "@/components/ui";
import { useFingerprintSubject } from "./FingerprintSubject";
import type { OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";
import { hasAssignmentTiming } from "./opponentFingerprintMetrics";

/** Old responses can include rankings from the caller's history while
 * the site-wide search failed. Those comparisons must not look complete. */
export function databaseIncomplete(data: OpponentIdentityCandidatesResponse) {
  if (data.scope.community?.status === "unavailable" || data.insufficiency?.code === "database_unavailable") return true;
  if (data.status !== "ready" && data.status !== "no_candidates") return false;
  const historyOnly = data.scope.source === "your_replay_history" && data.mode !== "aliases"
    && !data.assessment?.matchQuality && /^behavior_match_v[1-5]$/.test(data.methodologyVersion);
  return !historyOnly && data.scope.community?.status !== "searched";
}

/** Only the server decides if the closest scores are weak. Never infer a
 * missing account from a tie, an incomplete search, or a stale response. */
export function currentAssessment(
  response: OpponentIdentityCandidatesResponse, stale: boolean,
): OpponentIdentityCandidatesResponse["assessment"] {
  const { assessment, scope, candidates } = response;
  if (!assessment) return;
  if (stale) return { status: "insufficient", matchQuality: "inconclusive",
    reason: "These are earlier scores. A fresh comparison is needed to assess the match." };
  const pool = scope.community;
  if (assessment.matchQuality === "unlikely" && (assessment.status !== "insufficient" || response.mode === "aliases"
    || pool?.status !== "searched" || !(pool.compared > 0) || pool.openingSeconds != null
    || !((pool.targetGames ?? 0) >= 2)
    || hasAssignmentTiming(candidates))) {
    return { status: "insufficient", matchQuality: "inconclusive",
      reason: "The replay evidence is too limited to tell whether this player has another account here." };
  }
  if (assessment.matchQuality === "unlikely" && (response.target.nameHistoryIncomplete || response.target.otherNames?.length
    || response.target.associatedNames?.length || candidates.some(candidate => candidate.nameMatches?.length))) {
    return { ...assessment, reason: "The nearest profiles only weakly match this player’s replay habits. Name history is a separate clue." };
  }
  if (assessment.status === "lead" && pool?.status !== "searched") return;
  if (assessment.status === "lead" && hasAssignmentTiming(candidates)) {
    return { status: "insufficient", reason: "Opening assignment timing needs review." };
  }
  return assessment;
}

export function EmptyComparison({ response }: { response: OpponentIdentityCandidatesResponse }) {
  const { mode, insufficiency, status } = response;
  const aliases = mode === "aliases";
  const insufficient = status === "insufficient_data";
  const title = aliases
    ? insufficient ? "Too little evidence to compare aliases" : "No close alias matches"
    : insufficient ? "More replay evidence is needed" : "No credible same-race candidates yet";
  const fallback = insufficient
    ? "There isn’t enough comparable gameplay to draw a conclusion yet."
    : "No searched player has enough comparable replay evidence yet.";
  return (
    <EmptyStatePanel
      size="sm"
      icon={insufficient ? <ShieldQuestion className="h-5 w-5" aria-hidden /> : <Users className="h-5 w-5" aria-hidden />}
      title={title}
      description={insufficiency?.message || fallback}
    />
  );
}

export function CandidatesSkeleton() {
  const { aliases } = useFingerprintSubject();
  return (
    <div
      className="space-y-3"
      aria-busy="true"
      aria-label={aliases ? "Loading possible aliases" : "Loading possible identity matches"}
    >
      <div className="h-20 animate-pulse rounded-xl border border-border bg-bg-elevated/50" />
      {Array.from({ length: 3 }).map((_, index) => (
        <div
          key={index}
          className="grid animate-pulse gap-3 rounded-xl border border-border p-4 sm:grid-cols-3"
        >
          <div className="h-5 rounded bg-bg-elevated sm:col-span-1" />
          <div className="h-5 rounded bg-bg-elevated" />
          <div className="h-5 rounded bg-bg-elevated" />
        </div>
      ))}
    </div>
  );
}

export function LoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const { aliases } = useFingerprintSubject();
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-4 rounded-xl border border-danger/40 bg-danger/10 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p className="font-semibold text-text">
          {aliases ? "Couldn’t check possible aliases" : "Couldn't compare identity patterns"}
        </p>
        <p className="mt-1 text-caption text-text-muted">
          {message || "Try again in a moment."}
        </p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        onClick={onRetry}
        iconLeft={<RefreshCw className="h-4 w-4" aria-hidden />}
      >
        Try again
      </Button>
    </div>
  );
}
