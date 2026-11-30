"use client";

import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { PUBLIC_TOOL_SHORTCUTS, TOOLS_PATH } from "@/lib/tools/navigation";

const SHORTCUT_CLASS = "flex min-h-11 items-center rounded-lg px-3 text-caption font-semibold text-text hover:bg-bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-[current=page]:bg-bg-subtle";
const ShortcutPopover = lazy(() => import("@/components/ui/Popover").then((module) => ({ default: module.Popover })));

export function ToolShortcutList({ pathname, onSelect }: { pathname: string; onSelect: () => void }) {
  return (
    <ul className="space-y-1">
      {PUBLIC_TOOL_SHORTCUTS.map((link) => (
        <li key={link.key}>
          <Link
            href={link.href}
            aria-current={pathname === link.href ? "page" : undefined}
            onClick={onSelect}
            className={SHORTCUT_CLASS}
          >
            {link.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ToolShortcutMenu({ pathname }: { pathname: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const close = () => setOpen(false);
  const active = pathname === TOOLS_PATH || PUBLIC_TOOL_SHORTCUTS.some((link) => link.href === pathname);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia?.("(min-width:1024px)");
    const closeOnMobile = () => {
      if (desktop && !desktop.matches) setOpen(false);
    };
    desktop?.addEventListener("change", closeOnMobile);
    return () => desktop?.removeEventListener("change", closeOnMobile);
  }, [open]);

  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        data-active={active || undefined}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-caption font-medium text-text-muted hover:bg-bg-subtle hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-bg-subtle data-[active=true]:bg-bg-subtle data-[active=true]:text-text"
      >
        Tools
        <ChevronDown className="h-4 w-4" aria-hidden />
      </button>
      {open && <Suspense fallback={null}>
        <ShortcutPopover id={panelId} label="Tool shortcuts" open={open} onClose={close} anchorRef={anchor} width={248}>
          <Link href={TOOLS_PATH} onClick={close} aria-current={pathname === TOOLS_PATH ? "page" : undefined} className={SHORTCUT_CLASS}>
            All tools
          </Link>
          <ToolShortcutList pathname={pathname} onSelect={close} />
        </ShortcutPopover>
      </Suspense>}
    </>
  );
}
