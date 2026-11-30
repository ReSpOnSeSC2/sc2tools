"use client";

import { useState, type MouseEvent, type MouseEventHandler } from "react";
import dynamic from "next/dynamic";
import { MonitorPlay } from "lucide-react";
import { Button } from "@/components/ui/Button";

const ReplayWatchDialog = dynamic(() => import("./ReplayWatchDialog"), { ssr: false });

export function ReplayWatchActions({ gameId, handle, contextLabel, iconOnly = false, download }: {
  gameId: string;
  handle?: string;
  contextLabel?: string;
  iconOnly?: boolean;
  download: MouseEventHandler<HTMLButtonElement>;
}) {
  const [opened, setOpened] = useState(false);
  const label = contextLabel ? `Open in StarCraft — ${contextLabel}` : "Open in StarCraft";

  function open(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    setOpened(true);
  }

  return <>
    <Button
      variant="secondary"
      size="sm"
      className={iconOnly ? "min-h-11 min-w-11 !gap-0 !px-0" : "min-h-11"}
      onClick={open}
      aria-label={label}
      aria-haspopup="dialog"
      title={label}
      iconLeft={<MonitorPlay className="size-4" aria-hidden />}
    >
      {iconOnly ? null : "Open in StarCraft"}
    </Button>
    {opened && <ReplayWatchDialog key={`${handle ?? ""}/${gameId}`} gameId={gameId} handle={handle}
      download={download} close={() => setOpened(false)} />}
  </>;
}
