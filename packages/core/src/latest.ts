/**
 * The newest version of JustLikeMe on npm, for Settings → About's Check for updates (the CLI's `jlm ui`, and desktop
 * builds that cannot update themselves) and `jlm upgrade`. Asked only when the user asks: nothing checks on its own.
 */
import { CoreError } from './errors.js';

export const REGISTRY = 'https://registry.npmjs.org';
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** From npm's registry, or the one npm itself is set to use through npm_config_registry. */
export async function latestVersion(fetchFn: typeof fetch = fetch, registry = process.env.npm_config_registry || REGISTRY): Promise<string> {
  let res: Response;
  try {
    res = await fetchFn(`${registry.replace(/\/+$/, '')}/justlikeme/latest`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new CoreError(502, `could not reach npm (${(e as Error)?.message ?? e})`);
  }
  if (!res.ok) throw new CoreError(502, `npm answered ${res.status}`);
  const version = ((await res.json().catch(() => null)) as { version?: unknown } | null)?.version;
  if (typeof version !== 'string' || !VERSION.test(version)) throw new CoreError(502, 'npm did not say which version is newest');
  return version;
}

/** a > b for versions like 1.2.3 and 1.2.3-beta.1 (a prerelease is older than its release). */
export function newer(a: string, b: string): boolean {
  const parse = (v: string) => {
    const i = v.indexOf('-');
    return { nums: (i < 0 ? v : v.slice(0, i)).split('.').map((n) => Number(n) || 0), pre: i < 0 ? '' : v.slice(i + 1) };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) > (y.nums[i] ?? 0);
  if (!x.pre !== !y.pre) return !x.pre;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) > 0;
}
