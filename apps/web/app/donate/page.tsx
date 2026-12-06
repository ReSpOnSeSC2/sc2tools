import type { ReactNode } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Cloud,
  Database,
  ExternalLink,
  Globe,
  Heart,
  Server,
  ShieldCheck,
  Wallet,
  HelpCircle,
  Repeat,
  Tv,
} from "lucide-react";
import { CostBar } from "@/components/donate/CostBar";
import { CopyPaypalEmail } from "@/components/donate/CopyPaypalEmail";
import { CoverageMeter } from "@/components/donate/CoverageMeter";
import { SupporterWall } from "@/components/donate/SupporterWall";
import { recurringDonationUrl, type Coverage } from "@/lib/donationCoverage";
import { getDonationCoverage } from "@/lib/donationCoverageServer";
import { serializeJsonLd } from "@/lib/reviewJsonLd";
import { getSupporterWall } from "@/lib/supporterWallServer";
import { SUPPORTER_WALL_SETTINGS_HREF } from "@/lib/supporterWall";
import type { LucideIcon } from "lucide-react";
import { pageMetadata } from "@/lib/seo/pageMetadata";
import { Badge, Card, GlowHalo, Section } from "@/components/ui";
import { buttonClassName } from "@/components/ui/buttonStyles";
import {
  ATLAS_FLEX_STORAGE_LIMIT_GB,
  FIXED_MONTHLY_FALLBACK_USD,
  NON_MONGO_FIXED_MONTHLY_USD,
  VERCEL_PRO_MONTHLY_USAGE_CREDIT_USD,
  VERCEL_PRO_MONTHLY_USD,
  formatAtlasDiskBytes,
  formatBinaryStorageBytes,
  formatCostSnapshotTime,
  formatReplayCount,
  formatStorageBytes,
  formatUsd,
  getInfrastructureCosts,
  isAtlasFlex,
  monthlyCostSummary,
  type InfrastructureCosts,
} from "@/lib/infrastructureCosts";

export const metadata = pageMetadata({
  canonical: "/donate",
  title: "Donate",
  description:
    "SC2 Tools is free for everyone. If it's helping your ladder grind, you can chip in to cover the site’s hosting costs.",
});

const STREAMLABS_URL = "https://streamlabs.com/responsesc2/tip";
const PAYPAL_EMAIL = "jay1988stud@gmail.com";
const PAYPAL_URL = `https://www.paypal.com/donate/?business=${encodeURIComponent(
  PAYPAL_EMAIL,
)}&currency_code=USD`;

interface DonationChannel {
  id: string;
  name: string;
  href: string;
  blurb: string;
  detail: ReactNode;
  cta: string;
}

const CHANNELS: ReadonlyArray<DonationChannel> = [
  {
    id: "streamlabs",
    name: "Streamlabs Tip",
    href: STREAMLABS_URL,
    blurb:
      "Tip via the Streamlabs page used by my Twitch stream. Card or direct bank checkout — no Streamlabs account required.",
    detail: (
      <>
        Tips on stream get a shout-out live; off-stream tips get a thank-you
        DM the next time I&rsquo;m online.
      </>
    ),
    cta: "Tip on Streamlabs",
  },
  {
    id: "paypal",
    name: "PayPal",
    href: PAYPAL_URL,
    blurb:
      "PayPal donate flow with the SC2 Tools account pre-filled. Send any amount, no fees on personal payments.",
    detail: (
      <>
        Or send directly to{" "}
        <CopyPaypalEmail email={PAYPAL_EMAIL} />{" "}
        from your PayPal app.
      </>
    ),
    cta: "Open PayPal",
  },
];

const CHANNEL_ICONS: Record<string, LucideIcon> = { streamlabs: Tv, paypal: Wallet, monthly: Repeat };

export default async function DonatePage() {
  const [infrastructureCosts, wall] = await Promise.all([getInfrastructureCosts(), getSupporterWall()]);
  const summary = infrastructureCosts ? monthlyCostSummary(infrastructureCosts) : null;
  const coverage = await getDonationCoverage(summary?.totalUsd ?? FIXED_MONTHLY_FALLBACK_USD);
  const monthlyUrl = recurringDonationUrl(process.env.DONATIONS_RECURRING_URL);
  const channels = monthlyUrl ? [...CHANNELS, {
    id: "monthly", name: "Monthly support", href: monthlyUrl,
    blurb: "Set up a recurring contribution through the linked provider.",
    detail: "Manage your schedule or cancel from your account with the provider.",
    cta: "Give monthly",
  }] : CHANNELS;
  return (
    <div className="space-y-16 pb-4 md:space-y-24 md:pb-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(faqJsonLd(Boolean(monthlyUrl))) }} />
      <HeroBlock costs={infrastructureCosts} coverage={coverage} />
      <Section
        title="Ways to chip in"
        description="Every option goes to the same person. Pick whichever is easier."
        className="mx-auto max-w-5xl"
      >
        <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {channels.map((c) => (
            <li key={c.id} className="h-full">
              <DonationCard channel={c} />
            </li>
          ))}
        </ul>
      </Section>
      <SupporterWall wall={wall} />
      <CostBreakdown costs={infrastructureCosts} />
      <FaqBlock recurring={Boolean(monthlyUrl)} />
    </div>
  );
}

function HeroBlock({ costs, coverage }: { costs: InfrastructureCosts | null; coverage: Coverage | null }) {
  const summary = costs ? monthlyCostSummary(costs) : null;
  return (
    <section className="relative mx-auto max-w-3xl text-center">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
      >
        <GlowHalo color="cyan" position="center" size={70} opacity={0.6} />
      </div>
      <Badge
        variant="cyan"
        iconLeft={<Heart className="h-3.5 w-3.5" aria-hidden />}
      >
        Support SC2 Tools
      </Badge>
      <h1 className="mt-3 text-h1 font-bold tracking-tight md:text-display-lg">
        Running SC2 Tools costs about {formatUsd(summary?.totalUsd ?? FIXED_MONTHLY_FALLBACK_USD)} a month. Every feature stays free.
      </h1>
      <p className="mx-auto mt-4 max-w-2xl text-body-lg text-text-muted">
        Donations pay for the servers, database and storage.
      </p>
      {coverage ? (
        <div className="mx-auto mt-6 max-w-xl rounded-xl border border-line bg-bg-surface p-4 text-left shadow-hard">
          <CoverageMeter coverage={coverage} />
        </div>
      ) : null}
    </section>
  );
}

function DonationCard({ channel }: { channel: DonationChannel }) {
  return (
    <Card padded={false} className="h-full">
      <div className="flex h-full flex-col gap-4 p-5 md:p-6">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-accent-cyan/30 bg-accent-cyan/10 text-accent-cyan"
          >
            <ChannelIcon id={channel.id} />
          </span>
          <div>
            <h3 className="text-h4 font-semibold text-text">{channel.name}</h3>
          </div>
        </div>
        <p className="text-body text-text">{channel.blurb}</p>
        <p className="text-caption text-text-muted">{channel.detail}</p>
        <a
          href={channel.href}
          target="_blank"
          rel="noopener"
          className={buttonClassName({ variant: "primary", className: "mt-auto" })}
        >
          {channel.cta}
          <ExternalLink className="h-4 w-4" aria-hidden />
        </a>
      </div>
    </Card>
  );
}

interface CostLine {
  id: string;
  icon: LucideIcon;
  label: string;
  detail: string;
  /** Public list-price equivalent in USD/month. */
  approxMonthlyUsd: number;
  /** Fixed costs participate in the base monthly and annual totals. */
  includedInBase: boolean;
  /** Override the standard monthly-price rendering for included/variable rows. */
  priceLabel?: string;
  /** Optional supporting label below the primary price. */
  priceNote?: string;
  /** Set when billed annually so annual math follows the real billing period. */
  approxYearlyUsd?: number;
  /** Optional public pricing-page link so the figures are auditable. */
  pricingHref?: string;
}

const COST_LINES: ReadonlyArray<CostLine> = [
  {
    id: "render",
    icon: Server,
    label: "Render — API instance",
    detail:
      "One always-on instance runs the Express + Socket.io API, replay sync, parser jobs and live overlays. The Next.js website is hosted separately on Vercel.",
    approxMonthlyUsd: 7,
    includedInBase: true,
    pricingHref: "https://render.com/pricing",
  },
  {
    id: "mongo",
    icon: Database,
    label: "MongoDB Atlas — Flex",
    detail:
      "Atlas Flex holds accounts, searchable replay metadata, opponent histories and aggregates. It is billed hourly by usage, from $8 up to a $30 monthly cap, and includes up to 5 GB of data, daily backups and data transfer.",
    approxMonthlyUsd: 8,
    includedInBase: true,
    pricingHref: "https://www.mongodb.com/pricing",
  },
  {
    id: "domain",
    icon: Globe,
    label: "sc2tools.com domain",
    detail:
      "Annual .com registration so the project has a stable home. The actual renewal can vary by registrar.",
    approxMonthlyUsd: 1.25,
    includedInBase: true,
    approxYearlyUsd: 15,
  },
  {
    id: "r2",
    icon: Cloud,
    label: "Cloudflare R2 — private replay archive",
    detail:
      "Stores original .SC2Replay files and detailed analysis objects. Standard storage includes the first 10 GB each month, then costs $0.015 per GB-month; monthly operation allowances apply, and direct R2 egress is free.",
    approxMonthlyUsd: 0,
    includedInBase: false,
    pricingHref: "https://developers.cloudflare.com/r2/pricing/",
  },
  {
    id: "vercel",
    icon: Tv,
    label: "Vercel Pro — Next.js website",
    detail:
      "Hosts the frontend and edge delivery. Usage beyond the included credit can incur additional charges, which are excluded from the estimate.",
    approxMonthlyUsd: VERCEL_PRO_MONTHLY_USD,
    includedInBase: true,
    priceLabel: `${formatUsd(VERCEL_PRO_MONTHLY_USD)}/mo`,
    priceNote: `$${VERCEL_PRO_MONTHLY_USAGE_CREDIT_USD} monthly usage credit included`,
    pricingHref: "https://vercel.com/pricing",
  },
  {
    id: "clerk",
    icon: ShieldCheck,
    label: "Clerk — sign-in and accounts",
    detail:
      "Provides authentication. The Hobby allowance includes up to 50,000 monthly retained users per application.",
    approxMonthlyUsd: 0,
    includedInBase: false,
    priceLabel: "$0/mo",
    priceNote: "Hobby allowance",
    pricingHref: "https://clerk.com/pricing",
  },
];

function CostBreakdown({ costs }: { costs: InfrastructureCosts | null }) {
  const summary = costs ? monthlyCostSummary(costs) : null;
  const nonMongoFixedMonthlyUsd = summary
    ? summary.baseUsd - (summary.mode === "planning_fallback" ? summary.atlasUsd : 0)
    : NON_MONGO_FIXED_MONTHLY_USD;
  const atlasBilling = costs?.mongo.atlas.billing;
  const postedAtlasUsd =
    atlasBilling?.available && atlasBilling.postedCycleCents !== null
      ? atlasBilling.postedCycleCents / 100
      : null;
  const fixedMonthly = FIXED_MONTHLY_FALLBACK_USD;
  const displayedLines = costLines(costs, nonMongoFixedMonthlyUsd);
  return (
    <Section
      title="Where every penny goes"
      description="No ads and no investor money. Live provider measurements, posted charges and projected monthly costs are shown separately."
      className="mx-auto max-w-5xl"
    >
      <CostBar lines={displayedLines} />
      <Card padded={false}>
        <ul className="divide-y divide-border">
          {displayedLines.map((line) => (
            <CostRow key={line.id} line={line} />
          ))}
        </ul>
        <div className="grid gap-6 border-t border-border bg-bg-elevated/40 px-5 py-6 sm:grid-cols-2 md:px-6">
          <div className="space-y-1">
            <p className="text-caption font-semibold uppercase tracking-wider text-text-muted">
              {summary ? "Estimated monthly run rate" : "Planning baseline"}
            </p>
            <p className="text-h3 font-semibold tabular-nums text-text">
              ~
              {formatUsd(summary?.totalUsd ?? fixedMonthly)}
              <span className="ml-1 text-caption font-normal text-text-muted">
                /month
              </span>
            </p>
            <p className="text-caption text-text-dim">
              {summary?.mode === "atlas_projected"
                ? `${formatUsd(nonMongoFixedMonthlyUsd)} non-Mongo fixed + ${formatUsd(summary.atlasUsd)} projected Atlas + ${formatUsd(summary.r2Usd)} R2 estimate`
                : summary
                  ? `planning fallback + live R2 estimate: ${formatUsd(summary.baseUsd)} + ${formatUsd(summary.r2Usd)} R2`
                  : "Live usage temporarily unavailable"}
            </p>
          </div>
          <div className="space-y-1 sm:border-l sm:border-border sm:pl-6 sm:text-right">
            <p className="text-caption font-semibold uppercase tracking-wider text-text-muted">
              Atlas charges posted this cycle
            </p>
            <p className="text-h3 font-semibold tabular-nums text-text">
              {postedAtlasUsd === null
                ? "Unavailable"
                : formatUsd(postedAtlasUsd)}
            </p>
            <p className="text-caption text-text-dim">
              {postedAtlasUsd !== null && atlasBilling?.postedThrough
                ? `posted through ${formatCostSnapshotTime(atlasBilling.postedThrough)}`
                : "No zero-cost assumption shown"}
            </p>
          </div>
        </div>
      </Card>
      <details className="mt-7 max-w-3xl rounded-md border border-border p-4 text-caption leading-relaxed text-text-muted">
        <summary className="cursor-pointer text-body font-semibold text-text">How these numbers are measured</summary>
        <div className="mt-4 space-y-4">
        {costs ? (
          <>
            <p>
              Cloudflare&rsquo;s latest archive snapshot reports{" "}
              {formatStorageBytes(costs.archive.r2StoredBytes)} across{" "}
              {formatReplayCount(costs.archive.r2ObjectCount)} R2{" "}
              {costs.archive.r2ObjectCount === 1 ? "object" : "objects"},
              including {formatReplayCount(
                costs.archive.verifiedOriginalReplays,
              )} verified original{" "}
              {costs.archive.verifiedOriginalReplays === 1
                ? "replay"
                : "replays"}
              . Snapshot time:{" "}
              <time dateTime={costs.asOf}>
                {formatCostSnapshotTime(costs.asOf)}
              </time>
              {costs.stale
                ? ". This cached snapshot is currently marked stale and will refresh when provider analytics recover"
                : ""}
              .
            </p>
            <p>
              The R2 estimate combines a{" "}
              {formatUsd(costs.r2.estimatedCostUsd.storageRunRate)} monthly
              storage run-rate with {formatUsd(
                costs.r2.estimatedCostUsd.classAThisCycle,
              )} of Class A and {formatUsd(
                costs.r2.estimatedCostUsd.classBThisCycle,
              )} of Class B operations measured in the current cycle. R2
              storage is billed from average daily peaks in GB-months, and
              Cloudflare may round billable units. Its dashboard and invoice
              remain authoritative.
            </p>
            <MongoUsageDetails costs={costs} />
            {costs.r2.unknownRequests > 0 ? (
              <p>
                {formatReplayCount(costs.r2.unknownRequests)} current-cycle R2
                operations could not be classified and may not be reflected in
                the estimate.
              </p>
            ) : null}
          </>
        ) : (
          <p>
            Live archive usage is temporarily unavailable. The fixed{" "}
            {formatUsd(fixedMonthly)}/month base is still shown, but no replay
            storage amount, R2 cost or live combined total has been invented.
            Provider dashboards remain authoritative.
          </p>
        )}
        <p className="pt-1">
          This assumes Render&rsquo;s no-fee Hobby workspace. A Render Pro
          workspace is a separate $25/month operations subscription; buying it
          alone does not add API CPU or memory. Capacity changes come from the
          web service&rsquo;s Starter, Standard or Pro instance type.
        </p>
        </div>
      </details>
    </Section>
  );
}

function costLines(
  costs: InfrastructureCosts | null,
  nonMongoFixedMonthlyUsd: number,
): ReadonlyArray<CostLine> {
  return COST_LINES.map((line) => {
    if (line.id === "mongo") {
      if (!costs) return line;
      const billing = costs.mongo.atlas.billing;
      const projected = billing?.available
        ? billing.projectedMonthlyRunRateUsd
        : null;
      const cluster = costs.mongo.atlas.cluster;
      const allocated = formatBinaryStorageBytes(
        costs.mongo.appData.allocatedTotalBytes,
      );
      const flex = isAtlasFlex(cluster);
      const disk = flex
        ? `Atlas Flex includes up to ${ATLAS_FLEX_STORAGE_LIMIT_GB} GB of data and indexes`
        : cluster?.diskUsedBytes !== null &&
            cluster?.diskUsedBytes !== undefined &&
            cluster.diskCapacityBytes !== null
          ? `${formatAtlasDiskBytes(cluster.diskUsedBytes)} of ${formatAtlasDiskBytes(cluster.diskCapacityBytes)} Atlas disk used`
          : "Atlas disk telemetry unavailable";
      // Flex's allowance counts uncompressed data plus indexes (decimal GB),
      // so show that figure, not the smaller compressed allocation.
      const usage = flex
        ? `SC2 Tools data and indexes: ${formatStorageBytes(costs.mongo.appData.logicalDataBytes + costs.mongo.appData.allocatedIndexBytes)}`
        : `SC2 Tools database allocation: ${allocated}`;
      return {
        ...line,
        // Name the tier Atlas reports, not the one this page was written for.
        // The planning fallback is Flex's price, so a dedicated tier is only
        // named next to its own live billing.
        label: flex
          ? line.label
          : cluster?.tier && projected !== null
            ? `MongoDB Atlas — ${cluster.tier}`
            : "MongoDB Atlas",
        approxMonthlyUsd: projected ?? costs.mongo.planning.monthlyUsd,
        detail:
          `${flex ? "Atlas Flex" : (cluster?.tier ?? "Atlas")} stores searchable replay metadata, opponent histories and aggregates. `
          + `${usage}; ${disk}.`,
        priceLabel:
          projected === null
            ? `~${formatUsd(costs.mongo.planning.monthlyUsd)}/mo`
            : `~${formatUsd(projected)}/mo`,
        priceNote:
          projected === null
            ? "public-list planning estimate"
            : "projected monthly run rate",
      };
    }
    if (line.id === "render") {
      const domain = COST_LINES.find((item) => item.id === "domain")!.approxMonthlyUsd;
      return {
        ...line,
        approxMonthlyUsd: Math.max(0, nonMongoFixedMonthlyUsd - domain - VERCEL_PRO_MONTHLY_USD),
      };
    }
    if (line.id !== "r2") return line;
    if (!costs) {
      return {
        ...line,
        priceLabel: "Unavailable",
        priceNote: "live usage temporarily unavailable",
      };
    }
    const replayCount = formatReplayCount(
      costs.archive.verifiedOriginalReplays,
    );
    return {
      ...line,
      approxMonthlyUsd: costs.r2.estimatedCostUsd.currentMonthly,
      detail:
        `Stores ${replayCount} verified original ${costs.archive.verifiedOriginalReplays === 1 ? "replay" : "replays"} `
        + "plus detailed analysis objects. Standard storage includes the first 10 GB-month; the estimate also includes classified Class A and Class B operations from the current cycle.",
      priceLabel: `~${formatUsd(costs.r2.estimatedCostUsd.currentMonthly)}/mo`,
      priceNote: `${formatStorageBytes(costs.archive.r2StoredBytes)} stored${costs.stale ? " · stale snapshot" : ""}`,
    };
  });
}

function MongoUsageDetails({ costs }: { costs: InfrastructureCosts }) {
  const { appData, atlas } = costs.mongo;
  const cluster = atlas.cluster;
  const billing = atlas.billing;
  const hasDisk =
    cluster?.diskUsedBytes !== null &&
    cluster?.diskUsedBytes !== undefined &&
    cluster.diskCapacityBytes !== null;
  const hasPostedBilling =
    billing?.available && billing.postedCycleCents !== null;
  return (
    <>
      <p>
        SC2 Tools&rsquo; database currently reports{" "}
        {formatBinaryStorageBytes(appData.allocatedTotalBytes)} allocated:{" "}
        {formatBinaryStorageBytes(appData.allocatedDocumentBytes)} for documents
        and {formatBinaryStorageBytes(appData.allocatedIndexBytes)} for indexes.
        Its logical, uncompressed data is{" "}
        {formatBinaryStorageBytes(appData.logicalDataBytes)}. These are
        database-only measurements, not billed Atlas disk usage.
      </p>
      {hasDisk ? (
        <p>
          Atlas reports {formatAtlasDiskBytes(cluster!.diskUsedBytes!)} of{" "}
          {formatAtlasDiskBytes(cluster!.diskCapacityBytes!)} disk in use
          (binary GiB), including database and operational storage
          {cluster?.tier ? ` on ${cluster.tier}` : ""}. Atlas measured that
          disk usage{" "}
          {cluster?.diskMeasuredAt ? (
            <>
              at{" "}
              <time dateTime={cluster.diskMeasuredAt}>
                {formatCostSnapshotTime(cluster.diskMeasuredAt)}
              </time>
            </>
          ) : (
            "in its latest available sample"
          )}
          .
        </p>
      ) : isAtlasFlex(cluster) ? (
        <p>
          The database runs on Atlas Flex, which includes up to{" "}
          {ATLAS_FLEX_STORAGE_LIMIT_GB} GB of data and indexes and does not
          report disk usage, so no disk-used amount is shown. SC2 Tools&rsquo;
          uncompressed data plus indexes come to{" "}
          {formatStorageBytes(
            appData.logicalDataBytes + appData.allocatedIndexBytes,
          )}
          .
        </p>
      ) : (
        <p>
          Live Atlas disk telemetry is unavailable; no disk-used amount has
          been guessed.
        </p>
      )}
      {hasPostedBilling ? (
        <p>
          Atlas has posted {formatUsd(billing!.postedCycleCents! / 100)} for the
          current billing cycle
          {billing?.postedThrough
            ? ` through ${formatCostSnapshotTime(billing.postedThrough)}`
            : ""}
          . The category split is {formatAtlasCategories(
            billing!.categoryCents,
          )}. The{" "}
          {billing?.projectedMonthlyRunRateUsd !== null
            ? `${formatUsd(billing.projectedMonthlyRunRateUsd)} monthly Atlas run rate ${runRateBasis(billing.projectionBasis)}`
            : "monthly Atlas run-rate projection is unavailable"}
          ; Atlas charges usually post about one day later, and provider
          billing remains authoritative.
        </p>
      ) : (
        <p>
          Live Atlas billing is unavailable, so the combined monthly estimate
          uses the {formatUsd(costs.mongo.planning.monthlyUsd)} MongoDB planning
          amount instead of claiming a zero charge.
        </p>
      )}
    </>
  );
}

function runRateBasis(
  basis: NonNullable<InfrastructureCosts["mongo"]["atlas"]["billing"]>["projectionBasis"],
): string {
  if (basis === "flex_base_price") {
    return "is Atlas Flex's minimum for this billing cycle, because the charges posted so far (for example a partly billed first day) project lower";
  }
  if (basis === "flex_cap") return "is Atlas Flex's monthly price cap";
  return "is a projection from posted charges";
}

function formatAtlasCategories(
  categories:
    | NonNullable<
        NonNullable<
          InfrastructureCosts["mongo"]["atlas"]["billing"]
        >["categoryCents"]
      >
    | null,
): string {
  if (!categories) return "unavailable";
  return [
    `compute ${formatUsd(categories.compute / 100)}`,
    `storage and backups ${formatUsd(categories.storage / 100)}`,
    `transfer ${formatUsd(categories.transfer / 100)}`,
    `other ${formatUsd(categories.other / 100)}`,
  ].join(", ");
}

function CostRow({ line }: { line: CostLine }) {
  const Icon = line.icon;
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-4 px-5 py-5 sm:flex-nowrap sm:gap-4 sm:px-6">
      <span
        aria-hidden
        className="inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md border border-accent-cyan/30 bg-accent-cyan/10 text-accent-cyan"
      >
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-body font-semibold text-text">{line.label}</p>
        <p className="text-caption text-text-muted">{line.detail}</p>
        {line.pricingHref ? (
          <a
            href={line.pricingHref}
            target="_blank"
            rel="noopener"
            className="mt-1.5 inline-flex items-center gap-1 text-caption text-accent-cyan hover:underline"
          >
            Pricing page
            <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        ) : null}
      </div>
      <div className="basis-full pl-12 text-left tabular-nums sm:ml-auto sm:min-w-[8rem] sm:basis-auto sm:pl-0 sm:text-right">
        <p className="text-body font-semibold text-text">
          {line.priceLabel ?? `~${formatUsd(line.approxMonthlyUsd)}`}
          {!line.priceLabel ? (
            <span className="ml-1 text-caption font-normal text-text-muted">
              /mo
            </span>
          ) : null}
        </p>
        {line.priceNote ? (
          <p className="text-caption text-text-dim">{line.priceNote}</p>
        ) : line.approxYearlyUsd ? (
          <p className="text-caption text-text-dim">
            (~{formatUsd(line.approxYearlyUsd)}/yr billed)
          </p>
        ) : null}
      </div>
    </li>
  );
}

function ChannelIcon({ id }: { id: string }) {
  const Icon = CHANNEL_ICONS[id] ?? Wallet;
  return <Icon className="h-5 w-5" />;
}

/** One source for the visible FAQ and its FAQPage structured data. */
const DONATE_FAQ: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: "Do donors get extra features?",
    a: "No. Every feature is free for every player. Donations are voluntary and don't unlock anything — they keep the API and the cloud database paid for.",
  },
  {
    q: "Are donations refundable?",
    a: "They're processed by Streamlabs / PayPal as personal payments. If something went wrong, ping me on the relevant channel and I'll sort it out.",
  },
  {
    q: "Can I give monthly?",
    a: "Use the Monthly support link to manage a recurring contribution through the linked provider. Every SC2 Tools feature is free for all players.",
  },
  {
    q: "How does the meter work?",
    a: "The meter compares what donors gave in the month shown with the site's monthly running cost from the cost breakdown below. Totals are entered by hand from Streamlabs and PayPal receipts, so they can lag a few days, and no payment provider is connected to the site. The meter hides itself if it hasn't been updated for 45 days.",
  },
  {
    q: "How do I appear on the supporter wall?",
    a: "Sign in, open Settings → Profile → Supporter wall, choose a display name and an optional short message, and agree to be listed. Entries appear after a quick review. Giving never adds you automatically, amounts are never shown, and you can remove yourself at any time.",
  },
];

function donationFaq(recurring: boolean) {
  return recurring ? DONATE_FAQ : DONATE_FAQ.filter(({ q }) => q !== "Can I give monthly?");
}

function faqJsonLd(recurring: boolean) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: donationFaq(recurring).map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  };
}

function FaqBlock({ recurring }: { recurring: boolean }) {
  return (
    <section className="mx-auto max-w-3xl space-y-5">
      <header className="text-center">
        <h2 className="text-h2 font-semibold">Frequently asked</h2>
      </header>
      <ul className="space-y-3">
        {donationFaq(recurring).map((item) => <FaqItem key={item.q} q={item.q} a={item.a} />)}
      </ul>
      <p className="text-center text-caption text-text-muted">
        Want to be listed?{" "}
        <Link href={SUPPORTER_WALL_SETTINGS_HREF} className="font-semibold text-accent-cyan underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          Add yourself to the supporter wall
        </Link>
      </p>
      <p className="pt-4 text-center text-caption text-text-muted">
        Prefer to help with code or bug reports?{" "}
        <Link
          href="https://github.com/ReSpOnSeSC2/sc2tools/issues"
          className="inline-flex items-center gap-1 text-accent-cyan hover:underline"
        >
          Open a ticket on GitHub
          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </Link>
      </p>
    </section>
  );
}

function FaqItem({ q, a }: { q: string; a: string }) {
  return (
    <li>
      <Card padded={false}>
        <div className="space-y-1.5 p-4">
          <p className="flex items-center gap-2 text-body font-semibold text-text">
            <HelpCircle className="h-4 w-4 text-accent-cyan" aria-hidden />
            {q}
          </p>
          <p className="text-caption text-text-muted">{a}</p>
        </div>
      </Card>
    </li>
  );
}
