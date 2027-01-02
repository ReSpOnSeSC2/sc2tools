/**
 * The shape and the text of a chip that holds a name: one line, cut with an
 * ellipsis where it ends. In a card too narrow for the longest lead and a
 * name of 12 letters, like two side by side on a phone, the text takes a
 * second line first. The card has to be a size container for that.
 */
export const NAME_CHIP = "min-w-0 max-w-full shrink-0 [@container(max-width:13rem)]:rounded-lg";
export const NAME_CHIP_TEXT = "max-w-[14rem] truncate [@container(max-width:13rem)]:line-clamp-2 [@container(max-width:13rem)]:whitespace-normal [@container(max-width:13rem)]:break-words";

/** A confirmed identity is distinct from an unverified SC2Pulse reveal. */
export function RevealedChip({ name, displayedName, confirmed = false, size = "sm" }: {
  name?: string | null;
  displayedName?: string;
  confirmed?: boolean;
  size?: "sm" | "md";
}) {
  const tag = name?.trim();
  if (!tag || tag === displayedName?.trim()) return null;
  return <span title={confirmed ? "Confirmed by an admin" : "Revealed on SC2Pulse"} className={`inline-flex items-center rounded-full bg-accent-cyan/15 px-2 py-0.5 font-semibold text-accent-cyan ${NAME_CHIP} ${size === "md" ? "text-caption" : "text-micro"}`}><span className={NAME_CHIP_TEXT}>{confirmed ? "Confirmed as" : "Revealed as"} {tag}</span></span>;
}
