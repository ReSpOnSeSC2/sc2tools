import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { UnitTierLists } from "@/components/fights/UnitTierLists";
import { pageMetadata } from "@/lib/seo/pageMetadata";

const intro = "Rank StarCraft II units by matchup and compare your list with observed fight results.";
export const metadata = pageMetadata({ title: "Unit Tier Lists", description: intro, canonical: "/unit-tier-lists" });

export default function UnitTierListsPage() {
  return (
    <div className="mx-auto max-w-7xl space-y-5 pb-8">
      <header className="space-y-2">
        <Link href="/tools" className="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-caption font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent">
          <ArrowLeft aria-hidden className="size-4" />All tools
        </Link>
        <h1 className="font-display text-3xl font-bold leading-tight text-text sm:text-display-lg">Unit Tier Lists</h1>
        <p className="max-w-2xl text-body text-text-muted">{intro}</p>
      </header>
      <UnitTierLists />
    </div>
  );
}
