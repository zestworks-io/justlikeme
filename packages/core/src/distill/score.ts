import type { Evidence } from '../types.js';
import { projectKey } from '../projects.js';

const HALF_LIFE_DAYS = 90;
// Correction / positive markers in English and Chinese (e.g. 不要 = "don't", 别 = "don't", 一定要/必须 = "must"; 就这样 = "just like that", 没错 = "right").
// A bare 要 ("want", "need", "will") is in most Chinese sentences, so it marks nothing.
const CORRECTION = /不要|别|不用|不需要|一定要|必须|don't|do not|never|always|remember|stop |instead/i;
const POSITIVE = /perfect|exactly|great|就这样|对的|没错|很好/i;

/** Confidence in [0,1]: more, fresher, corrective evidence from more projects → higher. */
export function score(evidence: Pick<Evidence, 'text' | 'project' | 'ts'>[], now: Date): number {
  if (!evidence.length) return 0;
  let weight = 0;
  for (const e of evidence) {
    const t = Date.parse(e.ts);
    const ageDays = Number.isFinite(t) ? Math.max(0, (now.getTime() - t) / 86_400_000) : HALF_LIFE_DAYS;
    let w = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    if (CORRECTION.test(e.text)) w *= 1.5;
    if (POSITIVE.test(e.text)) w *= 1.25;
    weight += w;
  }
  // A repo counts once, whichever subfolder or worktree it was worked in.
  const projects = new Set(evidence.map((e) => projectKey(e.project))).size;
  const base = 1 - Math.exp(-weight / 2);
  return Math.min(1, Number((base * (1 + 0.15 * (projects - 1))).toFixed(4)));
}
