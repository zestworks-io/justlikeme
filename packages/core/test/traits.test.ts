import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { plan, applyChanges } from '../src/apply/apply.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { appliesTo, parseScope, redundantScope, validScope } from '../src/playbooks/scope.js';
import { clearProjectCache } from '../src/projects.js';
import { clearTraitCache, detect, knownTraitsOf, restoreTraits, savedTraits, traitsOf } from '../src/traits.js';
import type { Rule } from '../src/types.js';
import { G, put } from './helpers/git.js';

let tmp: string;
const saved = { ...process.env };
beforeEach(() => {
  clearProjectCache();
  clearTraitCache();
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'jlm-traits-'))); // native: long names on Windows, as projectOf gives
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(tmp, { recursive: true, force: true });
});

const repo = (name: string, files: Record<string, string>) => {
  const root = join(tmp, name);
  for (const [f, c] of Object.entries(files)) put(root, f, c);
  G(root, 'init', '-q');
  return root;
};

describe('detect', () => {
  it('an Expo app with a Supabase backend and an LLM call', () => {
    const root = repo('keepic', {
      'package.json': JSON.stringify({ dependencies: { expo: '1', 'react-native': '1', '@supabase/supabase-js': '1', 'react-native-purchases': '1', openai: '1' } }),
      'supabase/functions/x/index.ts': '',
      'supabase/migrations/001.sql': '',
    });
    expect(detect(root)).toEqual(['mobile', 'ios', 'android', 'backend', 'expo', 'react-native', 'node', 'supabase', 'postgres', 'revenuecat', 'llm']);
  });

  it('a Next.js site, a Python ML repo, a Go API with Docker, a native iOS app', () => {
    expect(detect(repo('site', { 'package.json': JSON.stringify({ dependencies: { next: '1', 'react-dom': '1', stripe: '1' } }) }))).toEqual(['web', 'nextjs', 'react', 'node', 'stripe']);
    expect(detect(repo('ml', { 'requirements.txt': 'torch==2\nfastapi\n', 'nb/a.ipynb': '{}' }))).toEqual(['backend', 'python', 'ml']);
    expect(detect(repo('api', { 'go.mod': 'module x\nrequire github.com/gin-gonic/gin v1', Dockerfile: 'FROM x' }))).toEqual(['backend', 'go', 'docker']);
    expect(detect(repo('ios', { 'App.xcodeproj/project.pbxproj': '', 'App/ContentView.swift': 'import SwiftUI' }))).toEqual(['mobile', 'ios', 'swiftui']);
  });
});

describe('a folder holding other repos', () => {
  it('only counts its own files', () => {
    const ws = join(tmp, 'ws');
    repo('ws/app', { 'package.json': JSON.stringify({ dependencies: { expo: '1' } }) });
    put(ws, 'notes/a.py', '');
    expect(detect(ws)).toEqual([]);
  });
});

describe('has: scopes', () => {
  it('parse and validate; anything unknown (an old platform: scope too) is global', () => {
    expect(parseScope('has:ios,web')).toEqual({ kind: 'has', traits: ['ios', 'web'] });
    expect(parseScope('platform:android')).toEqual({ kind: 'global' });
    expect(validScope('platform:android')).toBe(false);
    expect(parseScope('project:/a|/b')).toEqual({ kind: 'project', refs: ['/a', '/b'] });
    expect(validScope('has:supabase,llm')).toBe(true);
    expect(validScope('has:cobol')).toBe(false);
    // Testing — Mobile covers iOS and Android: has:ios keeps a rule to iOS, mobile or both platforms say nothing more.
    expect(redundantScope('testing-mobile', 'has:ios')).toBe(false);
    expect(redundantScope('testing-mobile', 'has:mobile')).toBe(true);
    expect(redundantScope('testing-mobile', 'has:ios,android')).toBe(true);
    expect(redundantScope('testing-web', 'has:web')).toBe(true);
    expect(redundantScope('testing-mobile', 'has:backend')).toBe(false);
  });

});

describe('apply writes has: rules into the matching repos only', () => {
  const rule = (id: string, scope: string): Rule => ({ id, domain: 'review', type: 'rule', scope: scope as Rule['scope'], text: `rule ${id}`, evidenceIds: [], confidence: 0.9, updatedAt: 'x' });

  it('and empties the block of a repo that no longer matches', async () => {
    process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude');
    process.env.CODEX_HOME = join(tmp, 'codex');
    process.env.JLM_HOME = join(tmp, 'jlm');
    const app = repo('app', { 'package.json': JSON.stringify({ dependencies: { expo: '1' } }) });
    const api = repo('api', { 'go.mod': 'module x', Dockerfile: '' });
    const store = new PlaybookStore(openDb(':memory:'), join(tmp, 'jlm', 'playbooks'));
    store.upsert(rule('m', 'has:mobile'));
    store.upsert(rule('b', 'has:backend'));
    store.upsert(rule('two', `project:${app}|${api}`));
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, projects: [app, api] }));
    const appFile = readFileSync(join(app, 'CLAUDE.local.md'), 'utf8');
    const apiFile = readFileSync(join(api, 'CLAUDE.local.md'), 'utf8');
    expect(appFile).toContain('rule m');
    expect(appFile).toContain('rule two');
    expect(appFile).not.toContain('rule b');
    expect(apiFile).toContain('rule b');
    expect(apiFile).toContain('rule two');

    store.remove('two');
    store.remove('b');
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, projects: [app, api] }));
    expect(readFileSync(join(api, 'CLAUDE.local.md'), 'utf8')).not.toContain('rule');
  });
});

describe('what is kept of a repo', () => {
  it('appliesTo answers from what is known, however old; traitsOf reads the repo again after a minute', () => {
    const root = repo('app', { 'package.json': '{}' });
    expect(appliesTo('has:docker', root)).toBe(false);
    put(root, 'Dockerfile', '');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      expect(appliesTo('has:docker', root)).toBe(false);
      expect(traitsOf(root)).toContain('docker');
      expect(appliesTo('has:docker', root)).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it('what is old is read again in the background once asked for, whoever asks', async () => {
    const root = repo('app', { 'package.json': '{}' });
    expect(knownTraitsOf(root)).toEqual(['node']);
    put(root, 'Dockerfile', '');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      expect(knownTraitsOf(root)).toEqual(['node']);
      await vi.waitFor(() => expect(knownTraitsOf(root)).toContain('docker'), { timeout: 3000 });
    } finally {
      clock.mockRestore();
    }
  });

  it('only the repos asked for are saved: one left out or gone is not kept', () => {
    const [a, b] = [repo('a', { 'package.json': '{}' }), repo('b', { 'package.json': '{}' })];
    traitsOf(a);
    traitsOf(b);
    expect(savedTraits([a, join(tmp, 'never-read')])).toEqual({ [a]: ['node'] });
  });

  it('is saved for the next start: shown as it was until the repo is read again', () => {
    const root = repo('app', { 'package.json': '{}' });
    expect(traitsOf(root)).toEqual(['node']);
    const saved = JSON.parse(JSON.stringify(savedTraits([root])));
    put(root, 'Dockerfile', '');
    clearTraitCache();
    restoreTraits({ ...saved, [`${root}-2`]: ['node', 'no-such-trait'] });
    expect(knownTraitsOf(root)).toEqual(['node']);
    expect(knownTraitsOf(`${root}-2`)).toEqual(['node']);
    expect(traitsOf(root)).toContain('docker');
    for (const bad of [null, 'x', { [`${root}-3`]: 'node' }]) restoreTraits(bad);
    expect(knownTraitsOf(`${root}-3`)).toEqual([]);
  });
});
