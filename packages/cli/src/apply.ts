import type { ApplyChange } from '@justlikeme/core';
import { cyan, describeChange, plural, reasonWords } from './format.js';
import type { Applied, Service } from './service.js';
import type { Prompt } from './tty.js';

/** Settings of the agents' folders (paths.ts) that a running service does not take from this shell. JLM_HOME is how it was found. */
const AGENT_ENV = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'COPILOT_HOME'] as const;

/** Says so when the apply goes through a running service while this shell names other agent folders. */
export function noteEnv(svc: Service): void {
  const set = svc.daemon ? AGENT_ENV.filter((k) => process.env[k]) : [];
  if (set.length)
    process.stderr.write(`jlm: applying through the running JustLikeMe service, which uses its own settings: ${set.join(', ')} set here ${set.length === 1 ? 'is' : 'are'} not used\n`);
}

const writable = (changes: readonly ApplyChange[]) => changes.filter((c) => !c.error).length;

/** `jlm apply --dry-run`: every change as a diff, and what running it would write. */
export function describePlan(changes: readonly ApplyChange[]): string {
  const ok = writable(changes);
  return `${changes.length ? `${changes.map(describeChange).join('\n\n')}\n\n` : ''}${ok ? `${plural(ok, 'file')} would change. Nothing was written: run jlm apply to write ${ok === 1 ? 'it' : 'them'}.` : changes.length ? 'None of this can be written.' : 'Nothing to apply.'}`;
}

/** What an apply did. Changes that could not be written count as skipped, not applied (the service counts every chosen one). */
export function describeApplied(r: Applied): { text: string; code: number } {
  const skipped = r.failed.length ? `\nSkipped:\n${r.failed.map((f) => `  ${f.target}: ${reasonWords(f.reason)}`).join('\n')}` : '';
  const code = r.failed.length ? 1 : 0;
  // Nothing written means no apply was made, so there is nothing to undo.
  if (!r.applyId) return { text: skipped ? `Nothing was written.${skipped}` : 'Nothing to apply.', code };
  return { text: `Applied: ${plural(Math.max(0, r.changed - r.failed.length), 'file')} changed. Your agents read the rules from their next session.${skipped}\nUndo with: jlm undo ${r.applyId}`, code };
}

/** After a review that accepted something: shows what an apply would write, and writes it on a yes. Returns the exit code. */
export async function offerApply(svc: Service, io: Prompt): Promise<number> {
  noteEnv(svc);
  const changes = await svc.plan();
  if (!writable(changes)) {
    io.out(`\n${describePlan(changes)}`);
    return 0;
  }
  io.out(`\n${changes.map(describeChange).join('\n\n')}\n\nWrite this to your agents now? ${cyan('y')} yes   ${cyan('n')} no (Enter)`);
  if ((await io.key('yn\r')) !== 'y') {
    io.out('Not written. Your agents get it when you run jlm apply.');
    return 0;
  }
  const { text, code } = describeApplied(await svc.apply());
  io.out(text);
  return code;
}
