import { describe, expect, it } from "vitest";
import { toolsCatalog } from "./catalog";

describe("public tool directory", () => {
  const hrefs = (gates: Parameters<typeof toolsCatalog>[0]) => toolsCatalog(gates).flatMap(section => section.tools.map(tool => tool.href));

  it("shows the released public tools regardless of optional rollouts", () => {
    const base = hrefs({ browser: false, guides: false, reviews: false });
    expect(base).toEqual(expect.arrayContaining([
      "/arcade", "/match", "/balance", "/balance/claim", "/permit",
      "/unit-tier-lists", "/live", "/clip-wall",
    ]));
    for (const path of ["/try", "/try#balance-court", "/career", "/wrapped", "/guides", "/reviews"]) expect(base).not.toContain(path);
  });

  it("explains the Windows Agent requirement on the replay help links and the Clip Wall rollout", () => {
    const sections = toolsCatalog({ browser: false, guides: false, reviews: false });
    const replayTools = sections.find(section => section.id === "replays")?.tools;
    expect(replayTools).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "Replay Librarian", href: "/help/desktop-replay-librarian", description: expect.stringContaining("Windows Agent") }),
      expect.objectContaining({ title: "Open a replay in StarCraft II", href: "/help/desktop-tournament-replays#open-a-replay", description: expect.stringContaining("Windows Agent") }),
      expect.objectContaining({ title: "Pro Replays", href: "/help/desktop-tournament-replays#tournament-replays", description: expect.stringContaining("Windows Agent") }),
    ]));
    expect(sections.flatMap(section => section.tools).find(tool => tool.href === "/clip-wall")?.description).toContain("when public game clips are enabled");
  });

  it("exposes browser tools and public guides and reviews when their options allow them", () => {
    const all = hrefs({ browser: true, guides: true, reviews: true });
    expect(all).toEqual(expect.arrayContaining(["/try", "/try#balance-court", "/career", "/wrapped", "/guides", "/reviews"]));
    expect(new Set(all).size).toBe(all.length);
    expect(all).not.toContain("/balance/verdict");
    expect(all).not.toContain("/fight-calculator");
    expect(all).not.toContain("/arcade/scout");
  });
});
