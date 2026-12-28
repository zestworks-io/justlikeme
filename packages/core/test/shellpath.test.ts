import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergePath, parseShellPath, readLoginShellPath } from '../src/shellpath.js';

describe('mergePath', () => {
  it('puts login-shell entries first, keeps current ones, adds fallbacks, and dedupes', () => {
    const out = mergePath({
      current: '/usr/bin:/bin',
      loginShell: '/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin',
      home: '/Users/me',
    });
    const parts = out.split(':');
    expect(parts.slice(0, 2)).toEqual(['/Users/me/.local/bin', '/opt/homebrew/bin']);
    expect(parts).toContain('/bin');
    expect(parts).toContain('/usr/local/bin');
    expect(new Set(parts).size).toBe(parts.length);
  });

  it('still finds the usual install dirs when the login shell could not be read (Finder launch)', () => {
    const parts = mergePath({ current: '/usr/bin:/bin:/usr/sbin:/sbin', loginShell: null, home: '/Users/me' }).split(':');
    for (const d of ['/Users/me/.local/bin', '/opt/homebrew/bin', '/usr/local/bin', '/Users/me/.npm-global/bin']) {
      expect(parts).toContain(d);
    }
  });
});

describe('parseShellPath', () => {
  it('extracts PATH between markers and ignores shell banner noise', () => {
    expect(parseShellPath('Welcome!\n__JLM_PATH__/a:/b__JLM_PATH__\n')).toBe('/a:/b');
  });
  it('returns null when markers are missing', () => {
    expect(parseShellPath('oops')).toBeNull();
  });
});

describe('readLoginShellPath', () => {
  it('gives up on time when the login shell ignores SIGTERM and hangs (it used to wait forever)', async () => {
    const shell = join(mkdtempSync(join(tmpdir(), 'jlm-shell-')), 'stuck-shell');
    writeFileSync(shell, "#!/bin/sh\ntrap '' TERM\nsleep 3\nsleep 3\n");
    chmodSync(shell, 0o755);
    const start = Date.now();
    expect(await readLoginShellPath(shell, 300)).toBeNull();
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
