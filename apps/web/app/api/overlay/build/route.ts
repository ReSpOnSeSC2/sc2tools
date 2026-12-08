import { NextResponse } from "next/server";

// The public alias serves the current deployment's static artifact. OBS can
// check it without fetching a tokenized page or invoking a server function.
export const dynamic = "force-static";

export function GET(): NextResponse {
  return NextResponse.json({ deploymentId: process.env.VERCEL_DEPLOYMENT_ID ?? null }, {
    headers: {
      "Cache-Control": "public, max-age=0, must-revalidate",
      "Vercel-CDN-Cache-Control": "public, s-maxage=5",
    },
  });
}
