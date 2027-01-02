import { expect, test } from "vitest";
import { namedOpponents, printedName } from "../namedOpponents";

// Every name is made up.
const met = (id: string, name: string, games: number, displayName: string | null = null) => ({ id, name, games, displayName });
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

test("an opponent is printed under what it is confirmed or revealed as, else under the name it played", () => {
  expect(printedName(met("a", "IIIIIIII", 3, "DemoNimbus"))).toBe("DemoNimbus");
  for (const empty of [null, "", "  "]) expect(printedName(met("a", "DemoQuill", 3, empty))).toBe("DemoQuill");
});

test("a barcode without a readable name is left out, and one that is revealed stays", () => {
  const rows = [met("a", "IIlIlI", 9), met("b", "IIlIlI", 9, "lIlIlIlI"), met("c", "IIlIlI", 2, "DemoNimbus"), met("d", "DemoQuill", 1)];
  expect(ids(namedOpponents(rows))).toEqual(["c", "d"]);
});

test("accounts that print the same name give one answer: the one met most often", () => {
  const rows = [met("a", "DemoNimbus", 4), met("b", "DemoQuill", 3), met("c", "IIIIIIII", 6, "DemoNimbus"), met("d", "DemoNimbus", 6)];
  // Of two met equally often the first stays, so that a daily quiz is the same all day.
  expect(ids(namedOpponents(rows)).sort()).toEqual(["b", "c"]);
  expect(ids(namedOpponents([...rows].reverse())).sort()).toEqual(["b", "d"]);
});
