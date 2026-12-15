import { ChevronDown, CircleHelp } from "lucide-react";
import { formatDateTime } from "@/lib/i18n/format";
import type { OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";
import { apmGapLimit } from "./opponentFingerprintMetrics";

export function MethodologyDetails({
  response,
}: {
  response: OpponentIdentityCandidatesResponse;
}) {
  const replayContext = response.methodologyVersion === "behavior_match_v9";
  const timing = replayContext || response.methodologyVersion === "behavior_match_v8";
  const aliases = response.mode === "aliases";
  const quality = response.assessment?.matchQuality;
  const estimates = response.scope.community?.status === "searched" && (!quality || quality === "close");
  const routines = timing || response.methodologyVersion === "behavior_match_v7";
  const wholeHistory = routines || response.methodologyVersion === "behavior_match_v6";
  return (
    <details className="group rounded-xl border border-border bg-bg-elevated/25">
      <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-caption font-semibold text-text transition-colors hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
        <CircleHelp className="h-4 w-4 flex-none text-accent-cyan" aria-hidden />
        <span>{aliases ? "How alias comparison works" : "How identity matching works"}</span>
        <ChevronDown className="ml-auto h-4 w-4 flex-none text-text-dim transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-2 border-t border-border px-3 py-4 text-caption leading-relaxed text-text-muted sm:px-4">
        <p>
          The matcher compares control groups, camera hotkeys, commands and
          opening builds against players of the same race. It skips missing measurements.
        </p>
        {(response.target.signatureVersion ?? 1) >= 2 ? (
          <p>
            For each game with recalls, the matcher divides the recalls of each
            group by all recalls. It averages these shares across games and
            adds the smaller share from each pair of slots to measure overlap.
            Other comparisons include assignments, double taps, switching between
            groups and commands after recalls. Each habit gets less weight when
            fewer games on either side have that measurement.
          </p>
        ) : null}
        {(response.target.signatureVersion ?? 1) >= 3 ? (
          <p>
            Group membership compares units and buildings assigned to logical
            groups 0–9, including the same unit in multiple groups.
            The layout counts each unit type once per group per game. Times
            use the first recorded assignment of that type to that group
            in each game. A recall can’t tell us when a unit was assigned.
            Camera hotkeys save positions in bookmark slots 0–7. Replays record the
            slot, but the physical key is unknown. A return to a saved position
            is inferred from movement and cannot confirm a hotkey press.
          </p>
        ) : null}
        <p>
          APM measures whole-game actions per minute using the SC2 value or a replay estimate.
          Selections per minute also cover the whole game. The fingerprint estimates
          screens per minute from camera jumps of at least 10 map units.
          Screens, group action rates and orders cover up to the first 10 minutes.
          The table reports the median of each measurement across available games.
          Point and unit commands approximate clicks. Replays omit physical clicks,
          keystrokes and custom bindings.
        </p>
        {aliases ? <p>
          A suggestion needs at least two opponent games and four candidate games, with strong
          control-group and action similarities. Both accounts must assign the same unit or building type to
          the same group in at least two games each.
        </p> : null}
        {aliases ? <p>
          Pattern match measures gameplay similarity. The ranking also weighs evidence quality and
          coverage. Different people can share habits, especially in a single game. Names observed
          on this exact character appear separately and never affect the ranking.
        </p> : <p>
          <strong className="text-text">Pattern match</strong> measures behavioral similarity.
          A shared build label alone provides little identity evidence, and one
          replay cannot establish a consistent personal pattern.
          Ranking combines behavioral fit, measurement quality and coverage.
          The gap compares ranking scores.
          {estimates ? <> <strong className="text-text">Estimated likelihood</strong> divides
            the model’s weight among ranked candidates and a possible unknown player,
            taking evidence quality and replay counts into account.</> : null}
        </p>}
        {!aliases && quality ? <p>
          Up to five nearest profiles appear even when all scores are low. A close match
          needs a full-history score of at least 60/100, recent similarity of at least 75%,
          control-group similarity of at least 65% and action similarity of at least 80%.
          We only flag a likely missing account if every ranking score is below 50/100
          and every detailed comparison is below 75% recent similarity. Both judgments
          need control-group and action data from at least two barcode games. Mixed or
          limited evidence leaves the result inconclusive.
        </p> : null}
        {["behavior_match_v4", "behavior_match_v5"].includes(response.methodologyVersion) || wholeHistory ? (
          <>
            <p>
              For queued command share, divide commands flagged as queued by all commands in
              each game, including repeats and excluding retargets. Skip games with no commands.
              The detailed report compares the two median shares. A gap of 0 percentage points
              scores 100% similarity. Each additional 5.5 percentage points multiplies that similarity by about 0.37.
              {wholeHistory ? " The full-history ranking measures queued commands separately and also weighs other habits." : ""}
            </p>
            {wholeHistory ? null : <p>
              With full coverage, control groups start at 55% of the comparison, replay actions at 40% and matchup openings at 5%.
              Build labels alone carry less weight. The matcher adjusts for missing measurements.
            </p>}
          </>
        ) : null}
        {response.methodologyVersion === "behavior_match_v5" ? (
          <p>
            The final ranking also compares the order and timing of group assignments,
            unit and building types, camera saves and action rhythm. A lead requires
            the same player to qualify before and after this adjustment.
            Checking group changes in backups has no effect on the ranking.
          </p>
        ) : null}
        {timing ? <>
          {response.rankingSignals ? <p>
            The first pass uses gameplay mechanics, including APM, to select a shortlist from
            all eligible same-race profiles. The second pass refines only close matches on that
            shortlist, within two points on the ranking scale. It compares the timing of opening build milestones against
            the same opposing race, command choices and the hotkey preset category.
            Play style compares the share of commands, selection changes, camera moves and control-group
            actions separately in minutes 2–5 and 5–10. Each side needs at least 30 seconds
            and 30 actions in a phase for it to count. This measures how players divide
            their actions and cannot determine aggression or strategy.
            These percentages measure similarity and cannot confirm identity.
          </p> : null}
          {replayContext && !aliases && response.rankingSignals ? <p>
            Only when gameplay scores are close does the matcher compare replay dates
            and ladder MMR from the same region. Similar dates and ratings can add
            up to one point to the full-history score out of 100. Missing dates or
            MMR leave the score unchanged.
            The comparison uses monthly medians from when the barcode played.
            The bonus is strongest within 30 days and 100 MMR and falls to zero
            at 365 days or 500 MMR apart. A single rated barcode game gets half weight.
            The bonus does not count toward the 60-point threshold for a close match.
          </p> : null}
          <p>
            The matcher skips nearly idle games on either side. With current replay measurements,
            that means fewer than ten commands and selection changes combined, no control group
            activity and no camera saves. Short games with useful activity still count.
          </p>
          <p>
            The APM filter compares SC2-reported values separately from estimates based on replay events.
            Each source needs a positive APM and at least 120 seconds of observed actions for both players.
            The filter excludes a profile only when at least one source qualifies and the median APM
            differs by {apmGapLimit(response.apmGapLimit)} or more in either direction for every qualifying source.
            Missing or shorter observations never trigger this filter.
          </p>
          <p>
            Before narrowing the search, the matcher looks for one unit assigned to three groups
            within 1.2 seconds in the first minute. The group numbers can differ. The gaps shown in
            milliseconds must agree within one replay frame each. In those same games, the first
            camera saves must match in at least five positions and differ in at most one.
            A rare timing match can move a candidate into first place while the pattern score stays
            the same.{aliases ? " A timing match alone leaves the comparison uncertain." : " Live withholds a lead whenever this evidence appears."}
          </p>
        </> : null}
        {routines ? <>
          <p>
            Routines combine assignments, later group changes and camera saves observed together in a game.
            The matcher checks every eligible same-race profile. It compares how often each player repeats
            the routine and how closely the timings agree. Each measured profile counts once when estimating rarity.
          </p>
          <p>
            One matching routine can add up to 2 points to the full-history score. The strongest
            pair of non-overlapping routines can raise the total bonus to 6 points when either player
            repeats at least one routine. For example, camera saves can’t count as a second match
            if the first routine already includes them. The recent pattern match stays separate.
          </p>
          <p>
            A unique match for an opening and two changes
            repeated in at least two reference games can move a top-five candidate into first place.
            {aliases ? "The scores remain visible even when the order changes." : "When that happens the scores remain visible and Live withholds a lead."}
          </p>
        </> : null}
        {wholeHistory && response.scope.community?.targetGames != null ? (
          <p>
            The ranking compares assignment order and timing, unit and building types, camera
            saves and action rhythm. It combines saved group assignments with observed changes
            from full-game timelines where available. The layout shows the median first recorded
            assignment for each unit and group across timed games. Counts include untimed games too.
            Recent pattern match uses the detailed replay sample. A lead requires agreement
            between the full-history ranking and the recent replay comparison.
            Checking individual backup examples leaves the ranking unchanged.
          </p>
        ) : null}
        {response.scope.community?.status === "searched" ? (
          <p>
            The matcher screens all available same-race profiles in the SC2 Tools replay database.
            {wholeHistory ? " It compares the full available fingerprint history of every eligible profile. Additional replay reports can cover fewer profiles and games." : ""}
            {aliases ? " The screening step can include players with a single game." : " A player can appear after a single game."}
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
