import { createHash } from 'node:crypto';
import { createGh, GhAuthError, type Gh } from '../github/gh.js';
import { pathReady } from '../shellpath.js';
import type { Evidence } from '../types.js';
import { isoTime } from './time.js';

export { GhAuthError };

const defaultGh = createGh();

interface Item {
  login: string;
  body: string;
  url: string;
  ts: string;
  /** On a review comment: the file it is on, and the diff around the line. */
  path?: string | null;
  hunk?: string | null;
  /** The GitHub App that posted it for the user (Copilot, an agent's app), if one did. */
  app?: string | null;
}

const ITEM_JQ =
  '.[] | {login: .user.login, body: (.body // ""), url: .html_url, ts: (.created_at // .submitted_at), path: .path, hunk: .diff_hunk, app: .performed_via_github_app.slug}';

/** Pull requests looked at side by side. */
const CONCURRENCY = 4;
/** The signed-in login is asked once an hour at most (it only changes when the user switches accounts). */
const LOGIN_TTL_MS = 60 * 60 * 1000;
let login: { value: string; at: number } | undefined;
/** For tests: ask for the login again. */
export const forgetLogin = () => void (login = undefined);

function parseLines(out: string): Item[] {
  const items: Item[] = [];
  for (const l of out.split('\n')) {
    if (!l.trim()) continue;
    try {
      items.push(JSON.parse(l));
    } catch {
      /* skip */
    }
  }
  return items;
}

/** Runs `fn` over `items`, `n` at a time, keeping their order. */
async function mapPool<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

interface Pr {
  number: number;
  repository: { nameWithOwner: string };
  updatedAt?: string;
}

/**
 * The user's own review comments and reviews on pull requests they reviewed since `since`, at most `limit`. A pull
 * request whose updatedAt is in `seen` (by `<repo>#<number>`) unchanged is skipped; `prs` lists the ones read in full,
 * to remember. A review comment carries the file it is on and its diff as `files` and `context`. One `agentWritten`
 * says an agent wrote is left out, its id in `skipped` (one stored before is forgotten), and does not count toward `limit`.
 */
export async function fetchReviewComments(opts: {
  since: string;
  limit: number;
  repos?: string[];
  gh?: Gh;
  seen?: ReadonlyMap<string, string>;
  agentWritten?: (c: { body: string; app?: string | null }) => boolean;
}): Promise<{ comments: Evidence[]; prs: { key: string; updatedAt: string }[]; skipped: string[] }> {
  await pathReady;
  const gh = (args: string[]) => (opts.gh ?? defaultGh).run(args);
  let me: string;
  try {
    if (!login || Date.now() - login.at > LOGIN_TTL_MS) login = { value: (await gh(['api', 'user', '--jq', '.login'])).trim(), at: Date.now() };
    me = login.value;
  } catch (e) {
    login = undefined;
    throw e;
  }
  const since = opts.since.slice(0, 10);
  const searchArgs = ['search', 'prs', '--reviewed-by=@me', `--updated=>=${since}`, '--limit', '200', '--json', 'url,number,repository,updatedAt'];
  if (opts.repos?.length) for (const r of opts.repos) searchArgs.push('--repo', r);
  let found: Pr[];
  try {
    found = JSON.parse((await gh(searchArgs)) || '[]') as Pr[];
  } catch (e) {
    if (e instanceof GhAuthError) login = undefined;
    throw e;
  }
  const key = (pr: Pr) => `${pr.repository.nameWithOwner}#${pr.number}`;
  const prs = found.filter((pr) => !pr.updatedAt || opts.seen?.get(key(pr)) !== pr.updatedAt);

  const read = (pr: Pr) =>
    Promise.all(['comments', 'reviews'].map(async (kind) => parseLines(await gh(['api', '--paginate', `repos/${pr.repository.nameWithOwner}/pulls/${pr.number}/${kind}`, '--jq', ITEM_JQ]))));
  const items = await mapPool(prs, CONCURRENCY, read);

  const comments: Evidence[] = [];
  const done: { key: string; updatedAt: string }[] = [];
  const skipped: string[] = [];
  for (let i = 0; i < prs.length; i++) {
    const pr = prs[i];
    const repo = pr.repository.nameWithOwner;
    for (const it of items[i].flat()) {
      if (it.login !== me || !it.body?.trim() || (it.ts && it.ts.slice(0, 10) < since)) continue;
      const id = 'rc-' + createHash('sha1').update(it.url).digest('hex').slice(0, 12);
      if (opts.agentWritten?.({ body: it.body, app: it.app })) {
        skipped.push(id);
        continue;
      }
      // Over the limit: this pull request is not remembered, so the rest of it is read next time.
      if (comments.length >= opts.limit) return { comments, prs: done, skipped };
      comments.push({
        id,
        kind: 'review-comment',
        text: it.body.trim(),
        project: `github:${repo}`,
        ts: isoTime(it.ts ?? ''),
        ref: it.url,
        ...(it.hunk ? { context: it.hunk } : {}),
        ...(it.path ? { files: [it.path] } : {}),
      });
    }
    if (pr.updatedAt) done.push({ key: key(pr), updatedAt: pr.updatedAt });
  }
  return { comments, prs: done, skipped };
}
