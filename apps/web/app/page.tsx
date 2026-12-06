import { serializeJsonLd } from "@/lib/reviewJsonLd";
import type { Metadata } from "next";
import { Suspense } from "react";
import { CoverageMeter } from "@/components/donate/CoverageMeter";
import { getDonationCoverage } from "@/lib/donationCoverageServer";
import { FIXED_MONTHLY_FALLBACK_USD, formatUsd, getInfrastructureCosts, monthlyCostSummary } from "@/lib/infrastructureCosts";
import { LandingPageContent } from "@/components/landing/LandingPageContent";

/**
 * Landing route. The page body lives in LandingPageContent; this module
 * only owns route metadata and the site-wide structured data.
 */

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://sc2tools.com";

export const metadata: Metadata = {
  // Self-referencing canonical so query params (?source=pwa, utm_*) don't
  // fragment ranking signals across "duplicate" URLs.
  alternates: { canonical: "/" },
};

/**
 * Organization + WebSite structured data for the brand knowledge panel and
 * the site name. No SearchAction: Google retired the sitelinks search box in
 * November 2024, and the /search page is noindex (ADR 0069, 2026-11-01 amendment).
 */
const ORGANIZATION_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: "SC2 Tools",
  url: SITE_URL,
  logo: `${SITE_URL}/logo.png`,
};

const WEBSITE_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "SC2 Tools",
  url: SITE_URL,
  description:
    "Replay analysis, opponent intel, build coaching, and a complete OBS Stream Studio for StarCraft II.",
};

async function LandingSupportDetails() {
  const costs = await getInfrastructureCosts();
  const monthlyUsd = costs ? monthlyCostSummary(costs).totalUsd : FIXED_MONTHLY_FALLBACK_USD;
  const coverage = await getDonationCoverage(monthlyUsd);
  return (
    <>
      <p className="mt-4 text-caption text-text-muted">
        Estimated infrastructure cost <span className="font-semibold text-text">{formatUsd(monthlyUsd)} per month</span>
      </p>
      {coverage && !coverage.covered ? (
        <div className="mt-4 rounded-lg border border-border bg-bg-surface p-4">
          <CoverageMeter coverage={coverage} compact />
        </div>
      ) : null}
    </>
  );
}

export default function LandingPage() {
  return (
    <div className="mx-auto max-w-6xl">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(ORGANIZATION_JSON_LD) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(WEBSITE_JSON_LD) }}
      />
      <LandingPageContent supportDetails={<Suspense fallback={null}><LandingSupportDetails /></Suspense>} />
    </div>
  );
}
