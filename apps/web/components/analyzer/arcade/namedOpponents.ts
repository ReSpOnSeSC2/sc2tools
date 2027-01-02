import { isBarcodeName } from "@/lib/barcodeName";
import type { ArcadeOpponent } from "./types";

type Named = Pick<ArcadeOpponent, "name" | "displayName">;

/** The name a quiz prints for an opponent: what a barcode is confirmed or revealed as, else the name it played under. */
export function printedName(opponent: Named): string {
  return opponent.displayName?.trim() || opponent.name;
}

/**
 * The opponents a quiz can put side by side as answers, which the player
 * tells apart by name alone. A barcode with no readable name is left out.
 * Where several accounts print the same name, the one met most often stays.
 *
 * Example: `IIIIIIII` (9 games), `DemoNimbus` (4 games) and a barcode revealed
 * as `DemoNimbus` (6 games) give one opponent, the revealed barcode.
 */
export function namedOpponents<T extends Named & Pick<ArcadeOpponent, "games">>(opponents: readonly T[]): T[] {
  const byName = new Map<string, T>();
  for (const opponent of opponents) {
    const name = printedName(opponent);
    if (isBarcodeName(name)) continue;
    const kept = byName.get(name);
    if (!kept || opponent.games > kept.games) byName.set(name, opponent);
  }
  return [...byName.values()];
}
