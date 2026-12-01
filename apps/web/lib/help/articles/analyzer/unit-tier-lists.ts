import type { HelpArticle } from "@/lib/help/types";

const article: HelpArticle = {
  slug: "unit-tier-lists",
  title: "Rank units by matchup",
  summary: "Make a matchup tier list and compare it with results from recorded fights.",
  category: "analyzer",
  audience: "all",
  order: 36,
  keywords: ["unit", "tier", "matchup", "fights", "ranking"],
  updated: "2026-12-01",
  body: [
    { type: "heading", text: "Make a unit tier list", anchor: "unit-tier-lists" },
    { type: "paragraph", text: "In [Unit Tier Lists](/unit-tier-lists), choose a matchup and move units into tiers. The data list estimates performance relative to unit cost in observed fights, with sample counts. Use a unit's menu on a phone or with a keyboard. Copy a link to keep or share your selection, or export an image." },
  ],
  related: ["arcade"],
};

export default article;
