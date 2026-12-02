"use client";

import { useState, type ReactNode } from "react";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function ShareFightTool({ values, children }: { values: Record<string, string>; children?: ReactNode }) {
  const [status, setStatus] = useState("");
  const [visibleLink, setVisibleLink] = useState("");
  async function copy() {
    const url = new URL(window.location.href);
    url.search = new URLSearchParams(values).toString();
    url.hash = "";
    try {
      await navigator.clipboard.writeText(url.href);
      setVisibleLink("");
      setStatus("Link copied");
    } catch {
      setVisibleLink(url.href);
      setStatus("Select the link to copy it");
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button className="max-sm:px-3" onClick={() => void copy()} iconLeft={<Link2 aria-hidden className="size-4" />}>Copy share link</Button>
        {children}
        {status && <p role="status" className="text-caption text-text-muted">{status}</p>}
      </div>
      {visibleLink && <Input aria-label="Share link" readOnly value={visibleLink} onFocus={(event) => event.currentTarget.select()} />}
    </div>
  );
}
