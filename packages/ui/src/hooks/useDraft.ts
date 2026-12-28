import { createContext, useContext, useEffect } from 'react';

/** Told +1 when something typed and not saved opens in the Inbox's panel, -1 when it is saved or dropped. */
export const Drafts = createContext<(n: 1 | -1) => void>(() => {});

/** While `open`, the Inbox keeps this item in its panel even if it is decided elsewhere, so what was typed is not lost. */
export function useDraft(open: boolean): void {
  const count = useContext(Drafts);
  useEffect(() => {
    if (!open) return;
    count(1);
    return () => count(-1);
  }, [open, count]);
}
