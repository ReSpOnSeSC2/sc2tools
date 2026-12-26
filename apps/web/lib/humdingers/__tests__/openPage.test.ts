import { afterEach, expect, it, vi } from "vitest";
import { HUMDINGERS_PATH, isStaticPlayPath, openPage } from "../index";

afterEach(() => vi.unstubAllGlobals());

it("opens the game with a full page load and everything else through the router", () => {
  const assign = vi.fn(), push = vi.fn();
  vi.stubGlobal("window", { location: { assign } });
  openPage({ push }, HUMDINGERS_PATH);
  expect(assign).toHaveBeenCalledWith("/play/humdingers");
  expect(push).not.toHaveBeenCalled();
  openPage({ push }, "/app/arcade");
  expect(push).toHaveBeenCalledWith("/app/arcade");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(isStaticPlayPath("/players/x")).toBe(false);
});
