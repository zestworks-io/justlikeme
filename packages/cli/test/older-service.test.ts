// The built jlm beside a service of another version: a stand-in that answers as one, so what it does not know is said
// plainly, and `jlm status` is asked of it rather than worked out again.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

const CLI = join(__dirname, '..', 'dist', 'jlm.mjs');
let env: Record<string, string>;
let server: Server;
/** What the stand-in answers, by "METHOD path"; anything else is a path it does not have. */
let answers: Record<string, unknown>;

function jlm(...args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [CLI, ...args], { env });
    let out = '';
    let err = '';
    c.stdout.on('data', (b) => (out += b));
    c.stderr.on('data', (b) => (err += b));
    c.on('close', (code) => resolve({ code, out, err }));
  });
}

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'jlm-older-'));
  env = { PATH: '', HOME: root, USERPROFILE: root, JLM_HOME: join(root, 'jlm'), ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  answers = { 'GET /api/config': { minQuotes: 4 }, 'PUT /api/config': { minQuotes: 4 } };
  server = createServer((req, res) => {
    const a = answers[`${req.method} ${req.url}`];
    res.writeHead(a ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(a ?? { error: 'not found' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  mkdirSync(env.JLM_HOME, { recursive: true });
  writeFileSync(join(env.JLM_HOME, 'daemon.json'), JSON.stringify({ pid: process.pid, port: (server.address() as AddressInfo).port, token: 't', version: '0.4.0', by: 'app' }));
});
afterEach(() => new Promise((r) => server.close(r)));

describe('jlm beside a running JustLikeMe of another version', { timeout: 30_000 }, () => {
  it('says so, and what to do, when it does not have what is asked', async () => {
    const r = await jlm('review', 'list');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^jlm: the running JustLikeMe is 0\.4\.0 and this jlm is \d+\.\d+\.\d+\S*, so it does not know this command: run jlm upgrade/);
  });

  it('a setting it does not have is not reported as saved', async () => {
    const r = await jlm('config', 'set', 'learn', 'false');
    expect(r.code).toBe(1);
    expect(r.err).toContain('does not have the setting learn, so nothing was changed');
    expect((await jlm('config', 'set', 'minQuotes', '4')).out).toBe('minQuotes = 4\n');
  });

  it('status asks the service', async () => {
    answers['GET /api/status'] = { playbooks: [], onboarded: true, jobs: [], counts: { rules: 7, pending: 1, evidence: 9 } };
    expect((await jlm('status')).out).toMatch(/^Rules +7 \(still checking whether all are applied\)\nInbox +1 suggestion to review \(jlm review\)\n/);
  });
});
