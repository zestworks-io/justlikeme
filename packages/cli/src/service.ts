import { request } from 'node:http';
import { Core, PlaybookStore, loadConfig, openDb, runningDaemon, type ExportedPlaybook, type ImportResult, type Rule, type RuleType } from '@justlikeme/core';
import type { Listing, Suggestion } from './review.js';

export type Config = ReturnType<typeof loadConfig>;
type Method = 'GET' | 'POST' | 'PUT';
type Daemon = { port: number; token: string };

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
export async function viaDaemon<T>(daemon: Daemon, path: string, method: Method = 'POST', json?: unknown): Promise<T> {
  const r = await callAndWait(daemon, path, method, json);
  if (r.status !== 200) throw new Error((r.body as { error?: string }).error ?? `HTTP ${r.status}`);
  return r.body as T;
}

/** This process's own core, on the same data as the app. Settings changed through it are saved, as the app saves them. */
export function localCore(): Core {
  const db = openDb();
  return new Core({ db, store: new PlaybookStore(db), config: loadConfig(), persistConfig: true });
}

export interface Status {
  playbooks: { id: string; title: string }[];
  counts: { unapplied?: number; covered?: number; waiting?: number; playbooks?: number; notFollowed?: number };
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
  config(): Promise<Config>;
  putConfig(patch: unknown): Promise<Config>;
}

export async function connect(): Promise<Service> {
  const daemon = await runningDaemon();
  if (daemon) {
    const call = <T>(path: string, method: Method = 'GET', body?: unknown) => viaDaemon<T>(daemon, path, method, body);
    const rule = (id: string) => `/api/rules/${encodeURIComponent(id)}`;
    return {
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
    status: () => core.status(),
    playbooks: async () => core.playbooks(),
    repos: async () => core.repos(),
    addRule: async (r) => core.addRule(r as never),
    editRule: async (id, patch) => void core.editRule(id, patch as never),
    holdRule: async (id, held) => void core.holdRule(id, held),
    deleteRule: async (id) => core.deleteRule(id),
    exportPlaybook: (id) => core.exportPlaybook(id),
    importPlaybook: (text, o) => core.importPlaybook(text, o),
    config: async () => core.config,
    putConfig: async (patch) => core.putConfig(patch),
  };
}
