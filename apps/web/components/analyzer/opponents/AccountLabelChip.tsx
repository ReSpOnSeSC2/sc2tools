import { Badge } from "@/components/ui/Badge";
import { isBarcodeName } from "@/lib/barcodeName";
import {
  accountLabelCopy,
  accountLabelForRow,
  type AccountLabel,
  type AccountLabels,
  type LabelledRow,
} from "@/lib/opponentAccountRecord";
import { NAME_CHIP, NAME_CHIP_TEXT, RevealedChip } from "../RevealedChip";

/**
 * The account label under a barcode row's name. The text always starts with
 * where the name comes from ("Pro profile:", "Now named", "Same account:",
 * "Also seen as", "Account:"), and the hover text says it in full.
 *
 * It is an account record, not an identity. It is display only, and it is
 * kept apart from the "Revealed as" and "Confirmed as" chip, which keeps
 * its own wording and its own look. A row never carries both.
 *
 * Example: `<AccountLabelChip label={{ name: "DemoNimbus", source: "pro" }} />`
 * shows "Pro profile: DemoNimbus".
 */
export function AccountLabelChip({ label }: { label?: AccountLabel | null }) {
  if (!label) return null;
  const { lead, title } = accountLabelCopy(label.source);
  return (
    <Badge variant="neutral" size="sm" title={title} className={NAME_CHIP}>
      <span className={NAME_CHIP_TEXT}>
        {lead} <bdi>{label.name}</bdi>
      </span>
    </Badge>
  );
}

/**
 * The line under a barcode name on a card: "Revealed as" or "Confirmed as"
 * when the row says so, otherwise its account label. Nothing for a readable
 * name.
 *
 * The labels arrive after the cards have drawn, so the line keeps its height
 * from the start and nothing below it moves.
 *
 * Example: `<BarcodeNameLine row={row} labels={labels} />`
 */
export function BarcodeNameLine({ row, labels }: { row: LabelledRow; labels?: AccountLabels }) {
  if (!isBarcodeName(row.name)) return null;
  return (
    <span className="flex min-h-6 min-w-0 flex-wrap items-center gap-1 [@container(max-width:12rem)]:min-h-10">
      <RevealedChip name={row.globalIdentity?.displayName || row.revealedName} displayedName={row.name} confirmed={!!row.globalIdentity} />
      <AccountLabelChip label={accountLabelForRow(labels, row)} />
    </span>
  );
}
