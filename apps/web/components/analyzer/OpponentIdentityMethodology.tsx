import { ChevronDown, CircleHelp } from "lucide-react";
import { formatDateTime } from "@/lib/i18n/format";
import type { OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";

export function MethodologyDetails({
  response,
}: {
  response: OpponentIdentityCandidatesResponse;
}) {
  return (
    <details className="group rounded-xl border border-border bg-bg-elevated/25">
      <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-caption font-semibold text-text transition-colors hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
        <CircleHelp className="h-4 w-4 flex-none text-accent-cyan" aria-hidden />
        <span>How identity matching works</span>
        <ChevronDown className="ml-auto h-4 w-4 flex-none text-text-dim transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-2 border-t border-border px-3 py-4 text-caption leading-relaxed text-text-muted sm:px-4">
        <p>
          The matcher compares classified opening sequences and their timings,
          plus logical control-group habits such as preferred slots, recall
          rhythm, and activity rate. The matcher skips missing measurements.
        </p>
        {(response.target.signatureVersion ?? 1) >= 2 ? (
          <p>
            Detailed replay evidence also compares how groups are assigned and
            recalled over the game, switching patterns, and recorded action habits.
            The evidence comparison shows which measurements were available on
            each side. Older replays may need reprocessing to add these details.
          </p>
        ) : null}
        {(response.target.signatureVersion ?? 1) >= 3 ? (
          <p>
            Group membership compares units and buildings assigned to logical
            groups 0–9, including the same unit in multiple groups. Comparisons
            from your own history can include opening examples from one replay
            per side. Game counts show how often a membership habit was observed.
            Camera evidence uses decoded bookmark slots 0–7. Returns to saved
            positions are inferred from camera movement and do not prove a
            camera hotkey was pressed.
          </p>
        ) : null}
        <p>
          APM measures whole-game actions per minute using the SC2 value or a replay estimate.
          SPM counts selections per minute. Large camera jumps are measured separately.
          The pace table reports medians over the games available for each measurement.
          Point and unit commands approximate click habits. Replays omit physical clicks,
          keystrokes, keyboard layout and custom bindings.
        </p>
        <p>
          <strong className="text-text">Pattern match</strong> is direct
          behavioral similarity. <strong className="text-text">Estimated
          likelihood</strong> divides the model’s weight among ranked candidates
          and a possible unknown player, taking evidence quality into account.
          A shared build label alone provides little identity evidence, and one
          replay cannot establish a consistent personal pattern.
          Ranking combines behavioral fit, measurement quality and coverage.
          The gap compares ranking scores. Replay counts affect evidence strength and likelihood.
        </p>
        {response.methodologyVersion === "behavior_match_v4" ? (
          <p>
            With full coverage, control groups start at 55% of the comparison, replay actions at 40% and matchup openings at 5%.
            Build labels alone carry less weight. The matcher adjusts for missing measurements.
          </p>
        ) : null}
        {response.scope.community?.status === "searched" ? (
          <p>
            The matcher screens all available same-race profiles in the SC2 Tools replay database and
            compares up to 64 of the closest profiles in detail. It uses up to 24 recent games per
            database character alongside your own history. A player can appear after a single game.
            Each measurement shows the size of its sample.
            Individual replay examples and uploader details are excluded from pooled comparisons.
            Public community pages have separate eligibility rules.
          </p>
        ) : null}
        <p className="text-micro text-text-dim">
          {response.scope.community?.status === "searched" ? "Your history and the replay database" : "Private replay history"}
          {" · "}Method {response.methodologyVersion}
          {response.generatedAt
            ? ` · Generated ${formatGeneratedAt(response.generatedAt)}`
            : ""}
        </p>
      </div>
    </details>
  );
}

function formatGeneratedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "recently";
  return formatDateTime(date);
}
