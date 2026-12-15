import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  auth: {
    getToken: vi.fn(),
    isLoaded: true,
    isSignedIn: true,
    userId: "user-a" as string | null,
  },
  useSWR: vi.fn(),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => harness.auth,
}));

vi.mock("swr", () => ({
  default: harness.useSWR,
  // useApi reads the cache to tell this key's data from kept previous data.
  useSWRConfig: () => ({ cache: new Map() }),
  unstable_serialize: (key: unknown) => JSON.stringify(key),
}));

import { API_BASE, apiCall, buildApiError, useApi } from "../clientApi";
import { clearFailedRequests, recentFailedRequests } from "../feedback/failedRequests";

type MockSWRResult = {
  key: readonly [string, string, string] | null;
  fetcher: (key: readonly [string, string, string]) => Promise<unknown>;
};

beforeEach(() => {
  harness.auth.isLoaded = true;
  harness.auth.isSignedIn = true;
  harness.auth.userId = "user-a";
  harness.auth.getToken.mockReset();
  harness.auth.getToken.mockImplementation(async () =>
    harness.auth.userId ? `token-${harness.auth.userId}` : null,
  );
  harness.useSWR.mockReset();
  harness.useSWR.mockImplementation((key, fetcher) => ({ key, fetcher }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("opt-in API deadlines", () => {
  it.each([
    [404, "pairing_not_found", "Codes last 10 minutes"],
    [409, "pairing_already_claimed", "already been linked"],
    [400, "pairing_failed", "Couldn't link this PC"],
    [400, "unpair_failed", "Couldn't unpair this PC"],
  ])("explains pairing error %s/%s", async (status, code, message) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code } }), { status, headers: { "content-type": "application/json" } })));
    await expect(apiCall(harness.auth.getToken, "/v1/device-pairings/claim")).rejects.toMatchObject({ message: expect.stringContaining(message) });
  });

  function boundedFetcher(timeoutMs = 1000) {
    const view = renderHook(() => useApi("/v1/admin/global-trends/timeseries", undefined, { timeoutMs }));
    const swr = view.result.current as unknown as MockSWRResult;
    return () => swr.fetcher(swr.key!);
  }

  it("times out a token lookup and never sends the late authenticated request", async () => {
    vi.useFakeTimers();
    let resolveToken!: (token: string) => void;
    harness.auth.getToken.mockReturnValue(new Promise<string>((resolve) => { resolveToken = resolve; }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const rejected = expect(boundedFetcher()()).rejects.toMatchObject({ status: 0, code: "request_timeout" });
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    resolveToken("late-token");
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts a stalled fetch and presents a timeout instead of an AbortError", async () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
      requestSignal = init.signal!;
      return new Promise((_resolve, reject) => {
        requestSignal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    }));
    const rejected = expect(boundedFetcher()()).rejects.toMatchObject({ code: "request_timeout" });
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(requestSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("also settles a stalled response body", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: () => new Promise(() => {}) }));
    const rejected = expect(boundedFetcher()()).rejects.toMatchObject({ code: "request_timeout" });
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears successful deadlines and caller abort listeners for explicit requests", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }));
    await expect(boundedFetcher()()).resolves.toEqual({ ok: true });
    const caller = new AbortController();
    const add = vi.spyOn(caller.signal, "addEventListener");
    const remove = vi.spyOn(caller.signal, "removeEventListener");
    const view = renderHook(() => useApi("/v1/admin/global-trends/timeseries", undefined, { timeoutMs: 1000 }));
    await expect(view.result.current.request({ method: "POST", signal: caller.signal })).resolves.toEqual({ ok: true });
    expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("normalizes connection failures only when the caller opts in", async () => {
    vi.useFakeTimers();
    const networkError = new TypeError("Failed to fetch");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(networkError));
    await expect(boundedFetcher()()).rejects.toMatchObject({ status: 0, code: "network_unavailable", message: expect.stringContaining("API is unavailable") });
    const view = renderHook(() => useApi("/v1/timeseries"));
    const swr = view.result.current as unknown as MockSWRResult;
    await expect(swr.fetcher(swr.key!)).rejects.toBe(networkError);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useApi authenticated cache identity", () => {
  it("uses the owner from the SWR argument and rejects a retired key before JWT lookup", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const view = renderHook(() => useApi("/v1/private"));
    const swr = view.result.current as unknown as MockSWRResult;
    await expect(swr.fetcher(["authenticated-api", "user-b", "/v1/private"])).rejects.toMatchObject({ name: "AbortError" });
    expect(harness.auth.getToken).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects refresh mutations after sign-out without sending an anonymous request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    harness.auth.isSignedIn = false;
    harness.auth.userId = null;
    const view = renderHook(() => useApi("/v1/private"));
    await expect(view.result.current.request({ method: "POST" })).rejects.toThrow("sign in again");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("isolates the same API path by Clerk user without changing the fetch URL", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const view = renderHook(() => useApi<{ ok: boolean }>("/v1/private"));
    const current = () => view.result.current as unknown as MockSWRResult;

    expect(current().key).toEqual([
      "authenticated-api",
      "user-a",
      "/v1/private",
    ]);

    harness.auth.userId = "user-b";
    view.rerender();

    expect(current().key).toEqual([
      "authenticated-api",
      "user-b",
      "/v1/private",
    ]);

    await current().fetcher(current().key!);
    expect(fetchMock).toHaveBeenCalledWith(`${API_BASE}/v1/private`, {
      headers: { authorization: "Bearer token-user-b" },
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });

    harness.auth.isSignedIn = false;
    harness.auth.userId = null;
    view.rerender();
    expect(current().key).toBeNull();
  });
});

describe("API retry delays", () => {
  it("retains the delay in seconds and metadata on a rate limit envelope", async () => {
    const response = new Response('{"error":{"code":"rate_limited","requestId":"r1"}}', {
      status: 429, headers: { "Retry-After": "30" },
    });
    await expect(buildApiError(response)).resolves.toMatchObject({
      status: 429, code: "rate_limited", requestId: "r1", retryAfterMs: 30_000,
    });
  });

  it("reads an HTTP-date from a busy proxy response while hiding its HTML", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    const response = new Response("<html>internal proxy error</html>", {
      status: 503, headers: { "Retry-After": "Thu, 01 Jan 2026 12:00:45 GMT" },
    });
    await expect(buildApiError(response)).resolves.toEqual({
      status: 503, retryAfterMs: 45_000, message: "Something went wrong on our side. Try again in a moment.",
    });
  });

  it.each([
    [429, null], [503, "invalid"], [503, "9".repeat(400)], [403, "30"],
  ] as const)("omits unavailable or inapplicable delays on HTTP %s", async (status, delay) => {
    const response = new Response("Request failed", {
      status, headers: delay ? { "Retry-After": delay } : {},
    });
    expect(await buildApiError(response)).not.toHaveProperty("retryAfterMs");
  });
});

describe("client mutation errors", () => {
  it("explains analysis queue limits without exposing server internals", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { code: "trends_busy", message: "internal_error" },
    }), { status: 503 })));
    await expect(apiCall(harness.auth.getToken, "/v1/trends/explorer/leads")).rejects.toMatchObject({
      status: 503, code: "trends_busy", message: "Another analysis is still running. Please try again shortly.",
    });
  });

  it.each(["<!DOCTYPE html><html>upstream stack trace</html>", '{"unexpected":"internal detail"}', '["proxy", "failure"]'])(
    "does not expose raw server response %s", async raw => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(raw, { status: 502 })));
      await expect(apiCall(harness.auth.getToken, "/v1/private", { method: "POST" })).rejects.toMatchObject({
        status: 502, message: "Something went wrong on our side. Try again in a moment.",
      });
    },
  );

  it("preserves actionable API errors in envelopes with leading whitespace", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('  \n{"error":{"code":"agent_offline","message":"Open the desktop agent.","requestId":"r1"}}', { status: 503 })));
    await expect(apiCall(harness.auth.getToken, "/v1/private", { method: "POST" })).rejects.toMatchObject({
      status: 503, code: "agent_offline", message: "Open the desktop agent.", requestId: "r1",
    });
  });
});

describe("failed requests for bug reports", () => {
  // Earlier tests fail requests on purpose; start each case empty.
  beforeEach(clearFailedRequests);
  afterEach(clearFailedRequests);

  it("remembers failed responses and lost connections without their credentials", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      '{"error":{"code":"forbidden","message":"No.","requestId":"req_7"}}', { status: 403 },
    )));
    await expect(apiCall(harness.auth.getToken, "/v1/overlay-tokens/tok_secret/widgets?token=abc"))
      .rejects.toMatchObject({ status: 403 });

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const view = renderHook(() => useApi("/v1/me"));
    const swr = view.result.current as unknown as MockSWRResult;
    await expect(swr.fetcher(swr.key!)).rejects.toBeInstanceOf(TypeError);

    expect(recentFailedRequests()).toEqual([
      { path: "/v1/overlay-tokens/[redacted]/widgets?token=%5Bredacted%5D", status: 403, code: "forbidden", requestId: "req_7" },
      { path: "/v1/me", status: 0, code: "network_error" },
    ]);
    expect(JSON.stringify(recentFailedRequests())).not.toMatch(/tok_secret|token-user-a/);
  });

  it("does not count successes or aborted requests", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
    await apiCall(harness.auth.getToken, "/v1/me");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError")));
    await expect(apiCall(harness.auth.getToken, "/v1/me")).rejects.toMatchObject({ name: "AbortError" });
    expect(recentFailedRequests()).toEqual([]);
  });
});
