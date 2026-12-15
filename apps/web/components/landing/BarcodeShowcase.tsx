import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ChevronDown, Fingerprint } from "lucide-react";
import { LinkButton } from "@/components/ui/Button";

// Frozen development benchmark. Keep both disputed links in the denominator.
// Only the expanded comparison used additional tournament games. See
// docs/barcode-identity-review.md for eligibility and the blind test protocol.
const TEST = { queries: 41, first: 35, topFive: 38, initialTopFive: 37, disputedMisses: 2 } as const;
const reviewed = TEST.queries - TEST.disputedMisses;

// Observed first five assignments in one matched Protoss pair, in replay
// order. Median seconds per account, rounded to tenths. No account IDs.
const OPENING = [
  ["Nexus", "buildings/nexus", 5, "2.3", "2.5"],
  ["Probe", "units/probe", 3, "14.5", "14.2"],
  ["Probe", "units/probe", 1, "14.8", "14.4"],
  ["Pylon", "buildings/pylon", 2, "22.6", "20.5"],
  ["Gateway", "buildings/gateway", 2, "41.5", "41.0"],
] as const;

function percent(count: number, total: number = TEST.queries) {
  return `${(100 * count / total).toFixed(1)}%`;
}

export function BarcodeShowcase() {
  return (
    <section id="barcode-matching" aria-labelledby="barcode-heading" className="mt-16 scroll-mt-24 md:mt-24">
      <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-12">
        <div className="min-w-0">
          <p className="hud-label flex items-center gap-2">
            <Fingerprint aria-hidden className="h-5 w-5 text-accent-cyan" />
            Barcode matching
          </p>
          <h2 id="barcode-heading" className="mt-3 text-balance font-display text-h2 font-bold leading-tight tracking-tight text-text md:text-[2.5rem]">
            Who’s behind the <span className="aurora-text">barcode?</span>
          </h2>
          <p className="mt-4 max-w-prose text-body-lg text-text-muted">
            Facing <bdi className="font-mono text-text">IlIlIlIl</bdi> again? SC2 Tools checks earlier
            names on that character, then compares control groups, camera bookmarks and action timing
            across all eligible same-race profiles in our replay database.
          </p>
          <p className="mt-5 text-body text-text">
            Open an opponent’s <strong>Identity</strong> tab to review up to five possible matches.
            You’ll see when the evidence is weak.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1">
            <LinkButton href="/app/opponents" prefetch={false} className="min-h-11"
              iconRight={<ArrowRight aria-hidden className="h-4 w-4" />}>
              Open Opponents
            </LinkButton>
            <Link href="/help/opponent-dossier#barcode" prefetch={false}
              className="inline-flex min-h-11 items-center rounded text-caption font-semibold text-link underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              How matching works
            </Link>
          </div>
        </div>
        <OpeningComparison />
      </div>
      <Benchmark />
    </section>
  );
}

function OpeningComparison() {
  return (
    <figure className="surface-sheen min-w-0 overflow-hidden rounded-2xl border border-line bg-bg-surface shadow-card">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-accent-cyan/5 px-4 py-4 sm:px-6">
        <span className="font-display text-h4 font-bold tracking-tight text-text">Same opening, two accounts</span>
        <span className="text-caption font-semibold text-accent-cyan">Protoss · 12 replays</span>
      </figcaption>
      <div className="px-3 sm:px-6">
        <table className="w-full text-left text-caption tabular-nums text-text">
          <caption className="sr-only">First five control-group assignments and median time into the game</caption>
          <thead className="text-micro font-medium text-text-muted sm:text-caption">
            <tr>
              <th scope="col" className="py-3">Assignment</th>
              <th scope="col" className="text-center">Group</th>
              <th scope="col" className="text-right">Barcode<span className="block font-normal">5 games</span></th>
              <th scope="col" className="text-right">Top match<span className="block font-normal">7 games</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line border-y border-line">
            {OPENING.map(([name, icon, slot, barcode, match]) => (
              <tr key={name + slot}>
                <th scope="row" className="py-2 font-medium">
                  <span className="flex items-center gap-1.5 sm:gap-3">
                    <Image src={`/icons/sc2/${icon}.png`} width={32} height={32} alt="" unoptimized
                      className="h-6 w-6 rounded-md bg-bg-elevated sm:h-8 sm:w-8" />
                    {name}
                  </span>
                </th>
                <td className="text-center">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-accent-cyan/30 bg-accent-cyan/10 font-mono font-semibold text-accent-cyan">{slot}</span>
                </td>
                <td className="text-right">{barcode}s</td>
                <td className="text-right">{match}s</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="py-4 text-caption leading-relaxed text-text-muted">
          In all 12 games, the Nexus went on group 5 within three seconds. The next four
          assignments followed the same order. Times are medians for each account.
        </p>
      </div>
    </figure>
  );
}

function Benchmark() {
  return (
    <div className="mt-8 border-y border-line py-5">
      <div className="grid items-center gap-5 md:grid-cols-2 md:gap-12">
        <div>
          <h3 className="font-display text-h4 font-bold tracking-tight text-text">How accurate was the shortlist?</h3>
          <p className="mt-1 text-caption leading-relaxed text-text-muted">
            We hid names in {TEST.queries} test searches using ladder and tournament replays.
            Each search included the expected account. A match is a scouting clue, never proof of identity.
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-3">
          {([["In the top five", TEST.topFive], ["Ranked first", TEST.first]] as const).map(([label, count]) => (
            <div key={label} className="border-l-2 border-accent-cyan/50 pl-3 sm:pl-5">
              <dt className="text-caption font-semibold text-text">{label}</dt>
              <dd className="mt-1 flex flex-wrap items-baseline gap-x-3 tabular-nums">
                <span className="font-display text-h2 font-bold leading-tight tracking-tight text-accent-cyan">{percent(count)}</span>
                <span className="text-caption text-text-muted">{count} of {TEST.queries}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <details className="group mt-2">
        <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded text-caption font-semibold text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
          How we tested barcode matching
          <ChevronDown aria-hidden className="h-4 w-4 group-open:rotate-180" />
        </summary>
        <div className="max-w-prose space-y-2 pb-2 text-caption leading-relaxed text-text-muted">
          <p>
            We started with 13,873 ladder replays and skipped one inactive case. We scored gameplay alone,
            then checked the ranking against a player roster. The expected account appeared in the top five
            in {TEST.initialTopFive} of {TEST.queries} searches ({percent(TEST.initialTopFive)}).
          </p>
          <p>
            Adding tournament replays to 17 reference profiles raised that count to {TEST.topFive}.
            The first-place count stayed at {TEST.first}. Some tournament games came after the barcode games.
          </p>
          <p>
            Two disputed roster links stayed in the count. We questioned them after reviewing the misses.
            Setting those two cases aside gives <strong className="text-text">{TEST.topFive} of {reviewed} in the top five ({percent(TEST.topFive, reviewed)})</strong>
            {" "}and {TEST.first} of {reviewed} in first place ({percent(TEST.first, reviewed)}).
          </p>
          <p>
            These are development tests. Results can vary on new players, especially when their other
            account is missing. When we removed the expected accounts from the original test, five searches still found
            a close resemblance. SC2 Tools never links accounts automatically from gameplay.
          </p>
        </div>
      </details>
    </div>
  );
}
