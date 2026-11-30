import Link from "next/link";
import type { ReactNode } from "react";

export const fightPanel = "rounded-xl border border-line bg-bg-surface p-4 sm:p-5";

const TOOL_LINK = "inline-flex min-h-11 items-center rounded-sm text-accent underline focus-visible:ring-2 focus-visible:ring-accent";

type FightToolShellProps = {
  title: string;
  intro: string;
  relatedTool: { href: string; label: string };
  children: ReactNode;
};

export function FightToolShell({ title, children, intro, relatedTool }: FightToolShellProps) {
  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-8">
      <header className="space-y-2">
        <nav aria-label="Fight tools" className="flex flex-wrap gap-x-4">
          <Link href="/tools" className={TOOL_LINK}>All tools</Link>
          <Link href={relatedTool.href} className={TOOL_LINK}>{relatedTool.label}</Link>
        </nav>
        <h1 className="font-display text-3xl font-bold leading-tight text-text sm:text-display-lg">{title}</h1>
        <p className="max-w-prose text-body text-text-muted">{intro}</p>
      </header>
      {children}
    </div>
  );
}
