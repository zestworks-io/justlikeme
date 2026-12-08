import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** git in `cwd` with a fixed identity and no signing (tests never depend on the user's git config); trimmed stdout. */
export const G = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

/** Writes `content` to `root/rel`, creating folders. */
export function put(root: string, rel: string, content: string): void {
  const f = join(root, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, content);
}

/** Stages everything in `cwd` and commits it. */
export function commitAll(cwd: string, msg: string): void {
  G(cwd, 'add', '-A');
  G(cwd, 'commit', '-q', '-m', msg);
}
