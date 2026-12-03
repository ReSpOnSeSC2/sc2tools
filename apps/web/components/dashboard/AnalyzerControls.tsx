"use client";

import { useId, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { SlidersHorizontal } from "lucide-react";
import { ActiveFilterChips } from "@/components/analyzer/ActiveFilterChips";
import { SiteStats } from "@/components/chrome/SiteStats";
import { SyncStatus } from "@/components/SyncStatus";
import { describeActiveFilters, useFilters } from "@/lib/filterContext";
import { useLocalStorageState } from "@/lib/useLocalStorageState";

// Today loads the complete editor on demand. Filtered sections keep it inline.
const FilterBar = dynamic(() => import("@/components/analyzer/FilterBar").then(module => module.FilterBar), {
  loading: () => <div className="min-h-11" role="status">Loading filters…</div>,
});

export function AnalyzerFilterCard() {
  return <div className="rounded-2xl border border-line bg-bg-surface surface-sheen px-3 py-3 shadow-card sm:py-2">
    <FilterBar />
    <ActiveFilterChips className="mt-3 border-t border-line pt-3 sm:mt-2 sm:pt-2" />
  </div>;
}

export function TodayToolbar({ suggestions }: { suggestions?: ReactNode }) {
  const id = useId();
  const { filters, seasons } = useFilters();
  const activeCount = describeActiveFilters(filters, { seasons }).length;
  const [show, setShow] = useLocalStorageState<boolean>("analyzer.today.showFilters", false, (value): value is boolean => typeof value === "boolean");
  return (
    <SiteStats variant="toolbar" signedIn syncStatus={<SyncStatus compact shortOnNarrow />} controls={
      <>
        <button
          type="button"
          aria-expanded={show}
          aria-controls={id}
          onClick={() => setShow(!show)}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-1 text-caption font-semibold text-text-muted hover:bg-bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-2"
        >
          <SlidersHorizontal className="hidden h-3.5 w-3.5 sm:block" aria-hidden />
          Filters{activeCount > 0 ? ` (${activeCount})` : null}
        </button>
        {suggestions}
      </>
    }>
      <div id={id} hidden={!show}>
        {show ? <div className="space-y-3 border-t border-border px-1 py-3">
          <p className="text-caption text-text-muted">Filters shape the analysis sections. Today shows your live session.</p>
          <FilterBar />
          <ActiveFilterChips />
        </div> : null}
      </div>
    </SiteStats>
  );
}
