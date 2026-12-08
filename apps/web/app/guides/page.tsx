import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { connection } from "next/server";
import { GuideHub } from "@/components/guides/hub/GuideHub";
import { GuideUnavailable } from "@/components/guides/GuideStates";
import { guidePaths, hubMetadata } from "@/components/guides/guideMetadata";
import { guideUnavailableMetadata } from "@/components/guides/guideSeo";
import { fetchGuideIndex } from "@/lib/guides/api";
import { guidesEnabled } from "@/lib/guides/flags";

/**
 * /guides — the build-guide hub: what's winning in each of the nine
 * matchups since the patch, the latest channel videos and the map guides.
 * Flag off or API 404 → 404; API down → noindex "unavailable" (200).
 *
 * Wait for the request before reading the guide index so a build-time
 * outage cannot leave behind an unavailable page. Successful data still
 * uses the guide cache and its on-demand purge.
 */
async function loadIndex() {
  await connection();
  if (!guidesEnabled()) notFound();
  const result = await fetchGuideIndex();
  if (result.kind === "not_found") notFound();
  if (result.kind === "moved") permanentRedirect(result.path);
  return result;
}

export async function generateMetadata(): Promise<Metadata> {
  const result = await loadIndex();
  if (result.kind === "unavailable") return guideUnavailableMetadata(guidePaths.hub(), "Build order guides");
  return hubMetadata(result.data);
}

export default async function GuidesHubPage() {
  const result = await loadIndex();
  if (result.kind === "unavailable") return <GuideUnavailable variant="hub" title="Build guides are temporarily unavailable" />;
  return <GuideHub payload={result.data} />;
}
