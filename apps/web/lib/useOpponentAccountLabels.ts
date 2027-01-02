"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { isBarcodeName } from "@/lib/barcodeName";
import { useApi } from "@/lib/clientApi";
import {
  ACCOUNT_DEADLINE,
  ACCOUNT_LABELS_PATH,
  ACCOUNT_REQUEST,
  isAccountLabelsResponse,
  type AccountLabels,
} from "@/lib/opponentAccountRecord";
import { usePartialRefetch } from "@/lib/usePartialRefetch";

/** The part of a row that decides whether labels are worth asking for. */
interface ListedRow {
  name?: string;
  identities?: readonly { name?: string }[];
}

/**
 * True when a row, or an account folded into a grouped row, is shown under
 * a barcode name.
 *
 * Example: `listHoldsBarcode([{ name: "DemoNimbus" }, { name: "lIlIlIlI" }])`
 * → `true`.
 */
export function listHoldsBarcode(rows: readonly ListedRow[]): boolean {
  return rows.some((row) => isBarcodeName(row.name)
    || (row.identities ?? []).some((identity) => isBarcodeName(identity.name)));
}

/**
 * Account labels for the opponents page, by opponent `pulseId`.
 *
 * One request serves the whole page, and it is only made once one of `rows`
 * has a barcode name. So pass every row the page can show, not only the ones
 * a search or a filter leaves. While the answer says more is coming it is
 * asked again at most three times (see `usePartialRefetch`). Anything but a
 * well-formed answer gives `undefined`, and the page shows no chip.
 *
 * A new `revision` means the player's games changed, and a barcode may be
 * new among them: the labels are asked for once more. The ones on screen
 * stay until that answer is in.
 *
 * Call it in the page, not in a view the page swaps out: the count and the
 * labels live as long as the component that called it.
 *
 * Example:
 *   const labels = useOpponentAccountLabels(groups, dbRev);
 *   const label = accountLabelForRow(labels, row);
 */
export function useOpponentAccountLabels(rows: readonly ListedRow[], revision: number): AccountLabels | undefined {
  // Once asked for, the labels stay through a date range with no barcode in it.
  const [asked, setAsked] = useState(false);
  const wanted = useMemo(() => asked || listHoldsBarcode(rows), [asked, rows]);
  if (wanted && !asked) setAsked(true);
  const response = useApi<unknown>(wanted ? ACCOUNT_LABELS_PATH : null, ACCOUNT_REQUEST, ACCOUNT_DEADLINE);
  const { data, mutate } = response;
  const askedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!wanted) return;
    // `useApi` made the first request itself.
    if (askedAt.current !== null && askedAt.current !== revision) void mutate();
    askedAt.current = revision;
  }, [wanted, revision, mutate]);
  const answer = useMemo(() => (wanted && isAccountLabelsResponse(data) ? data : null), [wanted, data]);
  usePartialRefetch(answer?.partial === true, () => mutate(), `${ACCOUNT_LABELS_PATH}#${revision}`);
  return answer?.labels;
}
