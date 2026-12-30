import type { Metadata, Viewport } from "next";
import { HumdingersHost } from "@/components/humdingers/HumdingersHost";
import { HumdingersSync } from "@/components/humdingers/HumdingersSync";
import { IconLaunch } from "@/components/humdingers/DownloadGame";

export const metadata: Metadata = {
  title: "Humdingers",
  manifest: "/play/humdingers.webmanifest",
  appleWebApp: { capable: true, title: "Humdingers", statusBarStyle: "black-translucent" },
  icons: { apple: "/play/humdingers-192.png", icon: "/play/humdingers-192.png" },
  description: "Humdingers, an original pixel RPG by the creator of SC2 Tools. Your saves follow your SC2 Tools account.",
};

// Like the game itself: no pinch zoom, and room around a phone's notch.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

/** Signed in only (middleware); AppShell draws no site chrome over the game. */
export default async function HumdingersPage({ searchParams }: { searchParams: Promise<{ sync?: string; launch?: string }> }) {
  const { sync, launch } = await searchParams;
  if (sync === "1") return <HumdingersSync bridge />;
  if (launch === "icon") return <IconLaunch><HumdingersHost /></IconLaunch>;
  return <HumdingersHost />;
}
