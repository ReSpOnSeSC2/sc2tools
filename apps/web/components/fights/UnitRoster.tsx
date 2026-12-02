"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { unitTierBoardPalette } from "@/lib/shareReportPalette";
import styles from "./TierBoard.module.css";

export function UnitRoster({ children, active, rosterRef }: {
  children: ReactNode[];
  active: boolean;
  rosterRef: Ref<HTMLElement>;
}) {
  const headingId = useId();
  const listId = `${headingId}-tiles`;
  const listRef = useRef<HTMLUListElement>(null);
  const count = children.length;
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);

  const measure = useCallback(() => {
    const list = listRef.current;
    setCanGoBack(Boolean(list && list.scrollLeft > 1));
    setCanGoForward(Boolean(list && list.scrollWidth - list.clientWidth - list.scrollLeft > 1));
  }, []);

  useEffect(() => {
    measure();
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [count, measure]);

  function scrollPage(direction: -1 | 1) {
    const list = listRef.current;
    const tile = list?.firstElementChild;
    if (!list || !tile) return;
    const style = getComputedStyle(list);
    const gap = parseFloat(style.columnGap);
    const stride = tile.getBoundingClientRect().width + gap;
    const contentWidth = list.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const fullTiles = Math.max(1, Math.floor((contentWidth + gap) / stride));
    list.scrollBy({ left: direction * fullTiles * stride, behavior: "instant" });
  }

  return (
    <section aria-labelledby={headingId} ref={rosterRef} className={`${styles.board} ${styles.roster}`}
      data-tier-drop-target="Unranked" data-drop-active={active || undefined}
      style={{ "--rank-color": unitTierBoardPalette.ranks.Unranked } as CSSProperties}>
      <header className={styles.rosterHeading}>
        <div className="flex min-w-0 items-center gap-2">
          <h3 id={headingId} className={styles.rosterTitle}>Unranked units</h3>
          <span className={styles.rosterCount}>{count}</span>
        </div>
        {count > 0 && <div className={styles.rosterControls}>
          <IconButton aria-label="Previous units" aria-controls={listId} variant="secondary"
            disabled={!canGoBack} onClick={() => scrollPage(-1)}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <IconButton aria-label="Next units" aria-controls={listId} variant="secondary"
            disabled={!canGoForward} onClick={() => scrollPage(1)}>
            <ChevronRight className="size-4" />
          </IconButton>
        </div>}
      </header>
      {count > 0 ? <ul id={listId} ref={listRef} onScroll={measure} className={styles.rosterTiles}>{children}</ul> :
        <p className={styles.empty}>All units ranked</p>}
    </section>
  );
}
