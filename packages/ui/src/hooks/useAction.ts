import { useCallback, useState } from 'react';
import { CLIPBOARD_UNAVAILABLE, COPIED } from '../messages';
import { t } from '../i18n';

/**
 * Busy and error state for a button's async work: `run(fn)` clears the error, marks busy, keeps a thrown error's
 * message and resolves to whether `fn` succeeded.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/** Copies text to the clipboard and keeps a short note saying whether it worked. */
export function useCopy() {
  const [note, setNote] = useState<string | null>(null);
  const copy = useCallback(async (text: string, done: string = t(COPIED)) => {
    try {
      await navigator.clipboard.writeText(text);
      setNote(done);
    } catch {
      setNote(t(CLIPBOARD_UNAVAILABLE));
    }
  }, []);
  return { note, setNote, copy };
}
