// @ts-nocheck
"use strict";

const { GameVodLinksService } = require("../src/services/gameVodLinks");

const GAMES = [{ gameId: "g1" }, { gameId: "g2" }];
const nobodyWithheld = async (players) => players.map(() => false);

function twitch(perspective, id, name = "Player") {
  return {
    platform: "twitch",
    perspective,
    playerName: name,
    url: `https://www.twitch.tv/videos/${id}?t=1h2m3s`,
    offsetSec: 3723,
    videoId: id,
  };
}

describe("GameVodLinksService", () => {
  test("does not query or return generic channels when no game recording matched", async () => {
    const channelsByGameId = { g1: [{ perspective: "opponent", playerName: "Harstem", channels: { youtube: "https://www.youtube.com/@Harstem" } }] };
    const playerChannels = { resolveForGames: jest.fn(async () => ({ channelsByGameId })) };
    const service = new GameVodLinksService({
      archives: { resolveForGames: jest.fn(async () => { throw new Error("archives unavailable"); }) },
      playerChannels,
    });
    const result = await service.resolveForGames("u1", GAMES, { includeOpponent: false });
    expect(playerChannels.resolveForGames).not.toHaveBeenCalled();
    expect(result.linksByGameId.g1).toEqual([]);
    expect(result).not.toHaveProperty("channelsByGameId");
  });

  test("channel discovery is independent of timestamped game recordings", async () => {
    const service = new GameVodLinksService({
      archives: { resolveForGames: jest.fn(async () => ({ linksByGameId: { g1: [twitch("me", "11")] } })) },
      playerChannels: { resolveForGames: jest.fn(async () => { throw new Error("directory unavailable"); }) },
    });
    const result = await service.resolveForGames("u1", GAMES);
    expect(result.linksByGameId.g1).toHaveLength(1);
    expect(result.linksByGameId.g1[0]).toMatchObject({ url: "https://www.twitch.tv/videos/11?t=1h2m3s", offsetSec: 3723 });
    expect(result).not.toHaveProperty("channelsByGameId");
  });

  test("merges both sources while keeping one icon per platform and POV", async () => {
    const archives = {
      resolveForGames: jest.fn(async () => ({
        configuredPlatforms: ["youtube", "twitch"],
        linksByGameId: { g1: [twitch("me", "11", "You")] },
      })),
    };
    const pulseMatches = {
      resolveForGames: jest.fn(async () => ({
        linksByGameId: {
          g1: [
            twitch("me", "11", "MyTag"),
            twitch("opponent", "22", "Opponent"),
          ],
        },
      })),
    };
    const service = new GameVodLinksService({ archives, pulseMatches, withheldAccounts: nobodyWithheld });

    const result = await service.resolveForGames("u1", GAMES, {
      includeOpponent: true,
    });

    expect(archives.resolveForGames).toHaveBeenCalledWith("u1", GAMES, {
      includeOpponent: true,
    });
    expect(pulseMatches.resolveForGames).toHaveBeenCalledWith(GAMES);
    expect(result.configuredPlatforms).toEqual(["twitch", "youtube"]);
    expect(result.linksByGameId.g1).toEqual([
      twitch("me", "11", "You"),
      twitch("opponent", "22", "Opponent"),
    ]);
    expect(result.linksByGameId.g2).toEqual([]);
  });

  test("leaves out a barcode's side where its account may not be named, and keeps the user's own", async () => {
    const game = (gameId, displayName, pulseId) => ({ gameId, opponent: { displayName, pulseId, pulseCharacterId: `9${pulseId.at(-1)}` } });
    const games = [
      game("g1", "IIIIIIIIIIII", "2-S2-1-1"), game("g2", "lIlIlIlI", "2-S2-1-2"), game("g3", "Nimbus", "2-S2-1-3"), game("g4", "IIIIIIIIIIII", "2-S2-1-4"),
    ];
    const withheldAccounts = jest.fn(async () => [true, false]);
    const both = [twitch("me", "11"), twitch("opponent", "22")];
    const service = new GameVodLinksService({
      archives: { resolveForGames: async () => ({ linksByGameId: { g1: [both[0]], g2: both, g3: both, g4: [both[0]] } }) },
      pulseMatches: { resolveForGames: async () => ({ linksByGameId: { g1: [both[1]] } }) },
      withheldAccounts,
    });
    const { linksByGameId } = await service.resolveForGames("u1", games, { includeOpponent: true });
    expect({ ...linksByGameId }).toEqual({ g1: [both[0]], g2: both, g3: both, g4: [both[0]] });
    // Asked only about the barcodes that have a recording of their side.
    expect(withheldAccounts.mock.calls).toEqual([[[
      [{ toonHandle: "2-S2-1-1", pulseCharacterId: "91" }], [{ toonHandle: "2-S2-1-2", pulseCharacterId: "92" }],
    ]]]);
    withheldAccounts.mockClear();
    await service.resolveForGames("u1", [games[2], games[3]], { includeOpponent: true });
    expect(withheldAccounts).not.toHaveBeenCalled();
  });

  test("a readable name keeps its own channel's recording where the account may not be followed, and not SC2Pulse's", async () => {
    const opponent = { displayName: "Nimbus", toonHandle: "2-S2-1-3", pulseCharacterId: "93" };
    const own = twitch("me", "11"), listed = twitch("opponent", "22"), indexed = twitch("opponent", "33");
    const linksWith = async (withheldAccounts) => {
      const service = new GameVodLinksService({
        archives: { resolveForGames: async () => ({ linksByGameId: { g1: [own, listed], g2: [own] } }) },
        pulseMatches: { resolveForGames: async () => ({ linksByGameId: { g1: [indexed], g2: [indexed] } }) },
        withheldAccounts,
      });
      const { linksByGameId } = await service.resolveForGames("u1", [{ gameId: "g1", opponent }, { gameId: "g2", opponent }], { includeOpponent: true });
      return { ...linksByGameId };
    };
    expect(await linksWith(nobodyWithheld)).toEqual({ g1: [own, listed], g2: [own, indexed] });
    const withheldAccounts = jest.fn(async () => [true]);
    expect(await linksWith(withheldAccounts)).toEqual({ g1: [own, listed], g2: [own] });
    // Asked only where SC2Pulse's index has something that no archive had.
    expect(withheldAccounts.mock.calls).toEqual([[[[{ toonHandle: "2-S2-1-3", pulseCharacterId: "93" }]]]]);
    // Without the check nobody is vouched for.
    expect(await linksWith(undefined)).toEqual({ g1: [own, listed], g2: [own] });
  });

  test("does not query SC2Pulse when opponent enrichment was not requested", async () => {
    const archives = {
      resolveForGames: jest.fn(async () => ({ linksByGameId: {} })),
    };
    const pulseMatches = { resolveForGames: jest.fn() };
    const service = new GameVodLinksService({ archives, pulseMatches });

    await service.resolveForGames("u1", GAMES, { includeOpponent: false });

    expect(pulseMatches.resolveForGames).not.toHaveBeenCalled();
  });

  test("one upstream failure cannot hide the other source's links", async () => {
    const logger = { warn: jest.fn() };
    const archives = {
      resolveForGames: jest.fn(async () => {
        throw new Error("youtube changed");
      }),
    };
    const pulseMatches = {
      resolveForGames: jest.fn(async () => ({
        linksByGameId: { g1: [twitch("opponent", "22", "Opponent")] },
      })),
    };
    const service = new GameVodLinksService({
      archives,
      pulseMatches,
      withheldAccounts: nobodyWithheld,
      log: logger,
    });

    const result = await service.resolveForGames("u1", GAMES, {
      includeOpponent: true,
    });

    expect(result.linksByGameId.g1).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ source: "archives" }),
      "game_vod_source_failed",
    );
  });

  test("drops malformed or cross-platform URLs at the merge boundary", async () => {
    const archives = {
      resolveForGames: jest.fn(async () => ({
        linksByGameId: {
          g1: [
            { ...twitch("me", "11"), url: "https://evil.example/videos/11" },
            {
              platform: "youtube",
              perspective: "opponent",
              playerName: "Opponent",
              url: "https://www.youtube.com/watch?v=abcdefghijk&t=5s",
              offsetSec: 5,
            },
          ],
        },
      })),
    };
    const service = new GameVodLinksService({ archives });

    const result = await service.resolveForGames("u1", [GAMES[0]]);

    expect(result.linksByGameId.g1).toEqual([
      expect.objectContaining({ platform: "youtube", perspective: "opponent" }),
    ]);
  });

  test("treats reserved JavaScript property names as ordinary game ids", async () => {
    const source = Object.create(null);
    source.constructor = [twitch("me", "11", "You")];
    source.__proto__ = [twitch("opponent", "22", "Opponent")];
    const service = new GameVodLinksService({
      archives: {
        resolveForGames: jest.fn(async () => ({ linksByGameId: source })),
      },
    });

    const result = await service.resolveForGames("u1", [
      { gameId: "constructor" },
      { gameId: "__proto__" },
    ]);

    expect(result.linksByGameId.constructor).toHaveLength(1);
    expect(result.linksByGameId.__proto__).toHaveLength(1);
    expect(Object.getPrototypeOf(result.linksByGameId)).toBeNull();
  });
});
