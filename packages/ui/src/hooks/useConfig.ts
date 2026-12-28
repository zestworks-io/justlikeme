import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Config } from '../types';

/**
 * The config, for a page's own settings. `put` saves a partial config right away (the scheduler picks it up at
 * once): the change shows immediately and is undone if the service refuses it. Returns the saved config. Of two quick
 * changes only the later one's answer is shown: the earlier one's still has the other setting as it was.
 */
export function useConfig() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const clearError = useCallback(() => setError(null), []);
  const load = useCallback(() => api.get<Config>('/api/config').then((c) => (setCfg(c), setError(null)), (e) => setError((e as Error).message)), []);
  useEffect(() => void load(), [load]);
  const put = useCallback(async (patch: Record<string, unknown>, optimistic?: (c: Config) => Config): Promise<Config | null> => {
    const seq = ++latest.current;
    let prev: Config | null = null;
    setCfg((c) => {
      prev = c;
      return c && optimistic ? optimistic(c) : c;
    });
    setError(null);
    try {
      const next = await api.put<Config>('/api/config', patch);
      if (seq === latest.current) setCfg(next);
      return next;
    } catch (e) {
      if (seq === latest.current) setCfg(prev);
      setError((e as Error).message);
      return null;
    }
  }, []);
  return { cfg, error, clearError, load, put };
}
