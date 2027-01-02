"use client";

import type { ComponentProps } from "react";
import { Button } from "@/components/ui/Button";

/**
 * A button for the moves in a room. A browser takes the focus from a disabled button, so while its
 * move is blocked, this one only says that it is disabled and ignores clicks.
 */
export function RoomButton({ blocked, className = "", onClick, ...button }: ComponentProps<typeof Button> & { blocked: boolean }) {
  return <Button {...button} aria-disabled={blocked} className={"aria-disabled:cursor-not-allowed aria-disabled:opacity-50 " + className}
    onClick={event => { if (!blocked) onClick?.(event); }} />;
}
