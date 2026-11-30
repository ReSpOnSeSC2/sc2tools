import { FightToolShell } from "@/components/fights/FightToolShell";
import { UnitTierLists } from "@/components/fights/UnitTierLists";
import { pageMetadata } from "@/lib/seo/pageMetadata";

const intro = "Rank StarCraft II units by matchup and compare your list with observed fight results.";
export const metadata = pageMetadata({ title: "Unit Tier Lists", description: intro, canonical: "/unit-tier-lists" });

export default function UnitTierListsPage() {
  return <FightToolShell title="Unit Tier Lists" intro={intro} relatedTool={{ href: "/fight-calculator", label: "Fight Calculator" }}>
    <UnitTierLists />
  </FightToolShell>;
}
