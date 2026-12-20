import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AllGamesTable } from "../AllGamesTable";
import { FiltersContext } from "@/lib/filterContext";
import { gameSourceFromQuery } from "@/lib/gameNavigation";
import { ownerNeighborPath } from "../game/GameNavigation";
import { ReportGamesModal } from "../macro/report/ReportGamesModal";

const useApiMock = vi.fn();
const apiCallMock = vi.fn();
const getTokenMock = vi.fn(async () => "test-token");
const macroPanelMock = vi.hoisted(() => vi.fn());

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    getToken: getTokenMock,
    isLoaded: true,
    isSignedIn: true,
    userId: "synthetic-owner",
  }),
}));

vi.mock("@/lib/clientApi", async original => ({
  ...await original<typeof import("@/lib/clientApi")>(),
  useApi: (...args: unknown[]) => useApiMock(...args),
  apiCall: (...args: unknown[]) => apiCallMock(...args),
}));

vi.mock("@/components/analyzer/charts/BuildOrderDualTimeline", () => ({
  BuildOrderDualTimeline: () => <div>Build order timeline</div>,
}));

vi.mock("@/components/analyzer/macro/MacroBreakdownPanel", () => ({
  // A stand-in with something to click (the real panel is portalled).
  MacroBreakdownPanel: (props: Record<string, unknown>) => {
    macroPanelMock(props);
    return (
      <div role="dialog" aria-label="Macro breakdown">
        <button type="button">Inside the macro panel</button>
      </div>
    );
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

beforeEach(() => {
  useApiMock.mockReturnValue({
    data: undefined,
    isLoading: true,
    error: null,
  });
  apiCallMock.mockResolvedValue({
    configuredPlatforms: [],
    linksByGameId: {},
  });
});

afterEach(() => {
  cleanup();
  useApiMock.mockReset();
  apiCallMock.mockReset();
  getTokenMock.mockClear();
  macroPanelMock.mockClear();
});

describe("AllGamesTable: Ask for a review", () => {
  const GAME = {
    id: "game/77",
    date: "2026-07-10T12:00:00.000Z",
    result: "Loss",
    map: "Ancient Cistern",
    my_race: "Protoss",
    opp_race: "Zerg",
    opp_strategy: "Roach timing",
    my_build: "Oracle opener",
    game_length: 720,
    macro_score: 61,
  };

  afterEach(() => vi.unstubAllEnvs());

  it("appears on an opponent dossier's rows and opens the form without expanding the row", () => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    render(<AllGamesTable games={[GAME]} opponentContext={{ pulseId: "1-S2-1-7" }} />);
    const asks = screen.getAllByRole("button", { name: "Ask for a review of this game" });
    // One compact desktop action, one full-width mobile action.
    expect(asks).toHaveLength(2);
    expect(asks[0].textContent).toContain("Review");
    fireEvent.click(asks[0]);
    expect(screen.getByRole("dialog", { name: "Ask for a replay review" })).toBeTruthy();
    expect(screen.queryByText("Build order timeline")).toBeNull();
  });

  it("typing in the form never toggles the row or loses focus", async () => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    const props = { games: [GAME], opponentContext: { pulseId: "1-S2-1-7" } };
    const { rerender } = render(<AllGamesTable {...props} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Ask for a review of this game" })[0]);
    // Let the form's own initial focus run first.
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    const question = screen.getByRole("textbox", { name: /question/i });
    question.focus();
    // Clicks inside the (portalled) form must not reach the clickable row.
    // ▾ marks an expanded row (desktop and mobile); it must stay collapsed
    // after every single click (two toggles would cancel out).
    fireEvent.mouseDown(question);
    fireEvent.click(question);
    expect(screen.queryByText("▾")).toBeNull();
    fireEvent.change(question, { target: { value: "Why did my blink all-in fail?" } });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Ask for a replay review" })).getByRole("button", { name: "Macro" }));
    expect(screen.queryByText("▾")).toBeNull();
    question.focus();
    // A re-render of the row must not reset the form's focus.
    rerender(<AllGamesTable {...props} games={[{ ...GAME }]} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(document.activeElement).toBe(question);
    expect((question as HTMLTextAreaElement).value).toBe("Why did my blink all-in fail?");
  });

  it("loads the macro breakdown on demand and keeps its clicks out of the row", async () => {
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    render(<AllGamesTable games={[GAME]} opponentContext={{ pulseId: "1-S2-1-7" }} />);
    expect(macroPanelMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: /Open macro breakdown/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Inside the macro panel" }));
    expect(screen.queryByText("▾")).toBeNull();
  });

  it("hands the row's client version to the macro breakdown for its patch era", async () => {
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    const game = { ...GAME, gameVersion: "5.0.17.98100", gameBuild: 98_100 };
    render(<AllGamesTable games={[game]} />);
    fireEvent.click(screen.getAllByRole("button", { name: /Open macro breakdown/ })[0]);
    await screen.findByRole("dialog", { name: "Macro breakdown" });
    expect(macroPanelMock).toHaveBeenLastCalledWith(expect.objectContaining({
      gameId: "game/77",
      headerMeta: expect.objectContaining({
        dateIso: GAME.date,
        gameVersion: "5.0.17.98100",
        gameBuild: 98_100,
      }),
    }));
  });

  it("offers the same review actions in personal strategy, MMR and Macro Report tables", () => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    render(<AllGamesTable games={[GAME]} />);
    expect(screen.getAllByRole("button", { name: "Ask for a review of this game" })).toHaveLength(2);
  });

  it.each(["team", "ffa", "other"] as const)("hides review actions for %s games, including inside the macro panel", async (matchFormat) => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    render(<AllGamesTable games={[{ ...GAME, matchFormat, playerCount: 4 }]} opponentContext={{ pulseId: "1-S2-1-7" }} />);
    expect(screen.queryByRole("button", { name: "Ask for a review of this game" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /Open macro breakdown/ })[0]);
    await screen.findByRole("dialog", { name: "Macro breakdown" });
    expect(macroPanelMock).toHaveBeenLastCalledWith(expect.objectContaining({ gameId: GAME.id, reviewable: false }));
  });

  it("hides review actions when legacy metadata identifies a multiplayer game", () => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    render(<AllGamesTable games={[{ ...GAME, playerCount: 4 }]} />);
    expect(screen.queryByRole("button", { name: "Ask for a review of this game" })).toBeNull();
  });

  it.each([0, 1])("posts the chosen game id from review action %i without expanding its row", async (index) => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    apiCallMock.mockImplementation(async (scopedToken: () => Promise<string | null>, path: string, init?: RequestInit) => {
      if (path !== "/v1/reviews") return { configuredPlatforms: [], linksByGameId: {} };
      expect(scopedToken).not.toBe(getTokenMock);
      expect(await scopedToken()).toBe("test-token");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal?.aborted).toBe(false);
      return { id: "request1", url: "/reviews/request1" };
    });
    render(<AllGamesTable games={[{ ...GAME, matchFormat: "1v1", playerCount: 2 }]} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Ask for a review of this game" })[index]);
    fireEvent.change(screen.getByRole("textbox", { name: /question/i }), { target: { value: "How could I have defended this roach timing better?" } });
    fireEvent.click(screen.getByRole("button", { name: "Post request" }));
    await waitFor(() => expect(apiCallMock).toHaveBeenCalledWith(expect.any(Function), "/v1/reviews", expect.objectContaining({
      method: "POST",
      body: expect.any(String),
      signal: expect.any(AbortSignal),
    })));
    const request = apiCallMock.mock.calls.find((call) => call[1] === "/v1/reviews");
    expect(JSON.parse(request![2].body)).toMatchObject({ gameId: "game/77", question: "How could I have defended this roach timing better?" });
    expect(screen.queryByText("▾")).toBeNull();
  });

  it("hides review actions while the rollout is off", () => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "off");
    render(<AllGamesTable games={[GAME]} opponentContext={{ pulseId: "1-S2-1-7" }} />);
    expect(screen.queryByRole("button", { name: "Ask for a review of this game" })).toBeNull();
  });
});

describe("AllGamesTable game analysis entry point", () => {
  it("keeps directory-only channel links out of desktop and mobile game rows", async () => {
    apiCallMock.mockResolvedValue({ configuredPlatforms: [], linksByGameId: {}, channelsByGameId: {
      "game/42": [{ perspective: "opponent", playerName: "Harstem", channels: { youtube: "https://www.youtube.com/@Harstem" } }],
    } });
    await act(async () => {
      render(<AllGamesTable games={[{ id: "game/42", date: "2026-07-10T12:00:00.000Z" }]} />);
    });
    expect(apiCallMock).toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "Visit Harstem's YouTube channel" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "POV streams" })).toBeNull();
    expect(screen.queryByLabelText("Game streams")).toBeNull();
  });
  it("labels the destination and keeps its link separate from row expansion", () => {
    useApiMock.mockReturnValue({ data: undefined, isLoading: true, error: null });
    const { container } = render(
      <AllGamesTable
        games={[
          {
            id: "game/42",
            date: "2026-07-10T12:00:00.000Z",
            result: "Win",
            map: "Ancient Cistern",
            opp_race: "Zerg",
            opp_strategy: "Roach timing",
            my_build: "Oracle opener",
            game_length: 720,
            macro_score: 81,
          },
        ]}
      />,
    );

    const mapImages = Array.from(
      container.querySelectorAll('[data-map-artwork="image"] img'),
    );
    expect(mapImages.length).toBeGreaterThanOrEqual(2);
    mapImages.forEach((image) => {
      expect(image.getAttribute("src")).toContain(
        "Ancient%20Cistern%20LE",
      );
    });

    expect(
      screen.getByRole("columnheader", { name: "Actions" }),
    ).toBeTruthy();

    const links = screen.getAllByRole("link", {
      name: /Open game analysis: timeline, mechanics, build orders, and Ghost Build/i,
    });
    expect(links).toHaveLength(2);
    links.forEach((link) => {
      expect(link.getAttribute("href")).toBe("/app/game/game%2F42");
      expect(link.textContent).toContain("Open game analysis");
    });
    expect(
      screen.getByText("Timeline · mechanics · build orders · Ghost Build"),
    ).toBeTruthy();

    links[0].addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });
    fireEvent.click(links[0]);
    expect(useApiMock.mock.calls.some(([path]) => path === "/v1/games/game%2F42/build-order")).toBe(false);

    const desktopRow = screen.getAllByText("Ancient Cistern")[0].closest("tr");
    expect(desktopRow).toBeTruthy();
    const desktopMapLabel = screen.getAllByText("Ancient Cistern")[0]
      .parentElement as HTMLElement;
    const scrollRegion = desktopMapLabel.closest(".overflow-x-auto");
    vi.spyOn(desktopMapLabel, "getBoundingClientRect").mockReturnValue({
      left: 400,
      top: 300,
      width: 160,
      height: 24,
      x: 400,
      y: 300,
      right: 560,
      bottom: 324,
      toJSON: () => ({}),
    } as DOMRect);
    expect(scrollRegion).toBeTruthy();
    expect(desktopMapLabel.getAttribute("title")).toBeNull();

    fireEvent.mouseEnter(desktopMapLabel);
    const preview = document.body.querySelector("[data-map-preview]");
    expect(preview).toBeTruthy();
    expect(container.contains(preview)).toBe(false);
    expect(scrollRegion?.contains(preview)).toBe(false);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.body.querySelector("[data-map-preview]")).toBeNull();
    fireEvent.click(desktopRow!);
    expect(useApiMock).toHaveBeenCalledWith("/v1/games/game%2F42/build-order");
  });

  it("retains opponent dossier context in desktop and mobile links", () => {
    useApiMock.mockReturnValue({ data: undefined, isLoading: true, error: null });
    render(
      <AllGamesTable
        games={[
          {
            id: "game/42",
            date: "2026-07-10T12:00:00.000Z",
            result: "Win",
            map: "Ancient Cistern",
            replayAvailable: true,
            replayFilename: "Ancient Cistern vs Barcode Rival.SC2Replay",
            replaySizeBytes: 128_000,
          },
        ]}
        opponentContext={{
          pulseId: "1-S2-1-42/alt",
          displayName: "Barcode Rival",
        }}
      />,
    );

    const links = screen.getAllByRole("link", { name: /Open game analysis:/i });
    expect(links).toHaveLength(2);
    links.forEach((link) => {
      expect(link.getAttribute("href")).toBe(
        "/app/game/game%2F42?opponent=1-S2-1-42%2Falt&opponentName=Barcode+Rival",
      );
    });
    expect(
      screen.getAllByRole("button", { name: "Download replay" }),
    ).toHaveLength(2);
  });

  it("loads visible games in one request and renders timestamped POV controls", async () => {
    apiCallMock.mockResolvedValue({
      configuredPlatforms: ["twitch", "youtube"],
      linksByGameId: {
        "game/42": [
          {
            platform: "twitch",
            perspective: "me",
            playerName: "Streamer",
            url: "https://www.twitch.tv/videos/42",
            offsetSec: 3723,
          },
          {
            platform: "youtube",
            perspective: "opponent",
            playerName: "Barcode Rival",
            url: "https://youtu.be/AbCdEf12345",
            offsetSec: 125,
          },
        ],
      },
    });

    const { container } = render(
      <AllGamesTable
        games={[
          {
            id: "game/42",
            date: "2026-07-10T12:00:00.000Z",
            result: "Win",
            map: "Ancient Cistern",
          },
        ]}
        opponentContext={{
          pulseId: "1-S2-1-42/alt",
          displayName: "Barcode Rival",
        }}
      />,
    );

    await waitFor(() => {
      expect(apiCallMock).toHaveBeenCalledWith(
        getTokenMock,
        "/v1/games/vod-links",
        {
          method: "POST",
          body: JSON.stringify({
            gameIds: ["game/42"],
            includeOpponent: true,
          }),
        },
      );
    });

    // The request can start before React commits the response to the table.
    expect(
      await screen.findByRole("columnheader", { name: "POV streams" }),
    ).toBeTruthy();
    const twitchLinks = screen.getAllByRole("link", {
      name: /Watch You POV on Twitch at 1:02:03 - Streamer/i,
    });
    expect(twitchLinks).toHaveLength(2);
    twitchLinks.forEach((link) => {
      expect(link.getAttribute("href")).toBe(
        "https://www.twitch.tv/videos/42?t=1h2m3s",
      );
      expect(link.className).toContain("text-[#9146ff]");
    });
    const youtubeLinks = screen.getAllByRole("link", {
      name: /Watch Opponent POV on YouTube at 2:05 - Barcode Rival/i,
    });
    expect(youtubeLinks).toHaveLength(2);
    youtubeLinks.forEach((link) => {
      expect(link.getAttribute("href")).toBe(
        "https://youtu.be/AbCdEf12345?t=125s",
      );
      expect(link.getAttribute("title")).toBe(
        "Watch Opponent POV on YouTube at 2:05 - Barcode Rival",
      );
      expect(link.className).toContain("text-[#ff0000]");
      expect(link.className).toContain("hover:bg-[#ff0000]/15");
      expect(link.className).toContain("focus-visible:ring-[#ff0000]");
      expect(link.className).not.toContain("text-[#9146ff]");
      expect(link.querySelector("svg.lucide-youtube")).toBeTruthy();
    });
    expect(screen.getAllByText("You")).toHaveLength(2);
    expect(screen.getAllByText("Opp")).toHaveLength(2);

    const desktopRow = container.querySelector(
      'tr[data-game-row-id="game/42"]',
    );
    expect(desktopRow).toBeTruthy();
    fireEvent.click(desktopRow!);
    expect(container.querySelector('tbody td[colspan="11"]')).toBeTruthy();
  });

  it("falls back to the visible date range without adding an empty column", async () => {
    apiCallMock
      .mockRejectedValueOnce(
        Object.assign(new Error("POST route not deployed"), { status: 404 }),
      )
      .mockResolvedValueOnce({
        configuredPlatforms: ["twitch"],
        linksByGameId: {},
      });

    render(
      <AllGamesTable
        games={[
          {
            id: "game/42",
            date: "2026-07-10T12:00:00.000Z",
            result: "Win",
            map: "Ancient Cistern",
          },
        ]}
        opponentContext={{ pulseId: "1-S2-1-42/alt" }}
      />,
    );

    await waitFor(() => {
      expect(apiCallMock).toHaveBeenNthCalledWith(
        2,
        getTokenMock,
        "/v1/games/vod-links?since=2026-07-10T12%3A00%3A00.000Z&until=2026-07-10T12%3A00%3A00.000Z&includeOpponent=1&oppPulseId=1-S2-1-42%2Falt",
      );
    });
    expect(
      screen.queryByRole("columnheader", { name: "POV streams" }),
    ).toBeNull();
  });

  it("handles reserved-property game ids before enrichment arrives", () => {
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    apiCallMock.mockImplementation(() => new Promise(() => {}));

    render(
      <AllGamesTable
        games={[
          {
            id: "constructor",
            date: "2026-07-10T12:00:00.000Z",
            result: "Win",
            map: "Ancient Cistern",
          },
        ]}
      />,
    );

    expect(
      screen.queryByRole("columnheader", { name: "POV streams" }),
    ).toBeNull();
    expect(screen.getAllByRole("link", { name: /Open game analysis:/i }))
      .toHaveLength(2);
  });
});

describe("AllGamesTable build check-in marker", () => {
  const BASE = {
    id: "game/88",
    date: "2026-07-11T12:00:00.000Z",
    result: "Win",
    map: "Ancient Cistern",
    my_race: "Protoss",
    opp_race: "Zerg",
    opp_strategy: "Roach timing",
    my_build: "DT into 3 Gate",
    game_length: 720,
  };

  it("marks rows whose build comes from a confirmed check-in", () => {
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    render(
      <AllGamesTable
        games={[
          { ...BASE, build_planned: true, detected_build: "PvZ - Macro Transition (Unclassified)" },
          { ...BASE, id: "game/89", build_planned: false, detected_build: null },
        ]}
      />,
    );
    const badges = screen.getAllByTestId("planned-badge");
    // One planned game: a desktop row plus its mobile card.
    expect(badges).toHaveLength(2);
    expect(badges[0].getAttribute("title")).toBe(
      "Replay classified as PvZ - Macro Transition (Unclassified)",
    );
    expect(screen.getByText("Detected · PvZ - Macro Transition (Unclassified)")).toBeTruthy();
  });

  it("shows a different replay opener on mobile without needing to hover", () => {
    useApiMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    const blink = "PvT - 2 Gate Blink (Fast 3rd Nexus)";
    const game = { ...BASE, opp_race: "Terran", my_build: "PvT - Phoenix into Robo", build_planned: true };
    const { rerender } = render(<AllGamesTable games={[{ ...game, detected_build: blink }]} />);
    expect(screen.getByText(`Detected · ${blink}`)).toBeTruthy();
    rerender(<AllGamesTable games={[{ ...game, detected_build: game.my_build }]} />);
    expect(screen.queryByText(/^Detected ·/)).toBeNull();
  });
});

it("discloses that a non-date sort applies only to the current replay page", () => {
  render(<AllGamesTable games={[{ id: "one", map: "Alcyone", date: "2026-10-22" }]} pageLocalSort />);
  expect(screen.queryByText(/Sorting applies/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Map/ }));
  expect(screen.getByRole("status").textContent).toBe("Sorting applies to this game only");
});

it("uses the actual global cohort and keeps mobile opponent links outside the disclosure button", () => {
  window.history.replaceState(null, "", "/app/macro?keep=1#leaks");
  render(<FiltersContext.Provider value={{ filters: { race: "P", opp_race: "Z", since: "2026-10-01", map: "Alcyone", build: "Blink" }, dbRev: 0, bumpRev: vi.fn(), setFilters: vi.fn(), seasons: [] }}>
    <AllGamesTable games={[{ id: "one", opponent: "Known Rival", opponent_pulse_id: "rival-123", date: "2026-10-20" }]} />
  </FiltersContext.Provider>);
  const link = screen.getAllByRole("link", { name: /Open game analysis:/i })[0];
  const source = gameSourceFromQuery(Object.fromEntries(new URL(link.getAttribute("href")!, "https://sc2tools.test").searchParams))!;
  expect(source.href).toBe("/app/macro?keep=1#leaks");
  expect(Object.fromEntries(new URL(ownerNeighborPath("one", "all", source), "https://sc2tools.test").searchParams)).toMatchObject({ scope: "all", race: "P", opp_race: "Z", since: "2026-10-01", map: "Alcyone", build: "Blink" });
  const rivalLinks = screen.getAllByRole("link", { name: "Known Rival" });
  for (const rival of rivalLinks) expect(rival.closest("button")).toBeNull();
  const toggle = screen.getByRole("button", { name: "Toggle build order" });
  rivalLinks[1].addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(rivalLinks[1]);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle); expect(toggle.getAttribute("aria-expanded")).toBe("true");
  window.history.replaceState(null, "", "/");
});

it("carries the exact report drill cohort through its real games modal", () => {
  window.history.replaceState(null, "", "/app/macro#leaks");
  useApiMock.mockImplementation((path: string | null) => ({ data: path?.startsWith("/v1/games-list") ? { total: 1, games: [{ id: "drill-game", opponent: "Rival", date: "2026-10-20" }] } : undefined, isLoading: false }));
  render(<FiltersContext.Provider value={{ filters: { race: "P", opp_race: "Z" }, dbRev: 0, bumpRev: vi.fn(), setFilters: vi.fn(), seasons: [] }}>
    <ReportGamesModal drill={{ title: "Supply blocks", params: { leak: "Supply blocks", opp_race: "T", macro_max: 70 } }} onClose={vi.fn()} />
  </FiltersContext.Provider>);
  const href = screen.getAllByRole("link", { name: /Open game analysis:/i })[0].getAttribute("href")!;
  const source = gameSourceFromQuery(Object.fromEntries(new URL(href, "https://sc2tools.test").searchParams))!;
  expect(source.href).toBe("/app/macro#leaks");
  expect(Object.fromEntries(new URL(ownerNeighborPath("drill-game", "all", source), "https://sc2tools.test").searchParams)).toEqual({ scope: "all", race: "P", opp_race: "T", leak: "Supply blocks", macro_max: "70" });
  window.history.replaceState(null, "", "/");
});

it("expands only the selected repeated session membership while retaining real game IDs and nullable rows", async () => {
  const games = [{ id: "duplicate-real-id", date: "2026-10-27T04:00:00.000Z" }, { id: "duplicate-real-id", date: "2026-10-27T04:00:00.000Z" }, { id: null, date: "2026-10-27T04:00:00.000Z" }];
  const view = render(<AllGamesTable games={games} rowKey={(_game, index) => `membership:${index}`} pageLocalSort />);
  await act(async () => { await Promise.resolve(); });
  const table = view.container.querySelector("table");
  if (!table) throw new Error("Desktop games table is missing");
  const rows = table.querySelectorAll("tbody > tr[data-game-row-id]");
  expect(rows).toHaveLength(3);
  fireEvent.click(rows[0]);
  expect(table.tBodies[0].children).toHaveLength(4);
  expect(rows[0].textContent).toContain("▾"); expect(rows[1].textContent).toContain("▸");
  const analysisLinks = Array.from(view.container.querySelectorAll('a[href*="/app/game/"]'));
  expect(analysisLinks.length).toBeGreaterThan(0);
  expect(analysisLinks.every(link => link.getAttribute("href")?.includes("duplicate-real-id"))).toBe(true);
  expect(rows[2].getAttribute("data-game-row-id")).toBe("");
  fireEvent.click(rows[1]);
  expect(table.tBodies[0].children).toHaveLength(4);
  expect(rows[0].textContent).toContain("▸"); expect(rows[1].textContent).toContain("▾");
});
