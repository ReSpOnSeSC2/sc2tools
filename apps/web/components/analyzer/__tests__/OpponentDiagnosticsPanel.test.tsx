import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ call: vi.fn(), mutate: vi.fn(async () => undefined), findings: [] as { code: string; severity: string; message: string }[] }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ getToken: async () => "token" }) }));
vi.mock("@/lib/clientApi", () => ({ apiCall: (...args: unknown[]) => h.call(...args), useApi: () => ({ data: {
  pulseIdStatus: "unresolved", mmrStatus: "missing", mmr: null, region: "EU", inReplayMmrCount: 12, gameCount: 30,
  pulseCharacterId: null, toonHandle: "2-S2-1-123", findings: h.findings,
}, isLoading: false, mutate: h.mutate }) }));
import { OpponentDiagnosticsPanel, pulseRetrySummary } from "../OpponentDiagnosticsPanel";
afterEach(() => { cleanup(); vi.clearAllMocks(); h.findings = []; });
it.each([
  ["pulse_resolve_no_ladder", true, /SC2Pulse has no ladder for their region, so there is nothing to retry\.$/, "None for their region"],
  ["pulse_resolve_attempted", false, /Retry asks SC2Pulse again now, and tells you when it can't be reached\.$/, "Not found yet"],
])("with the finding %s Retry being off is %s, and the panel says so", (code, isOff, sentence, profile) => {
  h.findings = [{ code, severity: "info", message: "What was found out." }];
  render(<OpponentDiagnosticsPanel diagnosticsPath="/diagnostics" retryPath="/retry" />);
  expect(screen.getByText("What was found out.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Retry SC2Pulse" }) as HTMLButtonElement).disabled).toBe(isOff);
  expect(screen.getByText(sentence)).toBeTruthy();
  expect(screen.getByText(profile)).toBeTruthy();
});
it("uses a controlled accessible disclosure, plain summary, and a loading retry button", async () => {
  let finish!: (response: unknown) => void;
  h.call.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onRetried = vi.fn(); render(<OpponentDiagnosticsPanel collapsible diagnosticsPath="/diagnostics" retryPath="/retry" onRetried={onRetried} />);
  const disclosure = screen.getByRole("button", { name: /Identity.*diagnostics/ });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(disclosure); expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(disclosure.getAttribute("aria-controls")!)).toBeTruthy();
  expect(screen.getByText("12 of 30")).toBeTruthy(); expect(screen.getByText("Not found yet")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry SC2Pulse" }));
  expect(screen.getByRole("button", { name: /Retrying/ }).getAttribute("aria-busy")).toBe("true");
  const response = { resolvedPulseCharacterId: true, mmr: 4812, region: "EU", gamesRestamped: 3, pulseCharacterId: "123" };
  await act(async () => finish(response));
  expect(onRetried).toHaveBeenCalledWith(response); expect(h.mutate).toHaveBeenCalledOnce();
  expect(screen.getByText("Found their SC2Pulse profile · MMR 4,812 (EU) · Updated 3 past games")).toBeTruthy();
});
it("explains missing ladder MMR separately from a player SC2Pulse does not know", () => {
  const response = { resolvedPulseCharacterId: true, mmr: null, region: null, gamesRestamped: 0, pulseCharacterId: "123" };
  expect(pulseRetrySummary(response)).toContain("no current ladder MMR");
  // The profile was known before this retry, so nothing new was resolved.
  expect(pulseRetrySummary({ ...response, resolvedPulseCharacterId: false })).toContain("no current ladder MMR");
  expect(pulseRetrySummary({ ...response, resolvedPulseCharacterId: false, pulseCharacterId: null })).toContain("doesn't list this player yet");
});
it.each([null, "123"])("says that SC2Pulse could not be asked, and claims nothing it did not hear (stored id %s)", async (pulseCharacterId) => {
  h.call.mockResolvedValue({ resolvedPulseCharacterId: false, mmr: null, region: "EU", gamesRestamped: 0, pulseCharacterId, isUnavailable: true });
  render(<OpponentDiagnosticsPanel diagnosticsPath="/diagnostics" retryPath="/retry" />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry SC2Pulse" })));
  const line = screen.getByText("SC2Pulse can't be reached right now. Try again in a minute.");
  expect(line.className).not.toContain("success");
});
