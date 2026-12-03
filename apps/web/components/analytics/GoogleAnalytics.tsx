"use client";

import { Suspense, useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";

import {
  GA_MEASUREMENT_ID,
  isAnalyticsConfigured,
  readConsent,
  subscribeConsent,
} from "@/lib/analytics/consent";
import { analyticsPageState, pageview } from "@/lib/analytics/gtag";
import { analyticsSearch } from "@/lib/analytics/pageLocation";
import {
  INTERNAL_TRAFFIC_STORAGE_KEY,
  INTERNAL_TRAFFIC_TYPE,
} from "@/lib/analytics/internalTraffic";
import { InternalTrafficMarker, SignUpTracker } from "./AnalyticsSignals";

export type AnalyticsPageVisit = { key: string | null; location: string };

type VisitRef = RefObject<AnalyticsPageVisit | null>;

/**
 * Google Analytics 4 loader — GDPR opt-in.
 *
 * gtag.js is injected ONLY once the visitor has explicitly granted
 * consent (see ``lib/analytics/consent``). Until then this renders
 * nothing, so no Google script, cookie, or network request happens —
 * matching the "strictly necessary by default" promise in the cookie
 * banner and privacy policy.
 *
 * Because consent is a client-only signal we render ``null`` on the
 * server and on the first client paint, then mount the scripts after
 * ``useSyncExternalStore`` reports a granted state. Clicking Accept in
 * the banner flips the store synchronously, so GA loads immediately
 * without a reload.
 *
 * ``InternalTrafficMarker`` runs regardless of consent: it only sets a
 * local flag on admin browsers (no Google request), so the init script
 * can tag that browser's events as internal from the first one.
 */
export function GoogleAnalytics({ lastVisit, accountSignals = true }: { lastVisit: VisitRef; accountSignals?: boolean }) {
  const consent = useSyncExternalStore(
    subscribeConsent,
    readConsent,
    () => "unset" as const,
  );
  if (!isAnalyticsConfigured()) return null;

  return (
    <>
      {accountSignals ? <InternalTrafficMarker /> : null}
      {consent === "granted" ? (
        <Suspense fallback={null}>
          <GaRoute lastVisit={lastVisit} accountSignals={accountSignals} />
        </Suspense>
      ) : null}
    </>
  );
}

/**
 * The init script: gtag's queue, the consent defaults, the page, then
 * ``config``.
 *
 * The page (normalized location and referrer, lib/analytics/pageLocation)
 * is stated BEFORE ``config``: gtag.js reads the browser's address the
 * moment it is configured, and an event it raises right then would carry
 * the raw one.
 *
 * The page comes from the router, never from ``window.location``. While
 * a client-side navigation renders, the browser is still on the page
 * being left, and that can be one that must not be reported at all (this
 * component first mounts on the way out of an admin screen or a shared
 * replay archive). next/script runs the script once per page load, so
 * the page stated is the one first rendered.
 *
 * It is written as a JSON literal with ``<`` escaped, so no address can
 * close the script element.
 */
function GaInit({ pathname, search }: { pathname: string; search: string }) {
  const [pageState] = useState(() =>
    JSON.stringify(analyticsPageState(pathname, search)).replace(/</g, "\\u003c"),
  );
  return (
    <Script id="ga4-init" strategy="afterInteractive">
      {`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          window.gtag = gtag;
          gtag('js', new Date());
          // Consent Mode v2 — we only reach here after an explicit opt-in,
          // so analytics storage is granted; ad signals stay denied.
          gtag('consent', 'default', {
            ad_storage: 'denied',
            ad_user_data: 'denied',
            ad_personalization: 'denied',
            analytics_storage: 'granted'
          });
          // Admin browsers (lib/analytics/internalTraffic) tag every event,
          // GA's automatic ones included, for the Internal Traffic filter.
          var sc2toolsInternal = false;
          try { sc2toolsInternal = localStorage.getItem('${INTERNAL_TRAFFIC_STORAGE_KEY}') === '1'; } catch (e) {}
          if (sc2toolsInternal) gtag('set', { traffic_type: '${INTERNAL_TRAFFIC_TYPE}' });
          gtag('set', ${pageState});
          // Route changes are tracked manually by <PageViewTracker>, so
          // disable gtag's automatic page_view to avoid double counting.
          gtag('config', '${GA_MEASUREMENT_ID}', Object.assign({
            send_page_view: false,
            allow_google_signals: false,
            allow_ad_personalization_signals: false
          }, sc2toolsInternal ? { traffic_type: '${INTERNAL_TRAFFIC_TYPE}' } : {}));
      `}
    </Script>
  );
}

/** Initialize the queue before the external script and the trackers run. */
function GaRoute({ lastVisit, accountSignals }: { lastVisit: VisitRef; accountSignals: boolean }) {
  const pathname = usePathname();
  const search = analyticsSearch(useSearchParams()?.toString());
  if (!pathname) return null;
  return (
    <>
      <GaInit pathname={pathname} search={search} />
      <Script
        src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
        strategy="afterInteractive"
      />
      <PageViewTracker pathname={pathname} search={search} lastVisit={lastVisit} />
      {accountSignals ? <SignUpTracker /> : null}
    </>
  );
}

function PageViewTracker({ pathname, search, lastVisit }: { pathname: string; search: string; lastVisit: VisitRef }) {
  useEffect(() => {
    // Separate records count as separate visits even when they share a template.
    const key = `${pathname}${search}`;
    if (key === lastVisit.current?.key) return;
    const location = pageview(pathname, search, lastVisit.current?.location);
    if (location) lastVisit.current = { key, location };
  }, [pathname, search, lastVisit]);
  return null;
}
