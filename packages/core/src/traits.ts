/**
 * Project traits: what a repo is built with, detected from its files. A rule scoped `has:<trait>` applies to the
 * repos that have that trait, and apply writes it into each of them (see apply.ts), so it really only reaches them.
 *
 * Detection reads the repo's top three levels (bounded by walkFiles), package.json files (monorepos included),
 * and the usual Python/Go/Rust/Ruby/Dart manifests. Cached per root for a minute (not while macOS is still asking
 * for access to the repo's folder: folders.ts).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { folderReady, folderSkips } from './folders.js';
import { GRADLE, readTextSafe, walkFiles } from './fsutil.js';

type TraitGroup = 'platform' | 'stack' | 'service' | 'ai';

/** Every trait, in the order the picker shows them. `mobile` is iOS or Android. Mirrored in packages/ui/src/types.ts. */
const TRAITS = [
  { id: 'mobile', group: 'platform' },
  { id: 'ios', group: 'platform' },
  { id: 'android', group: 'platform' },
  { id: 'web', group: 'platform' },
  { id: 'backend', group: 'platform' },
  { id: 'expo', group: 'stack' },
  { id: 'react-native', group: 'stack' },
  { id: 'flutter', group: 'stack' },
  { id: 'swiftui', group: 'stack' },
  { id: 'nextjs', group: 'stack' },
  { id: 'react', group: 'stack' },
  { id: 'vue', group: 'stack' },
  { id: 'svelte', group: 'stack' },
  { id: 'node', group: 'stack' },
  { id: 'python', group: 'stack' },
  { id: 'go', group: 'stack' },
  { id: 'rust', group: 'stack' },
  { id: 'ruby', group: 'stack' },
  { id: 'supabase', group: 'service' },
  { id: 'firebase', group: 'service' },
  { id: 'postgres', group: 'service' },
  { id: 'stripe', group: 'service' },
  { id: 'revenuecat', group: 'service' },
  { id: 'docker', group: 'service' },
  { id: 'llm', group: 'ai' },
  { id: 'ml', group: 'ai' },
] as const satisfies readonly { id: string; group: TraitGroup }[];

export type Trait = (typeof TRAITS)[number]['id'];
export const TRAIT_IDS: readonly string[] = TRAITS.map((t) => t.id);

const cache = new Map<string, { at: number; traits: Trait[] }>();
const TTL_MS = 60_000;

export function clearTraitCache(): void {
  cache.clear();
}

/** The traits of the repo at `root` (a project root from projects.ts). */
export function traitsOf(root: string, now = Date.now()): Trait[] {
  const hit = cache.get(root);
  if (hit && now - hit.at < TTL_MS) return hit.traits;
  const skips = folderSkips();
  const traits = detect(root);
  if (folderSkips() === skips) cache.set(root, { at: now, traits });
  return traits;
}

const read = (p: string): string => readTextSafe(p) ?? '';

function json(p: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readTextSafe(p) ?? '');
  } catch {
    return undefined;
  }
}

const SERVER_JS = ['express', 'fastify', 'hono', 'koa', '@nestjs/core', '@hapi/hapi', 'elysia', '@trpc/server', 'graphql-yoga', 'apollo-server', '@apollo/server'];
const SERVER_PY = /^(fastapi|django|flask|starlette|sanic|aiohttp|tornado|litestar)\b/m;
const LLM_JS = ['openai', '@anthropic-ai/sdk', '@google/generative-ai', '@google/genai', 'ai', 'langchain', '@langchain/core', 'llamaindex', 'ollama', '@mistralai/mistralai', 'groq-sdk', 'replicate'];
const LLM_PY = /^(openai|anthropic|langchain[\w-]*|llama[-_]index|google-generativeai|google-genai|litellm|ollama|mistralai|groq|dspy)\b/m;
const ML_PY = /^(torch|tensorflow|keras|scikit-learn|sklearn|xgboost|lightgbm|jax|transformers|datasets|pytorch-lightning|mlx)\b/m;

/** The detection itself, exported for tests. */
export function detect(root: string): Trait[] {
  // A folder that holds other repos (a workspace folder) is only what is outside them.
  const all = walkFiles(root, 3);
  const nested = [...new Set(all.flatMap((f) => {
    const parts = f.split('/');
    return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
  }))].filter((d) => folderReady(root) && existsSync(join(root, d, '.git')));
  const files = nested.length ? all.filter((f) => !nested.some((d) => f.startsWith(`${d}/`))) : all;
  const has = (re: RegExp) => files.some((f) => re.test(f));
  const top = new Set(files.filter((f) => !f.includes('/')));
  const dirs = new Set(files.flatMap((f) => {
    const parts = f.split('/');
    return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
  }));

  // Every package.json in the top levels (a monorepo's apps and packages too).
  const deps = new Set<string>();
  for (const f of files.filter((x) => /(^|\/)package\.json$/.test(x))) {
    const pkg = json(join(root, f));
    for (const k of ['dependencies', 'devDependencies', 'peerDependencies'])
      for (const d of Object.keys((pkg?.[k] as Record<string, string>) ?? {})) deps.add(d);
  }
  const dep = (...names: string[]) => names.some((n) => deps.has(n));
  const depPrefix = (p: string) => [...deps].some((d) => d.startsWith(p));

  // Python requirements from requirements*.txt and pyproject.toml (one name per line is enough to match).
  const py = files
    .filter((f) => /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|Pipfile|setup\.py)$/.test(f))
    .map((f) => read(join(root, f)).replace(/^\s*["']?/gm, '').toLowerCase())
    .join('\n');
  const goMod = files.filter((f) => /(^|\/)go\.mod$/.test(f)).map((f) => read(join(root, f))).join('\n');
  const cargo = files.filter((f) => /(^|\/)Cargo\.toml$/.test(f)).map((f) => read(join(root, f))).join('\n');
  const gemfile = files.filter((f) => /(^|\/)Gemfile$/.test(f)).map((f) => read(join(root, f))).join('\n');
  const pubspec = files.filter((f) => /(^|\/)pubspec\.yaml$/.test(f)).map((f) => read(join(root, f))).join('\n');

  const out = new Set<Trait>();
  const add = (t: Trait, when: boolean) => when && out.add(t);

  const expo = dep('expo') || has(/(^|\/)app\.config\.(js|ts|json|mjs|cjs)$/) || files.some((f) => /(^|\/)app\.json$/.test(f) && !!json(join(root, f))?.expo);
  const flutter = !!pubspec && /\bflutter\s*:/.test(pubspec);
  add('expo', expo);
  add('react-native', dep('react-native'));
  add('flutter', flutter);
  add('ios', has(/\.(xcodeproj|xcworkspace)\//) || has(/\.(xcodeproj|xcworkspace)$/) || dirs.has('ios') || expo || (flutter && dirs.has('ios')));
  add('android', has(GRADLE) || dirs.has('android') || expo || (flutter && dirs.has('android')));
  add('swiftui', files.filter((f) => f.endsWith('.swift')).slice(0, 60).some((f) => /import SwiftUI/.test(read(join(root, f)))));

  add('nextjs', dep('next'));
  add('react', dep('react-dom'));
  add('vue', dep('vue', 'nuxt'));
  add('svelte', dep('svelte', '@sveltejs/kit'));
  add('web', out.has('nextjs') || out.has('react') || out.has('vue') || out.has('svelte') || dep('vite', 'astro', 'solid-js', '@angular/core') || dirs.has('web') || top.has('index.html') || (flutter && dirs.has('web')));

  add('node', deps.size > 0 || top.has('package.json'));
  add('python', !!py || files.filter((f) => f.endsWith('.py')).length >= 3);
  add('go', !!goMod);
  add('rust', !!cargo);
  add('ruby', !!gemfile);

  const serverFiles = has(/(^|\/)(Dockerfile|fly\.toml|wrangler\.toml|serverless\.ya?ml|Procfile|render\.yaml|railway\.json|app\.yaml)$/);
  const serverDirs = ['server', 'backend', 'api', 'functions', 'supabase/functions'].some((d) => dirs.has(d));
  add('backend', serverFiles || serverDirs || dep(...SERVER_JS) || SERVER_PY.test(py) || /\bnet\/http\b|gin-gonic|labstack\/echo|gofiber/.test(goMod) || /\b(axum|actix-web|rocket|warp)\b/.test(cargo) || /\b(rails|sinatra)\b/.test(gemfile) || dep('@supabase/functions-js') || has(/(^|\/)supabase\/migrations\//));

  add('supabase', dirs.has('supabase') || dep('@supabase/supabase-js') || /^supabase\b/m.test(py) || /\bsupabase_flutter\b/.test(pubspec));
  add('firebase', dep('firebase', 'firebase-admin', '@react-native-firebase/app') || top.has('firebase.json') || has(/GoogleService-Info\.plist$|google-services\.json$/));
  add('postgres', dep('pg', 'postgres', '@neondatabase/serverless', 'drizzle-orm', 'prisma', '@prisma/client') || /^(psycopg|psycopg2|asyncpg|sqlalchemy)\b/m.test(py) || has(/(^|\/)supabase\/migrations\//));
  add('stripe', dep('stripe', '@stripe/stripe-js', '@stripe/stripe-react-native') || /^stripe\b/m.test(py));
  add('revenuecat', dep('react-native-purchases', '@revenuecat/purchases-js') || /\bpurchases_flutter\b/.test(pubspec) || files.some((f) => /(^|\/)Package\.resolved$/.test(f) && /purchases-ios/i.test(read(join(root, f)))));
  add('docker', has(/(^|\/)(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/));

  add('llm', dep(...LLM_JS) || depPrefix('@ai-sdk/') || LLM_PY.test(py));
  add('ml', ML_PY.test(py) || has(/\.ipynb$/));

  add('mobile', out.has('ios') || out.has('android'));
  return TRAITS.map((t) => t.id).filter((t) => out.has(t));
}

/** How long what is old waits to be read again (knownTraitsOf): the requests the app makes with this one go first. */
const READ_AGAIN_AFTER_MS = 500;
const old = new Set<string>();
let readingAgain: NodeJS.Timeout | undefined;

/**
 * The traits last read, for what is only shown (rule health, the scope picker, path matches): given at once, and
 * once older than TTL_MS read again in the background, for the next ask. Apply uses traitsOf.
 */
export function knownTraitsOf(root: string): Trait[] {
  const hit = cache.get(root);
  if (!hit) return traitsOf(root);
  if (Date.now() - hit.at >= TTL_MS) {
    old.add(root);
    readingAgain ??= setTimeout(() => {
      readingAgain = undefined;
      const roots = [...old];
      old.clear();
      void refreshTraits(roots).catch(() => undefined);
    }, READ_AGAIN_AFTER_MS).unref();
  }
  return hit.traits;
}

/** Reads again what is old of these repos, one at a time so that requests are answered in between; `stop` ends it. */
export async function refreshTraits(roots: readonly string[], stop: () => boolean = () => false): Promise<void> {
  for (const root of roots) {
    if (stop()) return;
    traitsOf(root);
    await new Promise((r) => setImmediate(r));
  }
}

/** What is known of these repos, to save for the next start of the service (restoreTraits). */
export const savedTraits = (roots: readonly string[]): Record<string, Trait[]> =>
  Object.fromEntries(roots.flatMap((root) => (cache.has(root) ? [[root, cache.get(root)!.traits]] : [])));

/** Saved traits (savedTraits) count as old: shown until the repo is read again. Traits no longer known are dropped. */
export function restoreTraits(saved: unknown): void {
  for (const [root, traits] of Object.entries(saved && typeof saved === 'object' ? saved : {}))
    if (!cache.has(root) && Array.isArray(traits)) cache.set(root, { at: 0, traits: traits.filter((t): t is Trait => TRAIT_IDS.includes(t)) });
}

/** True when a repo with `traits` matches any of `want`. */
export const hasAny = (traits: readonly string[], want: readonly string[]): boolean => want.some((w) => traits.includes(w));
