import { StrictMode, Suspense, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWRConfig } from "swr";
import { DossierIdentityRequest } from "../DossierIdentityRequest";
import { OpponentIdentityCandidates } from "../OpponentIdentityCandidates";

const scope = vi.hoisted(() => ({
  userId: "owner-a", isSignedIn: true, isLoaded: true, getToken: vi.fn(async () => "test-token"), dbRev: 4,
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => scope }));
vi.mock("@/lib/filterContext", () => ({ useFilters: () => scope }));
const fetchMock = vi.fn();
const ready = (name: string) => Response.json({
  status: "insufficient_data", eligibility: { eligible: true, isBarcode: true },
  target: { pulseId: "target", name: "IlIlIl", race: "Protoss", games: 1, otherNames: [{ name, games: 2 }] },
  candidates: [], scope: { searchedGames: 0, searchedOpponents: 0 }, methodologyVersion: "behavior_match_v9",
});
const app = (mode: "pending" | "barcode" | null, panel?: ReactNode) => (
  <StrictMode>
    <SWRConfig value={{ provider: () => new Map() }}>
      <Suspense fallback={<div>Loading route</div>}>
        <DossierIdentityRequest key={scope.userId} pulseId="target" mode={mode}>
          {panel ?? (mode === "barcode" ? <OpponentIdentityCandidates pulseId="target" enabled /> : <div>Loading profile</div>)}
        </DossierIdentityRequest>
      </Suspense>
    </SWRConfig>
  </StrictMode>
);

beforeEach(() => {
  scope.userId = "owner-a";
  scope.dbRev = 4;
  scope.isSignedIn = true;
  window.history.replaceState(null, "", "/app/opponents/target#dossier-identity");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/app/opponents/target");
});

describe("dossier identity request ownership", () => {
  it("keeps the authenticated GET alive while lazy dossier panels suspend on first profile load", async () => {
    let complete!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; }));
    const view = render(app("pending"));
    await act(async () => {});
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    let reveal!: () => void;
    let loaded = false;
    const chunk = new Promise<void>(resolve => { reveal = () => { loaded = true; resolve(); }; });
    function LazyPanel() {
      if (!loaded) throw chunk;
      return <OpponentIdentityCandidates pulseId="target" enabled />;
    }
    view.rerender(app("barcode", <LazyPanel />));
    await act(async () => {});
    expect(signal.aborted).toBe(false);
    await act(async () => { reveal(); });
    await act(async () => { complete(ready("EarlyRecord")); });
    expect(await screen.findByText("EarlyRecord")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("still aborts a pending GET when its owner actually leaves", async () => {
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}));
    const view = render(app("pending"));
    await act(async () => {});
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    view.unmount();
    await act(async () => {});
    expect(signal.aborted).toBe(true);
  });

  it("loads a direct comparison before the profile and reuses it beyond SWR's deduplication window", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(ready("EarlyRecord")).mockResolvedValueOnce(ready("RefreshedRecord"));
    const view = render(app("pending"));
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain("/v1/opponents/target/identity-candidates#4");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: "no-store", headers: { authorization: "Bearer test-token" } });
    expect(screen.queryByText("EarlyRecord")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
    view.rerender(app("barcode"));
    expect(screen.getByText("EarlyRecord")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Refresh search" })); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("RefreshedRecord")).toBeTruthy();
  });

  it("never renders a prefetched record for a different account or revision", async () => {
    fetchMock.mockResolvedValueOnce(ready("FirstRecord")).mockResolvedValueOnce(ready("SecondRecord"))
      .mockResolvedValueOnce(ready("ThirdRecord"));
    const view = render(app("pending"));
    await act(async () => {});
    scope.userId = "owner-b";
    view.rerender(app("barcode"));
    expect(screen.queryByText("FirstRecord")).toBeNull();
    expect(await screen.findByText("SecondRecord")).toBeTruthy();
    scope.dbRev++;
    view.rerender(app("barcode"));
    expect(screen.queryByText("SecondRecord")).toBeNull();
    expect(await screen.findByText("ThirdRecord")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2][0]).toContain("/identity-candidates#5");
  });

  it("keeps speculative requests out of hidden or signed-out visits", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(ready("VisibleRecord"));
    const view = render(app("pending"));
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    scope.isSignedIn = false;
    hidden.mockReturnValue(false);
    view.rerender(app("pending"));
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    scope.isSignedIn = true;
    view.rerender(app("barcode"));
    expect(await screen.findByText("VisibleRecord")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
