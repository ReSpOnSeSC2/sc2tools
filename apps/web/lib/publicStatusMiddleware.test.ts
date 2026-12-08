// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextFetchEvent } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

const authBoundary = vi.hoisted(() => ({
  wrapped: vi.fn(),
  session: vi.fn<() => Promise<{ userId: string | null }>>(),
  protect: vi.fn<() => Promise<void>>(),
  unavailable: false,
}));

// Preserve Clerk's actual route-pattern matcher. Only its authenticated
// request boundary is synthetic, so no key, account or service is contacted.
vi.mock("@clerk/nextjs/server", async () => {
  const auth = Object.assign(authBoundary.session, { protect: authBoundary.protect });
  const actual = await vi.importActual<typeof import("@clerk/nextjs/server")>("@clerk/nextjs/server");
  return {
    ...actual,
    clerkMiddleware: (handler: (session: typeof auth, request: NextRequest) => unknown) => async (request: NextRequest) => {
      authBoundary.wrapped(request);
      if (authBoundary.unavailable) throw new Error("synthetic_auth_unavailable");
      const result = await handler(auth, request);
      return result ?? new Response(null, { headers: { "x-fixture-auth-wrapper": "visited" } });
    },
  };
});

import middleware, { config } from "../middleware";

beforeEach(() => {
  authBoundary.wrapped.mockClear();
  authBoundary.session.mockReset().mockResolvedValue({ userId: null });
  authBoundary.protect.mockReset().mockResolvedValue(undefined);
  authBoundary.unavailable = false;
});

async function request(pathname: string, origin = "https://sc2tools.com", headers?: HeadersInit) {
  const result = await middleware(new NextRequest(new URL(pathname, origin), { headers }), {} as NextFetchEvent);
  if (!(result instanceof Response)) throw new Error("Expected a middleware response.");
  return result;
}

describe("public status middleware auth independence", () => {
  it.each(["/status", "/status?token=ignored&next=%2Fadmin", "/api/ping", "/api/ping?nocache=1"])("serves exact %s even when the auth service is unavailable", async pathname => {
    authBoundary.unavailable = true;
    const response = await request(pathname);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
    expect(authBoundary.wrapped).not.toHaveBeenCalled();
    expect(authBoundary.protect).not.toHaveBeenCalled();
  });

  it.each(["/status-private", "/status/private", "/status/", "/Status", "/api/ping/private", "/api/ping-private", "/api/ping/", "/api/ping.json"])("keeps lookalike path %s inside Clerk", async pathname => {
    authBoundary.unavailable = true;
    await expect(request(pathname)).rejects.toThrow("synthetic_auth_unavailable");
    expect(authBoundary.wrapped).toHaveBeenCalledTimes(1);
  });
});

describe("existing private request protection", () => {
  it.each([
    "/app", "/app/opponents", "/app/game/private-game", "/admin", "/admin/users", "/settings", "/settings/overlay",
    "/notifications", "/devices", "/streaming", "/welcome", "/builds/new", "/builds/private-build/edit", "/practice",
    "/app/compare", "/app/compare?a=r-111111111111111111111111&b=r-222222222222222222222222",
  ])("retains auth.protect for %s", async pathname => {
    const response = await request(pathname);
    expect(response.headers.get("x-fixture-auth-wrapper")).toBe("visited");
    expect(authBoundary.wrapped).toHaveBeenCalledTimes(1);
    expect(authBoundary.protect).toHaveBeenCalledTimes(1);
  });

  it("does not admit a private page when the protection boundary rejects", async () => {
    authBoundary.protect.mockRejectedValueOnce(new Error("synthetic_sign_in_required"));
    await expect(request("/settings")).rejects.toThrow("synthetic_sign_in_required");
  });

  it.each([
    ["/players/person/replays/game.one?from=private-context", "/players/person/replays"],
    ["/p/person/replays/game.one/", "/p/person/replays"],
    ["/app/compare/?a=game.one&b=r-222222222222222222222222&next=private-context", "/app/compare"],
  ])("redirects signed-out legacy URL %s with a clean return path", async (pathname, returnPath) => {
    const response = await request(pathname);
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toMatch(/^\/sign-in\/?$/);
    expect([...location.searchParams]).toEqual([["redirect_url", returnPath]]);
    expect(authBoundary.session).toHaveBeenCalledOnce();
    expect(authBoundary.protect).not.toHaveBeenCalled();
  });

  it.each([
    "/players/person/replays/game.one", "/p/person/replays/game.one/",
  ])("requires a session to pass legacy replay URL %s through to resolution", async pathname => {
    authBoundary.session.mockResolvedValue({ userId: "synthetic-viewer" });
    const response = await request(pathname);
    expect(response.headers.get("x-fixture-auth-wrapper")).toBe("visited");
    expect(response.headers.get("location")).toBeNull();
    expect(authBoundary.session).toHaveBeenCalledOnce();
  });

  it("keeps signed-in legacy comparisons behind the protected app boundary", async () => {
    authBoundary.session.mockResolvedValue({ userId: "synthetic-owner" });
    await request("/app/compare?a=game.one&b=game.two");
    expect(authBoundary.session).toHaveBeenCalledOnce();
    expect(authBoundary.protect).toHaveBeenCalledOnce();
  });

  it.each([
    "/players/person/replays", "/players/person/replays/", "/p/person/replays",
    "/players/person/replays/opengraph-image.png", "/p/person/replays/twitter-image",
    "/players/person/replays/r-111111111111111111111111", "/p/person/replays/r-111111111111111111111111/",
  ])("keeps replay archive, card or asset %s public inside Clerk", async pathname => {
    await request(pathname);
    expect(authBoundary.wrapped).toHaveBeenCalledTimes(1);
    expect(authBoundary.protect).not.toHaveBeenCalled();
  });
});

describe("local replay middleware auth independence", () => {
  it.each([
    "/wrapped", "/wrapped/opengraph-image", "/card/report/summary", "/card/r%65port/%73ummary",
    "/card/report/compare", "/card/r%65port/c%6Fmpare", "/card/report/summary/opengraph-image",
    "/card/r%65port/c%6Fmpare/opengraph-image",
  ])("serves %s without a Clerk handshake", async pathname => {
    authBoundary.unavailable = true;
    const response = await request(pathname, undefined, { cookie: "__session=synthetic-expired" });
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
    expect(authBoundary.wrapped).not.toHaveBeenCalled();
  });

  it.each(["/wrapped-other", "/wrapped/private", "/wrapped/opengraph-image/private", "/card/report/private",
    "/card/report%2Fsummary", "/card/r%2565port/summary", "/card/report/summ%ary",
    "/card/report/compare/private", "/card/report/compare/opengraph-image/private",
    "/card/report/private/opengraph-image", "/card/report%2Fcompare/opengraph-image",
  ])("keeps %s inside Clerk", async pathname => {
    await request(pathname);
    expect(authBoundary.wrapped).toHaveBeenCalledOnce();
  });
});

describe("Humdingers game page", () => {
  it.each(["/play/humdingers", "/play/humdingers.html", "/play/builds/19bbccd577ad.html"])("keeps %s behind sign-in", async pathname => {
    const response = await request(pathname, undefined, { "sec-fetch-dest": "iframe" });
    expect(response.headers.get("x-fixture-auth-wrapper")).toBe("visited");
    expect(authBoundary.protect).toHaveBeenCalledTimes(1);
  });

  it("sends a direct visit to the game file to its host page before auth", async () => {
    authBoundary.unavailable = true;
    const response = await request("/play/humdingers.html?touch=1", undefined, { "sec-fetch-dest": "document" });
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/play/humdingers");
    expect(location.search).toBe("?touch=1");
    expect(authBoundary.wrapped).not.toHaveBeenCalled();
  });

  it("sends a direct visit to a kept build to the host page before auth (ADR 0113)", async () => {
    authBoundary.unavailable = true;
    const response = await request("/play/builds/19bbccd577ad.html", undefined, { "sec-fetch-dest": "document" });
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).pathname).toBe("/play/humdingers");
    expect(authBoundary.wrapped).not.toHaveBeenCalled();
  });

  it.each(["/play/humdingers-other", "/play/other"])("leaves lookalike path %s unprotected inside Clerk", async pathname => {
    await request(pathname, undefined, { "sec-fetch-dest": "document" });
    expect(authBoundary.wrapped).toHaveBeenCalledOnce();
    expect(authBoundary.protect).not.toHaveBeenCalled();
  });

  it("runs middleware for the dotted game file", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/play/humdingers.html" })).toBe(true);
  });
});

describe("dedicated status alias", () => {
  it.each(["/", "/wrapped", "/status?token=private", "/app/game/private-game?owner=private&next=https://evil.test/"])("redirects %s permanently to one clean destination before auth", async pathname => {
    authBoundary.unavailable = true;
    const response = await request(pathname, "https://status.sc2tools.com");
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://sc2tools.com/status");
    expect(authBoundary.wrapped).not.toHaveBeenCalled();
    expect(authBoundary.protect).not.toHaveBeenCalled();
  });

  it.each(["https://status.sc2tools.com.evil.test", "https://status-sc2tools.com", "https://notstatus.sc2tools.com"])("does not bypass private protection on lookalike origin %s", async origin => {
    const response = await request("/admin?token=private", origin);
    expect(response.headers.get("location")).toBeNull();
    expect(authBoundary.wrapped).toHaveBeenCalledTimes(1);
    expect(authBoundary.protect).toHaveBeenCalledTimes(1);
  });

  it("does not trust host-like forwarding headers as the status alias", async () => {
    const response = await request("/app/opponents", "https://sc2tools.com", { "x-forwarded-host": "status.sc2tools.com", host: "status.sc2tools.com" });
    expect(response.headers.get("location")).toBeNull();
    expect(authBoundary.protect).toHaveBeenCalledTimes(1);
  });
});

describe("middleware routing", () => {
  const matches = (pathname: string, cookies = {}, host = "sc2tools.com") =>
    unstable_doesMiddlewareMatch({ config, url: `https://${host}${pathname}`, cookies });

  it.each([
    "/", "/status", "/guides", "/guides/pvz/stargate-into-glaives", "/sitemap.xml",
    "/reviews/review-id",
    "/players/player/replays", "/players/player/replays/opengraph-image",
    "/p/player/replays/opengraph-image/", "/_next/static/chunks/main.js", "/_next/image?url=foo",
    "/favicon.ico", "/images/screenshot.webp", "/api/ping", "/api/warmup-dashboard",
    "/api/site/stats", "/api/site/presence", "/api/overlay/build", "/api/agent/version",
    "/api/revalidate-guides", "/overlay/token/scene/stream", "/dock/token",
  ])("skips anonymous or non-Clerk traffic for %s", pathname => {
    expect(matches(pathname)).toBe(false);
  });

  it.each([
    "/reviews", "/app/game/game.one", "/settings", "/devices", "/streaming", "/welcome", "/notifications",
    "/admin/design", "/bot-lab", "/builds/new", "/builds/example/edit", "/api/download/agent",
    "/practice", "/play/humdingers", "/play/humdingers.html", "/play/builds/4c7904ac4ecf.html",
    "/overlay/match-room", "/overlay/Match-Room", "/overlay/%6datch-room", "/%6fverlay/match%2droom",
    "/sign-in", "/sign-up/sso-callback", "/players/player/replays/game.one", "/p/player/replays/game.one/",
    "/players/player/replays/r-111111111111111111111111",
    "/players/player/replays/opengraph-image.png", "/p/player/replays/twitter-image",
    "/guides/PvZ", "/guides/pvz/Stargate-into-Glaives", "/guides/Maps/a-map",
    "/download?__clerk_handshake_nonce=nonce",
  ])("matches auth or canonical redirect paths at %s", pathname => {
    expect(matches(pathname)).toBe(true);
  });

  it("keeps browser session handshakes off cacheable and token-based endpoints", () => {
    for (const cookies of [{ __session: "token" }, { __client_uat_123: "123456" }]) {
      expect(matches("/community", cookies)).toBe(true);
      expect(matches("/api/site/stats", cookies)).toBe(false);
      expect(matches("/overlay/token/scene/stream", cookies)).toBe(false);
      expect(matches("/_next/image?url=foo", cookies)).toBe(false);
    }
    expect(matches("/community", { __client_uat: "0" })).toBe(false);
    expect(matches("/status?token=private", {}, "status.sc2tools.com")).toBe(true);
    expect(matches("/status?token=private", {}, "status.sc2tools.com.evil.test")).toBe(false);
  });

  it("redirects mixed-case guides before Clerk and preserves the query", async () => {
    authBoundary.unavailable = true;
    const response = await request("/guides/PvZ?band=league%3A4");
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://sc2tools.com/guides/pvz?band=league%3A4");
    expect(authBoundary.wrapped).not.toHaveBeenCalled();
  });
});
