import type { HelpArticle } from "@/lib/help/types";

const article: HelpArticle = {
  slug: "fight-calculator",
  title: "Compare armies and rank units",
  summary: "Estimate fight outcomes from recorded engagements or make a matchup tier list.",
  category: "analyzer",
  audience: "all",
  order: 36,
  keywords: ["fight", "calculator", "unit", "tier", "army", "composition"],
  updated: "2026-11-30",
  body: [
    { type: "heading", text: "Compare armies", anchor: "compare-armies" },
    { type: "paragraph", text: "In the [Fight Calculator](/fight-calculator), choose a race for each army, add units and set their upgrade levels. The estimate describes which army is more likely to lose a smaller share of its starting value. Compare the estimate, resource totals and any warning about units with limited evidence." },
    { type: "paragraph", text: "The first model comes from decisive engagements in one player's replays. Its estimate does not account for positioning, terrain, focus fire or abilities. Weapon and armor settings describe the highest level in that upgrade category." },
    { type: "heading", text: "Use high-confidence estimates", anchor: "high-confidence" },
    { type: "paragraph", text: "Turn on **High-confidence estimates** and enter the elapsed match time and both ratings before the fight. The calculator shows an estimate only when the contextual model meets its threshold. Expand **How confidence was measured** to see accuracy and the share of fights rated in the test set. Share links in this mode include the entered time and ratings." },
    { type: "heading", text: "Make a unit tier list", anchor: "unit-tier-lists" },
    { type: "paragraph", text: "In [Unit Tier Lists](/unit-tier-lists), choose a matchup and move units into tiers. The data list estimates performance relative to unit cost in observed fights, with sample counts. Use a unit's menu on a phone or with a keyboard. Copy a link to keep or share your selection, or export an image." },
  ],
  related: ["arcade"],
};

export default article;
