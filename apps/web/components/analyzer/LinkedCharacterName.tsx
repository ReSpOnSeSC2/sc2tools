import { UserRound } from "lucide-react";
import { formatNumber } from "@/lib/i18n/format";
import { isBarcodeName } from "@/lib/sc2pulse";
import type { OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";

/** A character record and a behavioral ranking are mutually exclusive. */
export function linkedCharacterName(response: OpponentIdentityCandidatesResponse) {
  const { identity, eligibility, candidates } = response;
  if (response.status !== "linked_identity" || !Array.isArray(candidates) || candidates.length
    || eligibility?.isBarcode !== true || eligibility.eligible !== true
    || !identity || typeof identity.name !== "string") return null;
  const name = identity.name.trim();
  if (!name || isBarcodeName(name) || /^unknown$/i.test(name)) return null;
  if (identity.source === "reviewed") return { name, source: "Reviewed identity for this character" };
  if (identity.source !== "previous_name") return null;
  const { games } = identity;
  if (games !== undefined && (!Number.isSafeInteger(games) || games < 1)) return null;
  const count = games ? ` · ${formatNumber(games)} ${games === 1 ? "game" : "games"}` : "";
  return { name, source: `Previous name on this character${count}` };
}

export function LinkedCharacterName({ record, tentative }: {
  record: NonNullable<ReturnType<typeof linkedCharacterName>>;
  tentative?: boolean;
}) {
  return (
    <div role="status" className="flex min-w-0 items-start gap-2 text-caption text-text-muted [overflow-wrap:anywhere]">
      <UserRound aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-accent-cyan" />
      <div className="min-w-0">
        <strong className="block text-body font-semibold text-text"><bdi>{record.name}</bdi></strong>
        <span>{record.source}</span>
        {tentative ? <span className="block text-warning">Tentative SC2Pulse lookup. The live opponent may be a different character.</span> : null}
      </div>
    </div>
  );
}
