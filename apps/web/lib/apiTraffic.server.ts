import { after } from "next/server";

type ObservedRoute = "/api/site/stats" | "/api/site/presence" | "/api/agent/version";

/** Sample origin invocations. CDN hits have no handler to instrument. */
export function logApiTraffic(route: ObservedRoute, request: Request, status: number, startedAt: number) {
  if (process.env.VERCEL !== "1" || (status < 500 && Math.random() >= 0.1)) return;

  const record = {
    event: "api_origin_request",
    route,
    method: request.method,
    status,
    durationMs: Math.round(performance.now() - startedAt),
    referrerOrigin: referrerOrigin(request.headers.get("referer")),
    userAgent: request.headers.get("user-agent")?.slice(0, 200) ?? null,
  };
  after(() => console.info(JSON.stringify(record)));
}

function referrerOrigin(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin.slice(0, 200) : null;
  } catch {
    return null;
  }
}
