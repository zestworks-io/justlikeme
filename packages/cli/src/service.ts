import { request } from 'node:http';
import { Core, PlaybookStore, loadConfig, openDb, runningDaemon, type ApplyChange, type ExportedPlaybook, type ImportResult, type Rule, type RuleType } from '@justlikeme/core';
import type { Listing, Suggestion } from './review.js';

export type Config = ReturnType<typeof loadConfig>;
type Method = 'GET' | 'POST' | 'PUT';
type Daemon = { pid: number; port: number; token: string; version?: string };

/** Set by build.mjs from package.json. */
declare const JLM_VERSION: string;

/**
 * Calls the running service and waits for its answer however long it takes: a learning run can outlast fetch's
 * five-minute header timeout, which would report a failure while learning goes on.
 */
export function callAndWait(daemon: Daemon, path: string, method: Method = 'POST', json?: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = json === undefined ? undefined : JSON.stringify(json);
    const headers: Record<string, string> = { 'x-jlm-token': daemon.token };
    if (payload !== undefined) Object.assign(headers, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) });
    const req = request({ host: '127.0.0.1', port: daemon.port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c: string) => (text += c)).on('end', () => {
        let body: unknown = {};
        try {
          body = JSON.parse(text);
        } catch {
          /* not JSON: the status says enough */
        }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('error', reject).end(payload);
  });
}

/** The service's answer, or its error as an exception. */
async function viaDaemon<T>(daemon: Daemon, path: string, method: Method = 'POST', json?: unknown): Promise<T> {
  const r = await callAndWait(daemon, path, method, json);
  const { error } = (r.body ?? {}) as { error?: string };
  // Its answer for a path it does not have ("no such rule" and the like say more): it is older or newer than this jlm.
  if (r.status === 404 && error === 'not found' && daemon.version !== JLM_VERSION)
    throw new Error(`the running JustLikeMe is ${daemon.version ?? 'an older version'} and this jlm is ${JLM_VERSION}, so it does not know this command: run jlm upgrade, or quit JustLikeMe and start it again`);
  // The status goes with it, as on core's own errors.
  if (r.status !== 200) throw Object.assign(new Error(error ?? `HTTP ${r.status}`), { status: r.status });
  return r.body as T;
}

/** This process's own core, on the same data as the app. Settings changed through it are saved, as the app saves them. */
export function localCore(): Core {
  const db = openDb();
  return new Core({ db, store: new PlaybookStore(db), config: loadConfig(), persistConfig: true });
}

/** What the commands read of a status (core status()). Only what every version has is certain: a running service can be older. */
export interface Status {
  playbooks: { id: string; title: string }[];
  counts: { rules: number; pending: number; evidence: number; unapplied?: number; covered?: number; waiting?: number; playbooks?: number; notFollowed?: number };
  onboarded: boolean;
  /** `pausedUntil`: a usage-limit pause, which ends by itself. */
  jobs?: { name: string; paused: boolean; pauseReason?: string; pausedUntil?: string }[];
  spending?: { over: boolean; budgetUsd?: number };
  /** Settings in config.json that were invalid and went back to their default. */
  configProblem?: string[];
  lastScanError?: string;
}
export interface Applied {
  applyId: string;
  failed: { target: string; reason: string }[];
  changed: number;
}
/** `skipped`: files left as they are. `held`: rules held back, as "Decide for me" would write them again. */
export interface Undone {
  skipped?: string[];
  held?: number;
}
export type HeldRule = Rule & { held?: true };
export interface Playbook {
  id: string;
  title: string;
  rules: HeldRule[];
}
export interface Repo {
  root: string;
  name: string;
}
export interface NewRule {
  domain: string;
  type: RuleType;
  text: string;
  scope: string;
}

/**
 * What the commands read and change: through the running service while there is one (it owns the data then, and
 * tells the app at once), otherwise through a core of this process's own.
 */
export interface Service {
  /** The running service, when it goes through one. */
  daemon?: Daemon;
  candidates(): Promise<Listing>;
  review(id: string, action: Record<string, unknown>): Promise<void>;
  status(): Promise<Status>;
  playbooks(): Promise<Playbook[]>;
  repos(): Promise<Repo[]>;
  addRule(rule: NewRule): Promise<Rule>;
  editRule(id: string, patch: { text?: string; scope?: string }): Promise<void>;
  holdRule(id: string, held: boolean): Promise<void>;
  deleteRule(id: string): Promise<void>;
  exportPlaybook(id: string): Promise<ExportedPlaybook>;
  importPlaybook(text: string, o: { fileName: string; into?: string; dryRun: boolean }): Promise<ImportResult>;
  plan(): Promise<ApplyChange[]>;
  /** Also records what reached the agents (rule health). */
  apply(): Promise<Applied>;
  undo(applyId: string): Promise<Undone>;
  config(): Promise<Config>;
  putConfig(patch: unknown): Promise<Config>;
}

export async function connect(): Promise<Service> {
  const daemon = await runningDaemon();
  if (daemon) {
    const call = <T>(path: string, method: Method = 'GET', body?: unknown) => viaDaemon<T>(daemon, path, method, body);
    const rule = (id: string) => `/api/rules/${encodeURIComponent(id)}`;
    return {
      daemon,
      candidates: () => call<Listing>('/api/candidates'),
      review: async (id, action) => void (await call(`/api/candidates/${encodeURIComponent(id)}`, 'POST', action)),
      status: () => call<Status>('/api/status'),
      playbooks: () => call<Playbook[]>('/api/playbooks'),
      repos: async () => (await call<{ repos: Repo[] }>('/api/repos')).repos,
      addRule: (r) => call<Rule>('/api/rules', 'POST', r),
      editRule: async (id, patch) => void (await call(rule(id), 'PUT', patch)),
      holdRule: async (id, held) => void (await call(rule(id), 'PUT', { held })),
      deleteRule: async (id) => void (await call(`${rule(id)}/delete`, 'POST')),
      exportPlaybook: (id) => call<ExportedPlaybook>(`/api/playbooks/${encodeURIComponent(id)}/export`),
      importPlaybook: (text, o) => call<ImportResult>('/api/playbooks/import', 'POST', { text, ...o }),
      plan: () => call<ApplyChange[]>('/api/apply/plan'),
      apply: () => call<Applied>('/api/apply', 'POST', {}),
      undo: (id) => call<Undone>(`/api/apply/${encodeURIComponent(id)}/undo`, 'POST'),
      config: () => call<Config>('/api/config'),
      putConfig: (patch) => call<Config>('/api/config', 'PUT', patch),
    };
  }
  const core = localCore();
  const slim = ({ evidenceIds, ...c }: Omit<Suggestion, 'evidenceCount'> & { evidenceIds: string[] }): Suggestion => ({ ...c, evidenceCount: evidenceIds.length });
  return {
    candidates: async () => {
      const { pending, waiting, conflicts } = core.candidates({ quotes: true });
      return { pending: pending.map(slim), waiting: waiting.map(slim), conflicts: conflicts as [string, string][] };
    },
    review: async (id, action) => void core.review(id, action as never),
    // Planned first: a status leaves out what is not applied until that is known, and here nobody would ask again.
    status: async () => {
      await core.applyPlan().catch(() => {});
      return core.status();
    },
    playbooks: async () => core.playbooks(),
    repos: async () => core.repos(),
    addRule: async (r) => core.addRule(r as never),
    editRule: async (id, patch) => void core.editRule(id, patch as never),
    holdRule: async (id, held) => void core.holdRule(id, held),
    deleteRule: async (id) => core.deleteRule(id),
    exportPlaybook: (id) => core.exportPlaybook(id),
    importPlaybook: (text, o) => core.importPlaybook(text, o),
    plan: () => core.applyPlan(),
    apply: () => core.apply(),
    undo: (id) => core.undoApply(id),
    config: async () => core.config,
    putConfig: async (patch) => core.putConfig(patch),
  };
}
