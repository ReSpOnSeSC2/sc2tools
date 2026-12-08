import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { logApiTraffic } from "@/lib/apiTraffic.server";
import { parseSiteStats } from "@/lib/siteStats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cacheHeaders = {
  "Cache-Control": "public, max-age=0, must-revalidate",
  "Vercel-CDN-Cache-Control": "public, s-maxage=30, stale-while-revalidate=15",
};
const unavailableHeaders = { "Cache-Control": "private, no-store, max-age=0" };

export async function GET(request: Request) {
  const startedAt = performance.now();
  const response = await readSiteStats(request.headers.get("if-none-match"));
  logApiTraffic("/api/site/stats", request, response.status, startedAt);
  return response;
}

async function readSiteStats(ifNoneMatch: string | null) {
  const apiBase = (
    process.env.SC2TOOLS_API_BASE ||
    process.env.NEXT_PUBLIC_API_BASE ||
    "http://localhost:8080"
  ).replace(/\/+$/, "");

  try {
    const upstream = await fetch(`${apiBase}/v1/site/stats`, {
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    if (!upstream.ok) throw new Error("Statistics unavailable");
    const body = JSON.stringify(parseSiteStats(await upstream.json()));
    const tag = `"${createHash("sha256").update(body).digest("base64url")}"`;
    const headers = { ...cacheHeaders, ETag: `W/${tag}` };
    // GET uses weak comparison and accepts a list of validators or `*`.
    if (ifNoneMatch?.split(",").some(value => {
      const candidate = value.trim();
      return candidate === "*" || candidate.replace(/^W\//, "") === tag;
    })) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(body, {
      headers: { ...headers, "Content-Type": "application/json" },
    });
  } catch {
    return NextResponse.json(
      { error: "site_stats_unavailable" },
      { status: 503, headers: unavailableHeaders },
    );
  }
}
