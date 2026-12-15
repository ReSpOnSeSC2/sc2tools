import { isBarcodeName } from "@/lib/sc2pulse";
import type { OpponentProfileResp } from "./ProfileView.types";

// Grouped dossiers can use another character’s most common name for the heading.
export function selectedCharacterName(profile: Pick<OpponentProfileResp, "name" | "displayNameSample">) {
  return profile.displayNameSample?.trim() || profile.name?.trim() || "";
}

/** Pulse IDs and ratings describe a character but don't reveal its player. */
export function hasUnrevealedBarcodeIdentity(
  profile: Pick<OpponentProfileResp, "name" | "displayNameSample" | "revealedName" | "pulseCharacterId" | "mmr">,
) {
  const reveal = typeof profile.revealedName === "string" ? profile.revealedName.trim() : "";
  return isBarcodeName(selectedCharacterName(profile)) && (!reveal || isBarcodeName(reveal));
}

// One explicit in-tab navigation, never hover, storage or a URL flag. This
// only lets the server start its own eligibility check while the profile
// loads. No names, replay evidence, results or auth tokens are retained.
type Selection = { owner: string; pulseId: string; dbRev: number };
let selection: Selection | null = null;

type SelectedRow = Pick<OpponentProfileResp, "pulseId" | "name" | "displayNameSample" | "revealedName" | "globalIdentity">;

export function rememberBarcodeVisit(owner: string | null, dbRev: number, row?: SelectedRow) {
  selection = null;
  if (!owner || !row?.pulseId || row.globalIdentity || !hasUnrevealedBarcodeIdentity(row) || document.hidden) return;
  const selected = { owner, pulseId: row.pulseId, dbRev };
  selection = selected;
  window.setTimeout(() => { if (selection === selected) selection = null; }, 15_000);
}

export function selectedBarcodeVisit(owner: string, pulseId: string, dbRev: number) {
  return selection?.owner === owner && selection.pulseId === pulseId && selection.dbRev === dbRev;
}
