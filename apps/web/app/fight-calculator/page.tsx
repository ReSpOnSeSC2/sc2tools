import { FightCalculator } from "@/components/fights/FightCalculator";
import { FightToolShell } from "@/components/fights/FightToolShell";
import { pageMetadata } from "@/lib/seo/pageMetadata";

const intro = "Build two StarCraft II armies to estimate which side would lose less of its starting army value. Positioning, micro and terrain can change the result.";
export const metadata = pageMetadata({ title: "Fight Calculator", description: intro, canonical: "/fight-calculator" });

export default function FightCalculatorPage() {
  return <FightToolShell title="Fight Calculator" intro={intro} relatedTool={{ href: "/unit-tier-lists", label: "Unit Tier Lists" }}>
    <FightCalculator />
  </FightToolShell>;
}
