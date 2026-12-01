"use client";

import { useEffect, useState } from "react";
import { MATCHUPS, type FightModel } from "@/lib/fights/model";

export function useFightModel() {
  const [result, setResult] = useState<FightModel | null>();
  useEffect(() => {
    if (result !== undefined) return;
    const controller = new AbortController();
    fetch("/data/fight-model.json", { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Model unavailable");
        return response.json() as Promise<FightModel>;
      })
      .then((model) => {
        if (model.version !== 2 || !model.fightCount || typeof model.source !== "string" ||
          !MATCHUPS.every(matchup => Array.isArray(model.tiers?.[matchup]))) throw new Error("Model unavailable");
        if (!controller.signal.aborted) setResult(model);
      })
      .catch(() => { if (!controller.signal.aborted) setResult(null); });
    return () => controller.abort();
  }, [result]);
  return { data: result ?? null, failed: result === null, retry() { setResult(undefined); } };
}
