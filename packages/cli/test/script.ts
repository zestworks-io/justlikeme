import type { Prompt } from '../src/tty.js';

/**
 * A terminal that presses these keys, types these lines and picks these menu entries (by value), in order, and keeps
 * what was printed. Running out, or a key or entry not offered, fails the test.
 */
export function script(keys: string[], lines: (string | null)[] = [], picks: unknown[] = []): Prompt & { text: () => string; menus: string[] } {
  const out: string[] = [];
  const menus: string[] = [];
  return {
    out: (t) => void out.push(t),
    key: async (allowed) => {
      const k = keys.shift();
      if (k === undefined || !allowed.includes(k)) throw new Error(`key ${k} not offered (${allowed})`);
      return k;
    },
    line: async () => {
      if (!lines.length) throw new Error('no line to type');
      return lines.shift()!;
    },
    select: async (title, options) => {
      menus.push(title);
      if (!picks.length) throw new Error(`nothing to pick in ${title}`);
      const want = picks.shift();
      if (want === null) return null;
      const o = options.find((x) => x.value === want || x.label === want);
      if (!o) throw new Error(`${String(want)} not offered in ${title}: ${options.map((x) => x.label).join(', ')}`);
      return o.value;
    },
    text: () => out.join('\n'),
    menus,
  };
}
