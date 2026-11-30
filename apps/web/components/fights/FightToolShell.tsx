import Link from "next/link";
import type { ReactNode } from "react";

export const fightPanel = "rounded-xl border border-line bg-bg-surface p-4 sm:p-5";

export function FightToolShell({ title, children, intro }: { title: string; intro: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-8">
      <header className="space-y-2">
        <Link href="/tools" className="inline-flex min-h-11 items-center rounded-sm text-accent underline focus-visible:ring-2 focus-visible:ring-accent">All tools</Link>
        <h1 className="font-display text-3xl font-bold leading-tight text-text sm:text-display-lg">{title}</h1>
        <p className="max-w-prose text-body text-text-muted">{intro}</p>
      </header>
      {children}
    </div>
  );
}
