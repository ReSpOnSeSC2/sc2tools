import Link from "next/link";
import { TwitchClipWall } from "@/components/clips/TwitchClipWall";
import { pageMetadata } from "@/lib/seo/pageMetadata";

export const dynamic = "force-static";
export const metadata = pageMetadata({ title: "StarCraft II Clip Wall", canonical: "/clip-wall",
  description: "Watch this week’s StarCraft II highlights and share clips from your Twitch channel." });

export default function ClipWallPage() {
  return <div className="mx-auto max-w-6xl space-y-6 pb-8">
    <header className="space-y-2">
      <Link href="/live" className="inline-flex min-h-11 items-center rounded text-caption text-accent underline focus-visible:ring-2 focus-visible:ring-accent">Find live streams</Link>
      <h1 className="font-display text-3xl font-bold leading-tight text-text sm:text-display-lg">StarCraft II clip wall</h1>
      <p className="max-w-prose text-body text-text-muted">Watch highlights from the past seven days or share one from your Twitch channel.</p>
    </header>
    <TwitchClipWall />
  </div>;
}
