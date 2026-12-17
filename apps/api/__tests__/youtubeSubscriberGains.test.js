"use strict";

const { getYoutubeSubscriberCount } = require("../src/services/platformOauthClients");
const { reconcileSubscriberGain } = require("../src/services/youtubeSubscriberGains");

describe("YouTube live subscriber totals", () => {
  test.each([
    ["353", false, "linked", 353],
    ["0", false, "linked", 0],
    ["999", false, "linked", 999],
    ["1000", false, "linked", null],
    ["12300", false, "linked", null],
    ["354", true, "linked", null],
    ["354", false, "other-channel", null],
    ["", false, "linked", null],
    [undefined, false, "linked", null],
  ])("checks visibility, precision and linked identity for %s hidden=%s channel=%s", async (subscriberCount, hiddenSubscriberCount, id, expected) => {
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify({
      items: [{ id, statistics: { subscriberCount, hiddenSubscriberCount } }],
    })));
    expect(await getYoutubeSubscriberCount("mock", "linked", fetchImpl)).toBe(expected);
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/www\.googleapis\.com\/youtube\/v3\/channels\?mine=true&part=id%2Cstatistics/),
      expect.objectContaining({ headers: { Authorization: "Bearer mock" } }),
    );
  });

  /** @param {Array<[number|null|undefined, number?, number?]>} samples */
  function gains(samples) {
    let previous = null;
    let now = 1_000_000;
    const result = [];
    for (const [total, named = 0, elapsed = 30_000] of samples) {
      now += elapsed;
      const { sample, event } = reconcileSubscriberGain(previous, total, named, now);
      if (event) result.push(event.user);
      previous = sample;
    }
    return result;
  }

  test("waits for both feeds and counts only unmatched gains", () => {
    expect(gains([[350], [353, 1], [353, 1], [353]])).toEqual(["+1 subscriber"]);
    expect(gains([[350], [350, 1], [351], [351]])).toEqual([]);
    expect(gains([[350], [352], [352, 2], [352]])).toEqual([]);
    expect(gains([[350], [353], [355], [355], [355]])).toEqual(["+3 subscribers", "+2 subscribers"]);
  });

  test("ignores drops, retracted gains, hidden totals and offline gaps", () => {
    expect(gains([[350], [353], [350], [350], [349]])).toEqual([]);
    expect(gains([[350], [353], [352], [352]])).toEqual(["+2 subscribers"]);
    expect(gains([[350], [351], [null], [356], [356]])).toEqual([]);
    expect(gains([[350], [353], [355, 0, 300_000], [355]])).toEqual([]);
  });

  test("survives a transient statistics failure without counting newly available names twice", () => {
    expect(gains([[350], [353], [undefined], [353]])).toEqual(["+3 subscribers"]);
    expect(gains([[350], [353], [undefined, 1], [353]])).toEqual(["+2 subscribers"]);
    expect(gains([[350], [undefined, 1], [351], [351]])).toEqual([]);
  });
});
