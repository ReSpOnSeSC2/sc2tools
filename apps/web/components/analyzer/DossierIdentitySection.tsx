"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui";
import type { OpponentRetryPulseResp } from "./OpponentDiagnosticsPanel";
const Submission = dynamic(() => import("./OpponentIdentitySubmission").then(module => module.OpponentIdentitySubmission), {
  loading: () => <div role="status" className="text-caption text-text-muted">Loading identity controls…</div>,
});
const Candidates = dynamic(() => import("./OpponentIdentityCandidates").then(module => module.OpponentIdentityCandidates), {
  loading: () => <div role="status" className="min-h-[70vh] p-4 text-caption text-text-muted">Loading fingerprint…</div>,
});
const Diagnostics = dynamic(() => import("./OpponentDiagnosticsPanel").then(module => module.OpponentDiagnosticsPanel), {
  loading: () => <div role="status" className="text-caption text-text-muted">Loading diagnostics…</div>,
});

export function DossierIdentitySection({ pulseId, open, onOpenChange, diagnosticsOpen, submission, candidates, aliases, race, onChanged, onRetried }: {
  pulseId: string; open: boolean; onOpenChange: (open: boolean) => void; diagnosticsOpen: boolean; submission: boolean; candidates: boolean; race?: string;
  aliases?: { requested: boolean; request: () => void };
  onChanged: () => void; onRetried: (response: OpponentRetryPulseResp) => Promise<void>;
}) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    // The dossier can arrive after Next has already attempted the fragment jump.
    let frame = 0;
    function revealIdentity() {
      if (window.location.hash !== "#dossier-identity") return;
      onOpenChange(true);
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        if (window.location.hash !== "#dossier-identity") return;
        section.current?.focus({ preventScroll: true });
        section.current?.scrollIntoView?.({ block: "start" });
      });
    }
    revealIdentity();
    window.addEventListener("hashchange", revealIdentity);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", revealIdentity);
    };
  }, [pulseId, onOpenChange]);
  return (
    <section ref={section} id="dossier-identity" tabIndex={-1} className="min-w-0 scroll-mt-32 space-y-3">
      <h2 className="text-h3 font-semibold">Identity</h2>
      <details open={open} onToggle={event => onOpenChange(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer rounded-lg py-2 text-body font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          Identity &amp; data quality
        </summary>
        {open ? (
          <div className="mt-2 space-y-5">
            {aliases ? aliases.requested ? (
              <Candidates key={pulseId} pulseId={pulseId} enabled aliases race={race} />
            ) : (
              <div className="flex flex-wrap items-center gap-3 text-caption text-text-muted">
                <Button variant="secondary" onClick={aliases.request}>Check possible aliases</Button>
                <p>Compare same-race replay habits. This search never links accounts.</p>
              </div>
            ) : candidates ? <Candidates pulseId={pulseId} enabled race={race} /> : null}
            {submission && !aliases ? <Submission pulseId={pulseId} onChanged={onChanged} /> : null}
            {diagnosticsOpen ? (
              <Diagnostics
                diagnosticsPath={`/v1/opponents/${encodeURIComponent(pulseId)}/diagnostics`}
                retryPath={`/v1/opponents/${encodeURIComponent(pulseId)}/retry-pulse`}
                onRetried={onRetried}
              />
            ) : null}
          </div>
        ) : null}
      </details>
    </section>
  );
}
