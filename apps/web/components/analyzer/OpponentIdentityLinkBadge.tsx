import { Badge } from "@/components/ui";
import type { IdentityCandidate } from "./OpponentIdentityCandidates.types";

const LINKS = {
  account: {
    label: "Same account",
    title: "SC2Pulse lists this character on the same Battle.net account as this barcode.",
  },
  player: {
    label: "Same player record",
    title: "Existing account or player records tie this profile, or another character grouped with it, to this barcode.",
  },
} as const;

/**
 * A quiet chip for a ranked profile that existing account or player records
 * tie to the barcode. It reports a record, not who played. The server adds
 * the value after ranking, so it never changes a score or the order.
 *
 * Example: <IdentityLinkBadge linkedBy="account" /> shows "Same account".
 */
export function IdentityLinkBadge({ linkedBy }: { linkedBy?: IdentityCandidate["linkedBy"] }) {
  const link = typeof linkedBy === "string" && Object.hasOwn(LINKS, linkedBy) ? LINKS[linkedBy] : null;
  return link ? <Badge variant="neutral" size="sm" title={link.title}>{link.label}</Badge> : null;
}
