/**
 * The newest version of JustLikeMe on npm, for Settings → About's Check for updates (the CLI's `jlm ui`, and desktop
 * builds that cannot update themselves). Asked only when the user clicks it: nothing checks on its own.
 */
import { CoreError } from './errors.js';

export const REGISTRY_LATEST = 'https://registry.npmjs.org/justlikeme/latest';
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export async function latestVersion(fetchFn: typeof fetch = fetch): Promise<{ version: string }> {
  let res: Response;
  try {
    res = await fetchFn(REGISTRY_LATEST, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new CoreError(502, `could not reach npm (${(e as Error)?.message ?? e})`);
  }
  if (!res.ok) throw new CoreError(502, `npm answered ${res.status}`);
  const version = ((await res.json().catch(() => null)) as { version?: unknown } | null)?.version;
  if (typeof version !== 'string' || !VERSION.test(version)) throw new CoreError(502, 'npm did not say which version is newest');
  return { version };
}
