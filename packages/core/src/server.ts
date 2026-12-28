import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { ZodError } from 'zod';
import type { AgentChoice } from './apply/apply.js';
import type { ProblemId } from './agents/problems.js';
import { AGENT_KEYS } from './config.js';
import type { Core } from './core.js';
import { withProblem } from './core.js';
import { CoreError } from './errors.js';
import { openFolderSettings } from './folders.js';
import { latestVersion, newer } from './latest.js';
import type { AppUpdates } from './appupdate.js';
import type { Resolve, ReviewAction } from './distill/review.js';
import { RULE_TYPES, type DomainId, type RuleType, type Scope } from './types.js';
import { RULE_MAX } from './playbooks/format.js';
import { MAX_PATHS, validPaths, validScope } from './playbooks/scope.js';
import type { SessionStatus } from './sessions.js';


type Handler = (req: IncomingMessage, params: string[], body: unknown, url: URL) => Promise<unknown> | unknown;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};


function parseAction(b: unknown): ReviewAction {
  const a = b as { kind?: string; text?: string; scope?: string; domain?: string; ruleId?: string; resolve?: unknown; paths?: unknown };
  if (a?.kind === 'attach' && typeof a.ruleId === 'string' && a.ruleId) {
    if (a.text === undefined) return { kind: 'attach', ruleId: a.ruleId };
    if (typeof a.text === 'string' && a.text.trim()) return { kind: 'attach', ruleId: a.ruleId, text: a.text.trim() };
    throw new CoreError(400, 'invalid review action');
  }
  if (a?.kind === 'not-similar' && typeof a.ruleId === 'string' && a.ruleId) return { kind: a.kind, ruleId: a.ruleId };
  const resolve: { resolve?: Resolve } = a?.resolve === 'replace' || a?.resolve === 'keep-both' ? { resolve: a.resolve } : {};
  if (a?.resolve !== undefined && !resolve.resolve) throw new CoreError(400, 'invalid review action');
  if (a?.kind === 'accept') return { kind: a.kind, ...resolve };
  if (a?.kind === 'reject' || a?.kind === 'dismiss') return { kind: a.kind };
  if (a?.kind === 'edit' && typeof a.text === 'string' && a.text.trim()) return { kind: 'edit', text: a.text, ...resolve };
  if (a?.kind === 'scope' && typeof a.scope === 'string' && validScope(a.scope)) {
    if (a.paths === undefined) return { kind: 'scope', scope: a.scope as Scope };
    return { kind: 'scope', scope: a.scope as Scope, paths: pathsParam(a.paths) };
  }
  if (a?.kind === 'domain' && typeof a.domain === 'string' && a.domain) return { kind: 'domain', domain: a.domain };
  throw new CoreError(400, 'invalid review action');
}

function agentParam(key: string): AgentChoice {
  if (!(AGENT_KEYS as readonly string[]).includes(key)) throw new CoreError(404, `unknown agent ${key}`);
  return key as AgentChoice;
}

function domainParam(core: Core, d: string): DomainId {
  if (!core.hasPlaybook(d)) throw new CoreError(404, `unknown playbook ${d}`);
  return d;
}

/** A rule type from the URL (an unknown section is 404) or a body (400). */
function ruleTypeParam(t: string, status = 404): RuleType {
  if (!(RULE_TYPES as readonly string[]).includes(t)) throw new CoreError(status, `unknown section ${t}`);
  return t as RuleType;
}

/** Path limits from a request: a valid list, or null / [] to clear them (400 otherwise). */
function pathsParam(v: unknown): string[] | null {
  if (v === null || (Array.isArray(v) && !v.length)) return null;
  if (!validPaths(v)) throw new CoreError(400, `invalid paths: up to ${MAX_PATHS} project-relative patterns, no spaces, commas or ..`);
  return v;
}

/** A rule's words as stored: one kind of line break, trimmed, at most RULE_MAX characters (empty stays empty). */
function ruleText(raw: string): string {
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (text.length > RULE_MAX) throw new CoreError(400, `a rule is at most ${RULE_MAX} characters`);
  return text;
}

/** What the section editor opened with (Core.putSection): `seen`, the ids of its rules, and `was`, their texts by id. */
function openedWith(b: unknown): { seen?: string[]; was?: Record<string, string> } {
  const { seen, was } = (b ?? {}) as { seen?: unknown; was?: unknown };
  if (seen !== undefined && (!Array.isArray(seen) || seen.some((x) => typeof x !== 'string'))) throw new CoreError(400, 'seen must be a list of rule ids');
  if (was !== undefined && (!was || typeof was !== 'object' || Array.isArray(was) || Object.values(was).some((x) => typeof x !== 'string'))) throw new CoreError(400, 'was must be texts by rule id');
  return { seen: seen as string[] | undefined, was: was as Record<string, string> | undefined };
}

/** A section's rules from the section editor: `{ rules: [{ id?, text, scope }] }`, empty texts dropped. */
function sectionItems(b: unknown): { id?: string; text: string; scope: Scope; paths?: string[] }[] {
  const rules = (b as { rules?: unknown })?.rules;
  if (!Array.isArray(rules) || rules.length > 300) throw new CoreError(400, 'rules must be a list of at most 300');
  const out: { id?: string; text: string; scope: Scope; paths?: string[] }[] = [];
  for (const r of rules as Record<string, unknown>[]) {
    if (typeof r?.text !== 'string' || typeof r.scope !== 'string') throw new CoreError(400, 'each rule needs text and scope');
    const text = ruleText(r.text);
    if (!text) continue;
    if (!validScope(r.scope)) throw new CoreError(400, `invalid scope ${r.scope}`);
    const paths = r.paths === undefined ? null : pathsParam(r.paths);
    out.push({ ...(typeof r.id === 'string' && r.id ? { id: r.id } : {}), text, scope: r.scope as Scope, ...(paths ? { paths } : {}) });
  }
  return out;
}

/** A playbook's name and descriptions from a request body; only the fields sent. */
function playbookBody(b: unknown): { title?: string; covers?: string; when?: string } {
  const o = (b ?? {}) as Record<string, unknown>;
  const out: { title?: string; covers?: string; when?: string } = {};
  for (const k of ['title', 'covers', 'when'] as const) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== 'string') throw new CoreError(400, `${k} must be text`);
    out[k] = o[k] as string;
  }
  return out;
}

function optStr(b: unknown, key: string): string | undefined {
  const v = (b as Record<string, unknown> | undefined)?.[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new CoreError(400, `${key} must be a string`);
  return v;
}

/** Which agents an apply writes for: absent means all; otherwise a list of AGENT_KEYS. */
function applyAgents(b: unknown): AgentChoice[] | undefined {
  const v = (b as Record<string, unknown> | undefined | null)?.agents;
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((a) => !(AGENT_KEYS as readonly unknown[]).includes(a))) throw new CoreError(400, `agents must be a list of ${AGENT_KEYS.join(', ')}`);
  return v as AgentChoice[];
}

/** Route params are decoded once, here; a malformed escape is the client's error (400), not a 500. */
function decodeParam(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new CoreError(400, 'invalid URL encoding');
  }
}

const LIMIT_MAX = 500;
/** `?limit=`: a positive integer up to LIMIT_MAX (default `def`). */
function limitParam(url: URL, def: number | undefined, max = LIMIT_MAX): number | undefined {
  const l = url.searchParams.get('limit');
  if (l === null || l === '') return def;
  if (!/^\d+$/.test(l) || Number(l) < 1) throw new CoreError(400, 'invalid limit');
  return Math.min(Number(l), max);
}

function routes(core: Core, appUpdates?: AppUpdates): [string, RegExp, Handler][] {
  return [
    ['GET', /^\/api\/status$/, () => core.status()],
    ['POST', /^\/api\/folders\/open-settings$/, () => openFolderSettings()],
    // `newer`: than the version asking (`current`).
    ['GET', /^\/api\/latest-version$/, async (_r, _p, _b, url) => {
      const version = await latestVersion();
      return { version, newer: newer(version, url.searchParams.get('current') ?? '0.0.0') };
    }],
    // Only the desktop app's service can have the app update itself (jlm upgrade).
    ...(appUpdates
      ? ([
          ['GET', /^\/api\/app-update$/, () => appUpdates.state],
          ['POST', /^\/api\/app-update$/, () => appUpdates.request()],
        ] as [string, RegExp, Handler][])
      : []),
    ['GET', /^\/api\/estimate$/, () => core.estimate()],
    ['POST', /^\/api\/scan$/, () => core.scan()],
    ['POST', /^\/api\/distill$/, async () => withProblem(await core.distill())],
    ['GET', /^\/api\/prompts$/, () => core.prompts()],
    ['POST', /^\/api\/prompts\/try$/, (_r, _p, b) => core.tryReading((b as { sections?: unknown } | null)?.sections)],
    ['POST', /^\/api\/prompts\/try\/cancel$/, () => (core.cancelTry(), { ok: true })],
    ['POST', /^\/api\/prompts\/([a-z]+)\/again$/, (_r, [id]) => core.lookAgain(id)],
    ['GET', /^\/api\/learn\/rebuild$/, () => core.rebuildEstimate()],
    ['POST', /^\/api\/learn\/rebuild$/, async () => {
      const r = await core.rebuildLearning();
      return r.ok ? { ...r, run: withProblem(r.run) } : r;
    }],
    [
      'GET',
      /^\/api\/candidates$/,
      () => {
        // The list carries how many quotes each has; a card asks for their ids when it shows them (below).
        const { pending, waiting, conflicts } = core.candidates({ quotes: true });
        const slim = <C extends { evidenceIds: string[] }>({ evidenceIds, ...c }: C) => ({ ...c, evidenceCount: evidenceIds.length });
        return { pending: pending.map(slim), waiting: waiting.map(slim), conflicts, dismissed: core.dismissed().map(slim) };
      },
    ],
    // "Not now" undone: the suggestion comes back to the Inbox as it was.
    ['POST', /^\/api\/candidates\/([^/]+)\/restore$/, (_r, [id]) => (core.restoreCandidate(id), { ok: true })],
    ['GET', /^\/api\/candidates\/([^/]+)\/evidence-ids$/, (_r, [id]) => ({ ids: core.candidateEvidenceIds(id) })],
    ['POST', /^\/api\/candidates\/([^/]+)$/, (_r, [id], b) => ({ rule: core.review(id, parseAction(b)) })],
    ['GET', /^\/api\/playbooks$/, () => core.playbooks()],
    [
      'POST',
      /^\/api\/playbooks$/,
      (_r, _p, b) => {
        const input = playbookBody(b);
        return core.addPlaybook({ ...input, title: input.title ?? '' });
      },
    ],
    // An exported playbook's text (the page reads the file; the service opens no path the page names). `dryRun`: only what
    // it would do. The CLI sends one file, the page a list of `files` to import together.
    [
      'POST',
      /^\/api\/playbooks\/import$/,
      (_r, _p, b) => {
        const { dryRun, files } = (b ?? {}) as { dryRun?: unknown; files?: unknown };
        const file = (f: unknown) => {
          const into = optStr(f, 'into');
          return { text: optStr(f, 'text') ?? '', fileName: optStr(f, 'fileName') ?? '', ...(into === undefined ? {} : { into: domainParam(core, into) }) };
        };
        if (Array.isArray(files)) return core.importPlaybooks(files.map(file), dryRun === true);
        const { text, ...o } = file(b);
        return core.importPlaybook(text, { ...o, dryRun: dryRun === true });
      },
    ],
    ['GET', /^\/api\/playbooks\/export$/, () => core.exportPlaybooks()],
    ['GET', /^\/api\/playbooks\/([^/]+)\/export$/, (_r, [d]) => core.exportPlaybook(domainParam(core, d))],
    // Before /api/playbooks/:id, which would take `starting` (and `import`) as a playbook id (registry.ts keeps those ids free).
    ['GET', /^\/api\/playbooks\/starting$/, () => core.startingPlaybooks()],
    ['POST', /^\/api\/playbooks\/starting$/, () => (core.markPlaybooksChosen(), { ok: true })],
    ['POST', /^\/api\/playbooks\/([^/]+)$/, (_r, [d], b) => core.updatePlaybook(domainParam(core, d), playbookBody(b))],
    [
      'POST',
      /^\/api\/playbooks\/([^/]+)\/delete$/,
      (_r, [d], b) => {
        const to = (b as { moveTo?: unknown })?.moveTo;
        return core.deletePlaybook(domainParam(core, d), typeof to === 'string' ? domainParam(core, to) : undefined);
      },
    ],
    ['GET', /^\/api\/playbook-suggestions$/, () => core.playbookSuggestions()],
    [
      'POST',
      /^\/api\/playbook-suggestions\/([^/]+)$/,
      (_r, [id], b) => {
        const kind = (b as { kind?: unknown })?.kind;
        if (kind !== 'accept' && kind !== 'reject') throw new CoreError(400, 'kind must be accept or reject');
        return core.decidePlaybookSuggestion(id, { kind, ...playbookBody(b) });
      },
    ],
    [
      'PUT',
      /^\/api\/playbooks\/([^/]+)\/sections\/([a-z]+)$/,
      (_r, [d, type], b) => core.putSection(domainParam(core, d), ruleTypeParam(type), sectionItems(b), openedWith(b)),
    ],
    [
      'PUT',
      /^\/api\/playbooks\/([^/]+)$/,
      (_r, [d], b) => {
        const { markdown: md, was } = (b ?? {}) as { markdown?: unknown; was?: unknown };
        const domain = domainParam(core, d);
        if (typeof md !== 'string') throw new CoreError(400, 'markdown required');
        if (was !== undefined && typeof was !== 'string') throw new CoreError(400, 'was must be text');
        return core.putPlaybook(domain, md, was);
      },
    ],
    [
      'GET',
      /^\/api\/evidence\/([^/]+)$/,
      (_r, [id]) => {
        const e = core.evidence(id);
        if (!e) throw new CoreError(404, 'not found');
        return e;
      },
    ],
    [
      'PUT',
      /^\/api\/rules\/([^/]+)$/,
      (_r, [id], b) => {
        const raw = optStr(b, 'text');
        const text = raw === undefined ? undefined : ruleText(raw);
        const scope = optStr(b, 'scope');
        const domain = optStr(b, 'domain');
        const type = optStr(b, 'type');
        const rawPaths = (b as { paths?: unknown } | null)?.paths;
        const held = (b as { held?: unknown } | null)?.held;
        if (held !== undefined && typeof held !== 'boolean') throw new CoreError(400, 'held must be true or false');
        const edit = text !== undefined || scope !== undefined || domain !== undefined || type !== undefined || rawPaths !== undefined;
        // Holding back (or sending again) is its own change: the rule is not edited.
        if (held !== undefined && !edit) return core.holdRule(id, held);
        if (!edit) throw new CoreError(400, 'nothing to change');
        if (held !== undefined) throw new CoreError(400, 'hold or edit, not both');
        if (scope !== undefined && !validScope(scope)) throw new CoreError(400, 'invalid scope');
        const paths = rawPaths === undefined ? undefined : pathsParam(rawPaths);
        return core.editRule(id, { text, type: type === undefined ? undefined : ruleTypeParam(type, 400), scope: scope as Scope | undefined, domain: domain === undefined ? undefined : domainParam(core, domain), paths });
      },
    ],
    [
      'POST',
      /^\/api\/rules$/,
      (_r, _p, b) => {
        const text = ruleText(optStr(b, 'text') ?? '');
        const scope = optStr(b, 'scope') ?? 'global';
        const domain = optStr(b, 'domain');
        if (!text || !domain) throw new CoreError(400, 'text and domain required');
        if (!validScope(scope)) throw new CoreError(400, 'invalid scope');
        const rawPaths = (b as { paths?: unknown } | null)?.paths;
        return core.addRule({ text, domain: domainParam(core, domain), type: ruleTypeParam(optStr(b, 'type') ?? 'rule', 400), scope: scope as Scope, paths: rawPaths === undefined ? undefined : (pathsParam(rawPaths) ?? undefined) });
      },
    ],
    ['POST', /^\/api\/rules\/([^/]+)\/delete$/, (_r, [id]) => (core.deleteRule(id), { ok: true })],
    // Rule health (health.ts): rules not followed, rules gone stale, and the user's answers.
    // With the flagged rules themselves, so the Inbox shows them without reading every playbook.
    [
      'GET',
      /^\/api\/rule-health$/,
      () => {
        const h = core.ruleHealth();
        const flagged = new Set([...h.notFollowed, ...h.stale].map((x) => x.ruleId));
        return { ...h, rules: core.store.list().filter((r) => flagged.has(r.id)) };
      },
    ],
    // The Inbox's "Decide for me" button: decide what is ready once, and apply (Core.autoResolve).
    [
      'POST',
      /^\/api\/inbox\/decide$/,
      async () => {
        const r = await core.autoResolve({ now: true });
        if (!r) throw new CoreError(409, 'finish onboarding first');
        return r;
      },
    ],
    ['POST', /^\/api\/rules\/([^/]+)\/keep-watching$/, (_r, [id]) => (core.keepWatching(id), { ok: true })],
    ['POST', /^\/api\/rules\/([^/]+)\/keep$/, (_r, [id]) => (core.keepRule(id), { ok: true })],
    // Accepted rules that repeat or contradict each other (distill/overlaps.ts), and the user's answers.
    ['GET', /^\/api\/overlaps$/, () => core.ruleOverlaps()],
    ['POST', /^\/api\/overlaps\/compare$/, () => core.compareNow()],
    ['POST', /^\/api\/overlaps\/([^/]+)\/merge$/, (_r, [id], b) => core.mergeRules(id, ruleText(optStr(b, 'text') ?? ''))],
    ['POST', /^\/api\/overlaps\/([^/]+)\/keep$/, (_r, [id]) => (core.keepRulesApart(id), { ok: true })],
    ['GET', /^\/api\/apply\/plan$/, () => core.applyPlan()],
    ['GET', /^\/api\/apply\/rules$/, () => core.applyRules()],
    ['POST', /^\/api\/apply$/, (_r, _p, b) => core.apply(applyAgents(b))],
    [
      'POST',
      /^\/api\/apply\/replace$/,
      (_r, _p, b) => {
        const targets = (b as { targets?: unknown } | null)?.targets;
        if (!Array.isArray(targets) || targets.some((x) => typeof x !== 'string')) throw new CoreError(400, 'targets must be a list of paths');
        return core.replaceSkills(targets as string[]);
      },
    ],
    ['GET', /^\/api\/applies$/, () => core.applies()],
    ['GET', /^\/api\/applies\/([^/]+)\/rules$/, (_r, [id]) => core.appliedRules(id)],
    ['POST', /^\/api\/apply\/([^/]+)\/undo$/, async (_r, [id]) => ({ ok: true, ...(await core.undoApply(id)) })],
    [
      'GET',
      /^\/api\/runs$/,
      (_r, _p, _b, url) => {
        // ?task=<name> exact, or ?task=<prefix>*; without it, the newest runs of every task.
        // ?before=<ISO time> pages back; ?failed=1 keeps failures only; ?quiet=0 leaves out learning checks that did
        // not need the model; ?q=<words> keeps runs whose name, project, note, error or output has them.
        const q = url.searchParams;
        const task = q.get('task') || undefined;
        if (task !== undefined && !/^[\w-]+\*?$/.test(task)) throw new CoreError(400, 'invalid task');
        const before = q.get('before') || undefined;
        if (before !== undefined && Number.isNaN(Date.parse(before))) throw new CoreError(400, 'invalid before');
        return core.runs(limitParam(url, 50), task, { before, failed: q.get('failed') === '1', hideQuiet: q.get('quiet') === '0', q: q.get('q')?.slice(0, 200) || undefined });
      },
    ],
    [
      'GET',
      /^\/api\/activity$/,
      (_r, _p, _b, url) => {
        const d = url.searchParams.get('days');
        if (d && !/^\d{1,3}$/.test(d)) throw new CoreError(400, 'invalid days');
        return core.runSummary(d ? Math.max(1, Number(d)) : 7);
      },
    ],
    ['GET', /^\/api\/config$/, () => core.config],
    ['PUT', /^\/api\/config$/, (_r, _p, b) => core.putConfig(b)],
    [
      'GET',
      /^\/api\/sessions$/,
      (_r, _p, _b, url) => {
        const q = url.searchParams;
        const num = (k: string) => (q.get(k) ? Number(q.get(k)) || 0 : undefined);
        const status = q.get('status');
        if (status && status !== 'all' && status !== 'learning' && status !== 'left-out') throw new CoreError(400, 'status must be all, learning or left-out');
        return core.sessions({ q: q.get('q') ?? undefined, project: q.getAll('project').slice(0, 200), agent: q.get('agent') ?? undefined, status: (status ?? 'all') as SessionStatus, offset: num('offset'), limit: num('limit') });
      },
    ],
    ['GET', /^\/api\/sessions\/([^/]+)$/, (_r, [id]) => core.session(id)],
    ['GET', /^\/api\/repos$/, () => ({ repos: core.repos() })],
    // The Agents page: each agent, what was read from it, where its rules go, and the user's switches.
    ['GET', /^\/api\/agents$/, (_r, _p, _b, url) => core.agents(undefined, url.searchParams.get('fresh') === '1')],
    // The "Only when working on" field: files matched where the scope reaches, and patterns from the quotes' edited files.
    [
      'GET',
      /^\/api\/paths$/,
      (_r, _p, _b, url) => {
        const q = url.searchParams;
        const scope = q.get('scope') ?? 'global';
        if (!validScope(scope)) throw new CoreError(400, 'invalid scope');
        const paths = (q.get('paths') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
        if (paths.length && !validPaths(paths)) throw new CoreError(400, 'invalid paths');
        const evidence = (q.get('evidence') ?? '').split(',').filter(Boolean).slice(0, 200);
        return core.pathMatches(scope as Scope, paths, evidence);
      },
    ],
    [
      'POST',
      /^\/api\/agents\/([a-z]+)\/fix$/,
      (_r, [key], b) => {
        const { problem, fix } = (b ?? {}) as { problem?: unknown; fix?: unknown };
        if (typeof problem !== 'string' || typeof fix !== 'string') throw new CoreError(400, 'problem and fix required');
        return core.fixAgent(agentParam(key), problem as ProblemId, fix);
      },
    ],
    // Every file the next apply changes for the agent, from one plan (the review before applying).
    ['GET', /^\/api\/agents\/([a-z]+)\/previews$/, (_r, [key]) => core.agentPreviews(agentParam(key))],
    [
      'GET',
      /^\/api\/agents\/([a-z]+)\/preview$/,
      (_r, [key], _b, url) => {
        const path = url.searchParams.get('path');
        if (!path) throw new CoreError(400, 'path required');
        return core.agentPreview(agentParam(key), path);
      },
    ],
    [
      'POST',
      /^\/api\/exclusions$/,
      async (_r, _p, b) => {
        const x = b as { kind?: string; value?: string; on?: boolean };
        if ((x?.kind !== 'project' && x?.kind !== 'session') || typeof x.value !== 'string') throw new CoreError(400, 'kind and value required');
        const on = x.on !== false;
        core.exclude(x.kind, x.value, on);
        // Added back: read its files again now, so what was said there shows (and is learned from) without waiting.
        if (!on) await core.scan();
        return { ok: true };
      },
    ],
    [
      'POST',
      /^\/api\/jobs\/([^/]+)\/(pause|resume)$/,
      (_r, [name, act]) => core.switchJob(name, act === 'resume'),
    ],
    [
      'POST',
      /^\/api\/jobs\/([^/]+)\/run$/,
      async (_r, [name]) => {
        const r = await core.runJob(name);
        if (!r.ok) throw new CoreError(r.reason === 'unknown' ? 404 : 409, r.reason);
        return withProblem(r.run);
      },
    ],
    ['POST', /^\/api\/onboarded$/, () => (core.markOnboarded(), { ok: true })],
    [
      'GET',
      /^\/api\/runs\/([^/]+)$/,
      (_r, [id]) => {
        const r = core.getRun(id);
        if (!r) throw new CoreError(404, 'Run not found');
        return r;
      },
    ],
  ];
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 5 * 1024 * 1024) {
        reject(new CoreError(413, 'body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const s = Buffer.concat(chunks).toString('utf8');
      if (!s) return resolve(undefined);
      try {
        resolve(JSON.parse(s));
      } catch {
        reject(new CoreError(400, 'invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body ?? null));
}

function tokenOk(given: string | null | undefined, token: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function serveStatic(uiDir: string, pathname: string, res: ServerResponse): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false; // a malformed escape: 404, never an unhandled rejection
  }
  const rel = normalize(decoded).replace(/^([/\\])+/, '');
  if (rel.startsWith('..')) return false;
  let f = join(uiDir, rel || 'index.html');
  if (!existsSync(f) || statSync(f).isDirectory()) f = join(uiDir, 'index.html'); // SPA fallback
  if (!existsSync(f)) return false;
  const file = createReadStream(f);
  // A file that cannot be read (or is gone meanwhile, in an update) ends this answer, never the service.
  file.on('error', () => (res.headersSent ? res.destroy() : send(res, 500, { error: 'this file cannot be read' })));
  file.on('open', () => {
    res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' });
    file.pipe(res);
  });
  return true;
}

/** How long closing the server lets requests in flight finish before their sockets are closed. */
const CLOSE_GRACE_MS = 500;

export async function startServer(
  core: Core,
  opts: { port?: number; token?: string; uiDir?: string; appUpdates?: AppUpdates } = {},
): Promise<{ port: number; token: string; address: string; close(): Promise<void> }> {
  const token = opts.token ?? randomBytes(24).toString('hex');
  const table = routes(core, opts.appUpdates);
  // Agent detection starts now, so the app's first status does not wait for every agent's CLI.
  core.warmUp();
  const clients = new Set<ServerResponse>();
  core.on('event', (ev) => {
    const line = `data: ${JSON.stringify(ev)}\n\n`;
    for (const c of clients) c.write(line);
  });

  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'x-jlm-token, content-type');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT, OPTIONS');
    const base = 'http://127.0.0.1';
    if (!URL.canParse(req.url ?? '/', base)) throw new CoreError(400, 'invalid URL');
    const url = new URL(req.url ?? '/', base);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      if (opts.uiDir && req.method === 'GET' && serveStatic(opts.uiDir, url.pathname, res)) return;
      send(res, 404, { error: 'not found' });
      return;
    }
    // Only the event stream takes the token as a query parameter (EventSource cannot send headers).
    const queryToken = url.pathname === '/api/events';
    const given = (req.headers['x-jlm-token'] as string | undefined) ?? (queryToken ? url.searchParams.get('token') : null);
    if (!tokenOk(given, token)) {
      send(res, 401, { error: 'unauthorized' });
      return;
    }
    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    for (const [method, re, h] of table) {
      if (method !== req.method) continue;
      const m = url.pathname.match(re);
      if (!m) continue;
      const body = method === 'GET' ? undefined : await readBody(req);
      send(res, 200, await h(req, m.slice(1).map(decodeParam), body, url));
      return;
    }
    send(res, 404, { error: 'not found' });
  };
  // Whatever goes wrong with one request is that request's answer: an error nobody catches would end the service.
  const server = createServer((req, res) => {
    answer(req, res).catch((e: Error) => {
      if (res.headersSent) res.destroy();
      else if (e instanceof CoreError) send(res, e.status, { error: e.message });
      else if (e instanceof ZodError) send(res, 400, { error: 'invalid input', issues: e.issues });
      else send(res, 500, { error: e.message });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number; address: string };
  return {
    port: addr.port,
    token,
    address: addr.address,
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of clients) c.end();
        server.close(() => resolve());
        // Idle keep-alive sockets go now; a request still in flight (a slow /api/status from the UI) gets a short grace,
        // then its socket is closed too, so quitting never waits on it.
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), CLOSE_GRACE_MS).unref();
      }),
  };
}
