import { useEffect, useRef } from 'react';
import { events } from '../api';

/** Events come in bursts (one per decision): what is shown is asked for again once they settle. */
const SETTLE_MS = 300;

/**
 * Calls `reload` after any of these events (space separated), so an open page follows what is decided elsewhere, and
 * once the service is back after not answering, as the events it sent meanwhile were missed.
 */
export function useReload(types: string, reload: () => unknown): void {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    const on = new Set(['reconnected', ...types.split(' ')]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = events((e) => {
      if (!on.has(e.type)) return;
      clearTimeout(timer);
      timer = setTimeout(() => void latest.current(), SETTLE_MS);
    });
    return () => (off(), clearTimeout(timer));
  }, [types]);
}
