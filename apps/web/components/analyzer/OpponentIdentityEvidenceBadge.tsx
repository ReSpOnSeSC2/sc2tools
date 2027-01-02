import { Badge } from "@/components/ui";
import type { EvidenceConfidence } from "./OpponentIdentityCandidates.types";

/**
 * How much replay evidence supports one ranked profile.
 *
 * Example: <EvidenceBadge confidence="medium" /> shows "Medium evidence".
 */
export function EvidenceBadge({ confidence }: { confidence: EvidenceConfidence }) {
  const variant =
    confidence === "high"
      ? "cyan"
      : confidence === "medium"
        ? "accent"
        : "warning";
  return (
    <Badge variant={variant} size="sm">
      {confidence === "high"
        ? "High evidence"
        : confidence === "medium"
          ? "Medium evidence"
          : "Low evidence"}
    </Badge>
  );
}
