import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { Config } from '../types';

/**
 * The config, for a page's own settings. `put` saves a partial config right away (the scheduler picks it up at
 * once): the change shows immediately and is undone if the service refuses it. Returns the saved config.
 */
export function useConfig() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<Config>('/api/config').then(setCfg, (e) => setError((e as Error).message));
  }, []);
  const put = useCallback(async (patch: Record<string, unknown>, optimistic?: (c: Config) => Config): Promise<Config | null> => {
    let prev: Config | null = null;
    setCfg((c) => {
      prev = c;
      return c && optimistic ? optimistic(c) : c;
    });
    setError(null);
    try {
      const next = await api.put<Config>('/api/config', patch);
      setCfg(next);
      return next;
    } catch (e) {
      setCfg(prev);
      setError((e as Error).message);
      return null;
    }
  }, []);
  return { cfg, error, put };
}
