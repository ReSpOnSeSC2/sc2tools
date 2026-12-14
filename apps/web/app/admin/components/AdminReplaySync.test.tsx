import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ReplaySyncStatusCard, type ReplaySyncStatus } from "@/components/replaySync/ReplaySyncStatus";
import { AdminReplaySync } from "./AdminReplaySync";

const mocks = vi.hoisted(() => ({
  post: vi.fn(), get: vi.fn(), mutate: vi.fn(), getToken: vi.fn(), admin: "admin",
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: mocks.admin, getToken: mocks.getToken }) }));
vi.mock("@/lib/clientApi", () => ({ useApi: mocks.get, apiCall: mocks.post }));
const later = "2999-06-01T12:00:00Z";
const idle: ReplaySyncStatus = { activeRun: null, nextEligibleAt: null, override: null };
const active = { id: "run-1", startedAt: "2026-12-13T00:00:00Z", updatedAt: "2026-12-13T00:20:00Z", stalled: true };
const grant: ReplaySyncStatus = { ...idle, override: { mode: "force", expiresAt: later } };

function status(data: unknown, previous = false) {
  mocks.get.mockReturnValue({ data, isPreviousData: previous, mutate: mocks.mutate });
}
function reason(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Reason for approval" }), { target: { value } });
}
const review = () => screen.getByRole("button", { name: "Review one-time override" }) as HTMLButtonElement;
const confirm = () => fireEvent.click(screen.getByRole("button", { name: "Approve one run" }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.admin = "admin";
  status(idle);
});
afterEach(cleanup);

describe("replay library status", () => {
  it("uses only the owner status endpoint and reflects cooldown, active run and one-use approval", () => {
    const view = render(<ReplaySyncStatusCard />);
    expect(mocks.get.mock.calls[0][0]).toBe("/v1/replay-sync/status");
    expect(screen.getByText("Ready for an incremental re-sync")).toBeTruthy();
    status({ ...idle, nextEligibleAt: later });
    view.rerender(<ReplaySyncStatusCard />);
    expect(screen.getByText(/Next re-sync available/).textContent).toContain("2999");
    status({ ...idle, activeRun: { ...active, stalled: false } });
    view.rerender(<ReplaySyncStatusCard />);
    expect(screen.getByText("Re-sync in progress")).toBeTruthy();
    status(grant);
    view.rerender(<ReplaySyncStatusCard />);
    expect(screen.getByText(/Reprocess every eligible replay/)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh re-sync status" }));
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("withholds overrides while a previous user is cached or the new response is incomplete", () => {
    status(idle, true);
    const view = render(<AdminReplaySync userId="user/a" />);
    expect(screen.queryByRole("textbox")).toBeNull();
    status({ activeRun: null });
    view.rerender(<AdminReplaySync userId="user/a" />);
    expect(screen.getByRole("alert").textContent).toContain("Couldn’t verify");
    expect(screen.queryByRole("textbox")).toBeNull();
    status(grant);
    view.rerender(<AdminReplaySync userId="user/a" />);
    expect(screen.getByText(/must be used or expire/)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("administrator re-sync approval", () => {
  it("allows a self-override only with a trimmed audit reason and final confirmation", async () => {
    const early = { ...idle, override: { mode: "incremental", expiresAt: later } };
    mocks.post.mockResolvedValueOnce(early);
    render(<AdminReplaySync userId="admin" />);
    expect(review().disabled).toBe(true);
    reason(" abc   ");
    expect(review().disabled).toBe(true);
    reason("  Restore after failed import  ");
    fireEvent.click(review());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(review());
    confirm();
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(early, { revalidate: false }));
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(mocks.post.mock.calls[0][1]).toBe("/v1/admin/users/admin/replay-sync/override");
    expect(JSON.parse(mocks.post.mock.calls[0][2].body)).toEqual({ mode: "incremental", reason: "Restore after failed import" });
  });

  it("requires an explicit supersession and posts the reviewed ID on a forced reprocess", async () => {
    status({ ...idle, activeRun: active });
    mocks.post.mockResolvedValueOnce(grant);
    render(<AdminReplaySync userId="user/a" />);
    expect(mocks.get.mock.calls[0][0]).toBe("/v1/admin/users/user%2Fa/replay-sync");
    expect(screen.getByText("Re-sync stalled")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "force" } });
    reason("Parser migration");
    expect(review().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Supersede the stalled run/ }));
    fireEvent.click(review());
    expect(screen.getByText(/existing run will lose authorization/)).toBeTruthy();
    confirm();
    await waitFor(() => expect(mocks.post).toHaveBeenCalledOnce());
    const [, path, request] = mocks.post.mock.calls[0];
    expect(path).toBe("/v1/admin/users/user%2Fa/replay-sync/override");
    expect(request.method).toBe("POST");
    expect(JSON.parse(request.body)).toEqual({ mode: "force", reason: "Parser migration", supersedeRunId: active.id });
  });

  it("refuses to supersede a replacement run and clears approval drafts across accounts", () => {
    status({ ...idle, activeRun: active });
    const view = render(<AdminReplaySync userId="first" />);
    reason("Run recovery");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(review());
    status({ ...idle, activeRun: { ...active, id: "run-2" } });
    view.rerender(<AdminReplaySync userId="first" />);
    confirm();
    expect(screen.getByRole("alert").textContent).toContain("changed during review");
    expect(review().disabled).toBe(true);
    expect(mocks.post).not.toHaveBeenCalled();
    view.rerender(<AdminReplaySync userId="second" />);
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
  });

  it("refreshes after a conflict and never reports success on a failed approval", async () => {
    mocks.post.mockRejectedValueOnce({ status: 409 });
    render(<AdminReplaySync userId="user" />);
    reason("Stalled upgrade");
    fireEvent.click(review());
    confirm();
    expect((await screen.findByRole("alert")).textContent).toContain("approval changed");
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(screen.queryByText("One run approved")).toBeNull();
  });
});
