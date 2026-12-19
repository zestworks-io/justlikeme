import { createInterface, emitKeypressEvents } from 'node:readline';
import { bold, cyan, dim } from './format.js';

/** A choice in a menu: what it shows, an optional quieter note after it, and what choosing it gives. */
export interface Option<T> {
  label: string;
  hint?: string;
  value: T;
}

/** The terminal, as the interactive commands use it (a script in tests). */
export interface Prompt {
  out(text: string): void;
  /** One key from `keys`; Ctrl-C, Ctrl-D and Escape give 'q'. */
  key(keys: string): Promise<string>;
  /** A line of text, starting from `initial`, trimmed; null when given up (Ctrl-C, Ctrl-D). */
  line(question: string, initial: string): Promise<string | null>;
  /** One of `options`, moved through with the arrow keys and chosen with Enter; null when given up (q, Escape, Ctrl-C). */
  select<T>(title: string, options: readonly Option<T>[], initial?: number): Promise<T | null>;
}

/** Whether someone is there to answer: both ends are a terminal. */
export const interactive = (): boolean => !!process.stdin.isTTY && !!process.stdout.isTTY;

type Key = { name?: string; ctrl?: boolean };

/** Reads keys in raw mode until `onKey` returns true. */
function readKeys(onKey: (str: string, k: Key) => boolean): Promise<void> {
  const input = process.stdin;
  emitKeypressEvents(input);
  return new Promise((resolve) => {
    input.setRawMode(true);
    input.resume();
    const listener = (str: string | undefined, k: Key | undefined) => {
      if (!onKey(str ?? '', k ?? {})) return;
      input.off('keypress', listener);
      input.setRawMode(false);
      input.pause();
      resolve();
    };
    input.on('keypress', listener);
  });
}

const quits = (k: Key) => k.name === 'escape' || (!!k.ctrl && (k.name === 'c' || k.name === 'd'));

/** Cut to `width` columns (one per character: close enough for a menu row, which must not wrap). */
const fit = (s: string, width: number) => (s.length > width ? `${s.slice(0, Math.max(0, width - 1))}…` : s);

export function terminalPrompt(): Prompt {
  const out = (s: string) => void process.stdout.write(s);
  return {
    out: (text) => out(`${text}\n`),
    async key(keys) {
      let got = 'q';
      await readKeys((str, k) => {
        const c = str.toLowerCase();
        if (quits(k)) return true;
        if (c.length !== 1 || !keys.includes(c)) return false;
        got = c;
        return true;
      });
      return got;
    },
    line: (question, initial) =>
      new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        let answer: string | null = null;
        rl.once('close', () => {
          process.stdin.pause();
          resolve(answer === null ? null : answer.trim());
        });
        // Without a listener, Ctrl-C would only pause the line and leave the command waiting.
        rl.once('SIGINT', () => rl.close());
        rl.question(question, (a) => {
          answer = a;
          rl.close();
        });
        rl.write(initial);
      }),
    async select(title, options, initial = 0) {
      if (!options.length) return null;
      let at = Math.min(Math.max(0, initial), options.length - 1);
      const width = () => (process.stdout.columns || 80) - 1;
      const height = () => Math.max(3, Math.min(options.length, (process.stdout.rows || 24) - 4));
      let top = 0;
      let drawn = 0;
      const draw = () => {
        const h = height();
        if (at < top) top = at;
        if (at >= top + h) top = at - h + 1;
        const rows = options.slice(top, top + h).map((o, i) => {
          const here = top + i === at;
          const text = fit(`${here ? '›' : ' '} ${o.label}${o.hint ? `  ${o.hint}` : ''}`, width());
          // Colored after cutting, so the escape codes never count as columns or get cut in half.
          const label = text.slice(0, 2 + o.label.length);
          const rest = text.slice(label.length);
          return here ? `${cyan(label)}${dim(rest)}` : `${label}${dim(rest)}`;
        });
        const more = options.length > h ? `  ${at + 1}/${options.length}` : '';
        // Every line fits the width: a wrapped one would take two rows, and the redraw would move up too few.
        const lines = [`${bold(fit(title, width() - more.length))}${dim(more)}`, ...rows, dim(fit('  ↑↓ move · Enter choose · q back', width()))];
        out(`${drawn ? `\x1b[${drawn}A` : ''}\x1b[J${lines.join('\n')}\n`);
        drawn = lines.length;
      };
      out('\x1b[?25l'); // no cursor blinking over the menu
      // The command ending while the menu is open (process.exit after an error) still gives the terminal its cursor back.
      const showCursor = () => void process.stdout.write('\x1b[?25h');
      process.once('exit', showCursor);
      draw();
      let chosen: number | null = null;
      try {
        await readKeys((str, k) => {
          if (quits(k) || str === 'q') return true;
          if (k.name === 'return' || k.name === 'enter') return (chosen = at), true;
          const page = height();
          const moves: Record<string, number> = { up: -1, k: -1, down: 1, j: 1, pageup: -page, pagedown: page, home: -options.length, end: options.length };
          const d = moves[k.name ?? ''];
          if (d === undefined) return false;
          at = Math.min(options.length - 1, Math.max(0, at + d));
          draw();
          return false;
        });
      } finally {
        // The menu goes; one line says what was chosen, so the scrollback reads as a record.
        out(`\x1b[${drawn}A\x1b[J\x1b[?25h`);
        process.off('exit', showCursor);
      }
      if (chosen === null) return null;
      out(`${dim(`${title}:`)} ${options[chosen].label}\n`);
      return options[chosen].value;
    },
  };
}
