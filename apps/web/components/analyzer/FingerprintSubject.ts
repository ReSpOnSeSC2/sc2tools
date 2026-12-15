import { createContext, useContext } from "react";

/** Named comparisons are opt-in and scoped to the replay revision the viewer requested. */
export const AliasRevision = createContext<number | null>(null);

export function useFingerprintSubject() {
  const revision = useContext(AliasRevision);
  return revision === null
    ? { aliases: false, label: "Barcode", subject: "barcode", revision } as const
    : { aliases: true, label: "Opponent", subject: "opponent", revision } as const;
}
