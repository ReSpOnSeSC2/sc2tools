"use client";

import { useEffect, useState } from "react";
import type { FightModel } from "@/lib/fights/model";

export function useFightModel(path = "/data/fight-model.json") {
  const [result, setResult] = useState<{ path: string; model: FightModel | null } | null>(null);
  useEffect(() => {
    if (result?.path === path) return;
    const controller = new AbortController();
    fetch(path, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Model unavailable");
        return response.json() as Promise<FightModel>;
      })
      .then((model) => {
        if (model.version !== 2 || !model.fightCount || !model.trees?.length) throw new Error("Model unavailable");
        if (!controller.signal.aborted) setResult({ path, model });
      })
      .catch(() => { if (!controller.signal.aborted) setResult({ path, model: null }); });
    return () => controller.abort();
  }, [result?.path, path]);
  const current = result?.path === path ? result : null;
  return { data: current?.model ?? null, failed: current?.model === null, retry() { setResult(null); } };
}
