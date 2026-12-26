import { describe, expect, it } from "vitest";
import {
  MOBILE_TAB_KEYS,
  NAV_ENTRIES,
  isAnalyzerPath,
  isAppSurfacePath,
  isProtectedSurfacePath,
  matchSurface,
  surfaceTitle,
} from "../appNav";

describe("app surface matching", () => {
  it.each([
    "/app",
    "/app/replays",
    "/app/opponents",
    "/app/opponents/1-S2-1-99",
    "/app/game/g1",
    "/builds",
    "/builds/my-opener",
    "/community",
    "/community/builds/slug",
    "/devices",
    "/settings",
    "/admin",
    "/admin/users/42",
    "/coaching",
  ])("claims %s for the app chrome", (pathname) => {
    expect(isAppSurfacePath(pathname)).toBe(true);
  });

  it.each([
    "/",
    "/download",
    "/donate",
    "/welcome",
    "/legal/privacy",
    "/p/handle",
    "/p/handle/replays",
    "/players/reaver-7a6b5c4d3e/replays",
    "/players/reaver-7a6b5c4d3e/replays/game-1",
    "/definitions",
    "/tools",
    "/live",
    "/sign-in",
    "/overlay/token",
    "/guides",
    "/guides/pvz/stargate-into-glaives",
    "/meta",
    null,
  ])("leaves %s on the marketing shell", (pathname) => {
    expect(isAppSurfacePath(pathname)).toBe(false);
  });

  it("does not let a lookalike prefix borrow the chrome", () => {
    // /application and /buildsomething are not app surfaces.
    expect(isAppSurfacePath("/application")).toBe(false);
    expect(isAppSurfacePath("/buildsomething")).toBe(false);
    expect(isAppSurfacePath("/community-guidelines")).toBe(false);
  });

  it("resolves the longest matching entry", () => {
    expect(matchSurface("/app/opponents/1-S2-1-99")?.entry.key).toBe("opponents");
    expect(matchSurface("/community/builds/slug")?.entry.key).toBe("community");
    expect(matchSurface("/app")?.entry.key).toBe("today");
  });

  it("flags detail pages and points back at their section root", () => {
    const dossier = matchSurface("/app/opponents/1-S2-1-99");
    expect(dossier?.isDetail).toBe(true);
    expect(dossier?.backHref).toBe("/app/opponents");
    expect(dossier?.backEntry.label).toBe("Opponents");

    const list = matchSurface("/app/opponents");
    expect(list?.isDetail).toBe(false);

    // The per-game replay is a leaf of the analyzer, not its own destination.
    const game = matchSurface("/app/game/g1");
    expect(game?.entry.key).toBe("today");
    expect(game?.backHref).toBe("/app");
    expect(game?.backEntry.label).toBe("Today");
    expect(surfaceTitle("/app/game/g1")).toBe("Today");
  });

  it("titles each surface from its nav label", () => {
    expect(surfaceTitle("/app/replays")).toBe("Replays");
    expect(surfaceTitle("/settings")).toBe("Settings");
    expect(surfaceTitle("/devices")).toBe("Devices");
    expect(surfaceTitle("/builds/anything")).toBe("Build library");
    expect(surfaceTitle("/admin/users")).toBe("Admin");
    expect(surfaceTitle("/coaching")).toBe("Coaching");
  });

  it("separates public surfaces from the per-user ones", () => {
    expect(isProtectedSurfacePath("/app/replays")).toBe(true);
    expect(isProtectedSurfacePath("/settings")).toBe(true);
    expect(isProtectedSurfacePath("/app/macro")).toBe(true);
    expect(isProtectedSurfacePath("/coaching")).toBe(true);
    expect(isProtectedSurfacePath("/guides")).toBe(false);
    expect(isProtectedSurfacePath("/live")).toBe(false);
    expect(isProtectedSurfacePath("/community/builds/slug")).toBe(false);
  });

  it("links public Streams immediately after Build library and after Builds in the tab bar", () => {
    const index = NAV_ENTRIES.findIndex((entry) => entry.key === "builds-library");
    expect(NAV_ENTRIES[index + 1]).toMatchObject({ key: "live", href: "/live", label: "Streams", publicRoute: true, ownChrome: true });
    expect(MOBILE_TAB_KEYS[MOBILE_TAB_KEYS.indexOf("builds") + 1]).toBe("live");
    expect(matchSurface("/live")).toBeNull();
  });

  it("scopes analyzer-only concerns to /app", () => {
    expect(isAnalyzerPath("/app")).toBe(true);
    expect(isAnalyzerPath("/app/macro")).toBe(true);
    expect(isAnalyzerPath("/app/replays")).toBe(true);
    expect(isAnalyzerPath("/settings")).toBe(false);
    expect(isAnalyzerPath("/builds")).toBe(false);
  });

  it("keeps every nav key unique and every mobile tab real", () => {
    const keys = NAV_ENTRIES.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of MOBILE_TAB_KEYS) {
      expect(keys).toContain(key);
    }
  });

  it("links the public guides without making them an app surface", () => {
    const guides = NAV_ENTRIES.find((entry) => entry.href === "/guides");
    expect(guides).toMatchObject({
      key: "guides",
      label: "Guides",
      group: "utility",
      publicRoute: true,
      guidesFlag: true,
      ownChrome: true,
    });
    for (const pathname of ["/guides", "/guides/pvz/stargate-into-glaives"]) {
      expect(isAppSurfacePath(pathname)).toBe(false);
      expect(isProtectedSurfacePath(pathname)).toBe(false);
      expect(matchSurface(pathname)).toBeNull();
    }
    expect(surfaceTitle("/guides")).toBe("SC2 Tools");
    expect(MOBILE_TAB_KEYS).not.toContain("guides");
  });

  it("links the tools directory without claiming it for the account shell", () => {
    expect(NAV_ENTRIES.find(entry => entry.key === "tools")).toMatchObject({ href: "/tools", publicRoute: true, ownChrome: true });
    expect(isProtectedSurfacePath("/tools")).toBe(false);
    expect(matchSurface("/tools")).toBeNull();
    expect(MOBILE_TAB_KEYS).not.toContain("tools");
  });

  it("gives Humdingers a tab on desktop and phone without claiming its page for the app chrome", () => {
    expect(NAV_ENTRIES.find((entry) => entry.key === "humdingers"))
      .toMatchObject({ href: "/play/humdingers", label: "Humdingers", group: "play", ownChrome: true });
    expect(NAV_ENTRIES.find((entry) => entry.key === "humdingers")?.publicRoute).toBeUndefined();
    expect(MOBILE_TAB_KEYS).toContain("humdingers");
    expect(isAppSurfacePath("/play/humdingers")).toBe(false);
    expect(matchSurface("/play/humdingers")).toBeNull();
  });

  it("links Stream Studio as a shortcut that never claims a route", () => {
    const studio = NAV_ENTRIES.find((entry) => entry.key === "stream-studio");
    expect(studio).toMatchObject({
      href: "/settings?tab=overlay",
      label: "Stream Studio",
      group: "utility",
      shortcut: true,
    });
    // /settings stays Settings: title, active entry and protection.
    expect(matchSurface("/settings")?.entry.key).toBe("settings");
    expect(surfaceTitle("/settings")).toBe("Settings");
    expect(isProtectedSurfacePath("/settings")).toBe(true);
    expect(MOBILE_TAB_KEYS).not.toContain("stream-studio");
  });

  it("keeps Coaching in the shared nav model behind its membership gate", () => {
    expect(isAppSurfacePath("/coaching")).toBe(true);
    expect(matchSurface("/coaching")?.entry.key).toBe("coaching");
    const coaching = NAV_ENTRIES.find((entry) => entry.href === "/coaching");
    expect(coaching).toMatchObject({
      key: "coaching",
      label: "Coaching",
      group: "utility",
      coachingOnly: true,
    });
    expect(MOBILE_TAB_KEYS).not.toContain("coaching");
  });
});
