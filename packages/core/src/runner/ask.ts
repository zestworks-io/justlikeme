/** The model runner every caller is handed (tests inject fakes), and reading its JSON answers. */
import type { RunRequest, RunResult } from './run.js';

export type Runner = (req: RunRequest) => Promise<RunResult>;

/**
 * The model's JSON answer: the whole text, else a ```json fence, else the first balanced `{…}` in prose around it
 * ("Here are the rules: {…} Let me know…"). Throws when none of them is JSON.
 *
 * `expectKey`: the answer is an object with this key ("candidates"); among objects found in prose, the first that has
 * it wins over an earlier one that does not (an example `{"note": 1}` the model wrote before its answer).
 */
export function parseJson(text: string, expectKey?: string): unknown {
  const t = text.trim();
  const parse = (s: string): { v: unknown } | undefined => {
    try {
      return { v: JSON.parse(s) };
    } catch {
      return undefined;
    }
  };
  const has = (v: unknown) => !expectKey || (!!v && typeof v === 'object' && expectKey in v);
  // The whole answer as JSON is the answer, key or not.
  const bare = parse(t);
  if (bare) return bare.v;
  let first: { v: unknown } | undefined;
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const inFence = fenced ? parse(fenced[1]!) : undefined;
  if (inFence && has(inFence.v)) return inFence.v;
  first ??= inFence;
  for (let from = t.indexOf('{'); from >= 0; from = t.indexOf('{', from + 1)) {
    // A stray `{` that never closes ("use {braces" in prose) is skipped: a later object may still be whole.
    const end = balancedEnd(t, from);
    if (end < 0) continue;
    const obj = parse(t.slice(from, end + 1));
    if (obj && has(obj.v)) return obj.v;
    first ??= obj; // braces in prose, or an object without the key: try the next one
  }
  if (first) return first.v;
  return JSON.parse(t); // throws the parse error
}

/** Index of the `}` closing the `{` at `from` (strings and escapes respected), or -1. */
function balancedEnd(t: string, from: number): number {
  let depth = 0;
  let str = false;
  for (let i = from; i < t.length; i++) {
    const c = t[i];
    if (str) {
      if (c === '\\') i++;
      else if (c === '"') str = false;
    } else if (c === '"') str = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}
