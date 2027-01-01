"use client";

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

/**
 * Some phone browsers keep a tablet-sized layout viewport even in portrait.
 * Only in that case, fit the shell and fixed tabs to the visible part of it.
 * A pinch on a normal phone or tablet never changes the layout breakpoint.
 */
export function useWidePhoneLayout(): boolean {
  const [widePhone, setWidePhone] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia?.("(pointer: coarse) and (max-device-width: 600px) and (min-width: 768px) and (max-width: 1023px) and (orientation: portrait)");
    if (!media) return;
    const change = () => setWidePhone(media.matches);
    change();
    media.addEventListener?.("change", change);
    return () => media.removeEventListener?.("change", change);
  }, []);

  useLayoutEffect(() => {
    const view = window.visualViewport;
    if (!widePhone || !view) return;
    const { style } = document.documentElement;
    // A later pinch must magnify text, not shrink the root font to fit.
    style.setProperty("--phone-initial-width", `${view.width}px`);
    const fit = () => {
      style.setProperty("--phone-width", `${view.width}px`);
      style.setProperty("--phone-left", `${view.offsetLeft}px`);
      style.setProperty("--phone-top", `${view.offsetTop}px`);
      style.setProperty("--phone-bottom", `${view.offsetTop + view.height}px`);
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      for (const key of ["initial-width", "width", "left", "top", "bottom"]) style.removeProperty(`--phone-${key}`);
    };
  }, [widePhone]);
  return widePhone;
}

/**
 * The custom property AppChrome sets on <html> while it is mounted: the
 * mobile tab bar's height in px, its safe-area padding included. The
 * `bottom-above-chrome` inset in tailwind.config.ts reads it, so the Save
 * bar, toasts, the update prompt and the cookie banner float just above
 * the tab bar instead of underneath it.
 */
export const CHROME_BOTTOM_VAR = "--chrome-bottom";

/**
 * Keep `--chrome-bottom` equal to the rendered height of `ref`'s element.
 *
 * The tab bar is `lg:hidden`, so on wider screens it measures 0 and the
 * offset collapses to the safe area. The property is removed on unmount:
 * marketing pages have no tab bar and fall back to the safe area alone.
 *
 * Example:
 *   const tabBar = useRef<HTMLElement>(null);
 *   useChromeBottomInset(tabBar);
 *   <nav ref={tabBar} className="fixed bottom-0 lg:hidden">…</nav>
 */
export function useChromeBottomInset(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root = document.documentElement;
    const publish = () => {
      const height = Math.ceil(element.getBoundingClientRect().height);
      root.style.setProperty(CHROME_BOTTOM_VAR, `${height}px`);
    };
    publish();
    // Old browsers without ResizeObserver keep the first measurement.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(CHROME_BOTTOM_VAR);
    };
  }, [ref]);
}
