import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import type { TierName } from "@/lib/fights/model";

const DRAG_DISTANCE = 6;
const SCROLL_EDGE = 112;
const SCROLL_STEP = 18;

type Gesture = {
  pointerId: number;
  source: HTMLDivElement;
  unit: string;
  tier: TierName;
  startX: number;
  startY: number;
  x: number;
  y: number;
  over: TierName | null;
  frame: number | null;
};

export function useTierDrag(move: (unit: string, tier: TierName) => void) {
  const boardRef = useRef<HTMLElement>(null);
  const ranksRef = useRef<HTMLDivElement>(null);
  const rosterRef = useRef<HTMLElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const [active, setActive] = useState<{ unit: string; over: TierName | null } | null>(null);

  const cancel = useCallback(() => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    gestureRef.current = null;
    if (gesture.frame !== null) window.cancelAnimationFrame(gesture.frame);
    if (gesture.source.hasPointerCapture(gesture.pointerId)) {
      gesture.source.releasePointerCapture(gesture.pointerId);
    }
    setActive(null);
  }, []);

  useEffect(() => {
    function onEscape(event: KeyboardEvent) {
      if (event.key === "Escape") cancel();
    }
    window.addEventListener("keydown", onEscape);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onEscape);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [cancel]);

  function tierAtPoint(x: number, y: number) {
    const target = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-tier-drop-target]");
    return target && boardRef.current?.contains(target) ? target.dataset.tierDropTarget as TierName : null;
  }

  function positionPreview(gesture: Gesture) {
    if (previewRef.current) {
      previewRef.current.style.transform = `translate(${gesture.x}px, ${gesture.y}px) translate(-50%, calc(-100% - 8px))`;
    }
  }

  function updateTarget(gesture: Gesture) {
    const tier = tierAtPoint(gesture.x, gesture.y);
    if (gesture.over === tier) return;
    gesture.over = tier;
    setActive({ unit: gesture.unit, over: tier });
  }

  function scrollAtEdge() {
    const gesture = gestureRef.current;
    const board = boardRef.current;
    if (!gesture || !board) return;

    const edge = Math.min(SCROLL_EDGE, window.innerHeight / 4);
    const bounds = board.getBoundingClientRect();
    const roster = rosterRef.current?.getBoundingClientRect();
    // A stacked roster sits over the bottom of the viewport while the ranks scroll.
    const stackedRoster = roster && roster.width >= bounds.width - 1;
    const visibleBottom = stackedRoster ? Math.min(window.innerHeight, roster.top) : window.innerHeight;
    const bottomEdge = Math.max(edge, visibleBottom - edge);
    const distance = gesture.y < edge && bounds.top < edge ? gesture.y - edge :
      gesture.y > bottomEdge && (!stackedRoster || gesture.y < visibleBottom) &&
        bounds.bottom > window.innerHeight - edge ? gesture.y - bottomEdge : 0;
    if (distance) {
      const speed = Math.max(-1, Math.min(1, distance / edge)) * SCROLL_STEP;
      // Stop when the last rank clears the dock so it stays under the pointer.
      const rankedBottom = ranksRef.current?.getBoundingClientRect().bottom ?? visibleBottom;
      const step = stackedRoster && speed > 0 ? Math.min(speed, Math.max(0, rankedBottom - visibleBottom)) : speed;
      if (step) {
        const previousY = window.scrollY;
        window.scrollBy({ top: step, behavior: "instant" });
        if (window.scrollY !== previousY) updateTarget(gesture);
      }
    }
    positionPreview(gesture);
    gesture.frame = window.requestAnimationFrame(scrollAtEdge);
  }

  function start(event: PointerEvent<HTMLDivElement>, unit: string, tier: TierName) {
    if (!event.isPrimary || event.button !== 0 || gestureRef.current) return;
    const source = event.currentTarget;
    source.setPointerCapture(event.pointerId);
    gestureRef.current = {
      pointerId: event.pointerId,
      source,
      unit,
      tier,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      over: null,
      frame: null,
    };
  }

  const handlers = {
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gesture.x = event.clientX;
      gesture.y = event.clientY;
      if (gesture.frame === null) {
        if (Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) < DRAG_DISTANCE) return;
        setActive({ unit: gesture.unit, over: null });
        gesture.frame = window.requestAnimationFrame(scrollAtEdge);
      }
      updateTarget(gesture);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const destination = gesture.frame !== null ? tierAtPoint(event.clientX, event.clientY) : null;
      cancel();
      if (destination && destination !== gesture.tier) move(gesture.unit, destination);
    },
    onPointerCancel(event: PointerEvent<HTMLElement>) {
      if (gestureRef.current?.pointerId === event.pointerId) cancel();
    },
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      if (gestureRef.current?.pointerId === event.pointerId) cancel();
    },
  };

  return { active, boardRef, ranksRef, rosterRef, previewRef, start, cancel, handlers };
}
