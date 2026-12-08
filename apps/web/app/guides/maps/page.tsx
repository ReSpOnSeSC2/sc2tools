import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { connection } from "next/server";
import { MapsList } from "@/components/guides/map/MapsList";
import { GuideUnavailable } from "@/components/guides/GuideStates";
import { guidePaths, mapsListMetadata } from "@/components/guides/guideMetadata";
import { guideUnavailableMetadata } from "@/components/guides/guideSeo";
import { fetchGuideIndex } from "@/lib/guides/api";
import { guidesEnabled } from "@/lib/guides/flags";

/**
 * /guides/maps — the list of published map guides (read from the hub
 * payload; there is no separate list endpoint).
 *
 * Read at request time so the guide outage fallback stays recoverable.
 * The parsed index is shared with the hub through the guide data cache.
 */
async function loadMaps() {
  await connection();
  if (!guidesEnabled()) notFound();
  const result = await fetchGuideIndex();
  if (result.kind === "not_found") notFound();
  if (result.kind === "moved") permanentRedirect(result.path);
  return result;
}

export async function generateMetadata(): Promise<Metadata> {
  const result = await loadMaps();
  if (result.kind === "unavailable") return guideUnavailableMetadata(guidePaths.maps(), "Map guides");
  return mapsListMetadata(result.data);
}

export default async function MapGuidesPage() {
  const result = await loadMaps();
  if (result.kind === "unavailable") return <GuideUnavailable title="Map guides are temporarily unavailable" />;
  return <MapsList payload={result.data} />;
}
