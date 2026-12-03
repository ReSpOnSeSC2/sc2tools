"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export function DailyPulseFrame({
  collapsed = false,
  onToggle,
  children,
  pending = false,
}: {
  collapsed?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
  pending?: boolean;
}) {
  const headerContent = (
    <>
      <span className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden className="relative flex h-2 w-2 flex-shrink-0">
          <span className="absolute inline-flex h-full w-full rounded-full bg-accent opacity-60 motion-safe:animate-ping" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
        </span>
        <span className="text-caption font-semibold text-text">
          Daily Pulse
        </span>
        <span className="hidden truncate text-micro text-text-dim sm:inline">
          fresh from your replays · rotates daily
        </span>
      </span>
      {!pending ? (
        <ChevronDown
          aria-hidden
          className={`h-4 w-4 flex-shrink-0 text-text-dim transition-transform ${
            collapsed ? "-rotate-90" : ""
          }`}
        />
      ) : null}
    </>
  );
  return (
    <section
      aria-label="Daily Pulse"
      className="overflow-hidden rounded-xl border border-line bg-bg-surface shadow-hard"
    >
      {pending ? (
        <div className="flex min-h-[48px] w-full items-center justify-between gap-3 px-4 py-3">
          {headerContent}
        </div>
      ) : (
        <button
          type="button"
          onClick={onToggle}
          aria-controls="daily-pulse-content"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? "Open" : "Close"} Daily Pulse`}
          className="flex min-h-[48px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          {headerContent}
        </button>
      )}
      {!pending ? (
        <div
          id="daily-pulse-content"
          hidden={collapsed}
          className="border-t border-border p-3"
        >
          {children}
        </div>
      ) : null}
    </section>
  );
}
