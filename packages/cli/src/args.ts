import { parseArgs } from 'node:util';

/**
 * Each command's options, those of them that take a value, and how many arguments it takes. Anything else is refused: a
 * mistyped --dry-run must not write.
 */
export const COMMANDS = {
  ui: { options: ['json'], args: 0 },
  daemon: { options: [], args: 0 },
  status: { options: ['json'], args: 0 },
  doctor: { options: ['json'], args: 0 },
  learn: { options: ['json'], args: 0 },
  review: { options: ['json'], args: 2 },
  rules: { options: ['here', 'yes', 'json'], args: 2 },
  // The rule's words may come unquoted: every argument is part of them.
  add: { options: ['playbook', 'type', 'here', 'json'], values: ['playbook', 'type'], args: Infinity },
  config: { options: ['json'], args: 3 },
  export: { options: ['out', 'force', 'json'], values: ['out'], args: Infinity },
  import: { options: ['into', 'dry-run', 'json'], values: ['into'], args: Infinity },
  apply: { options: ['dry-run', 'json'], args: 0 },
  undo: { options: ['json'], args: 1 },
  upgrade: { options: ['check', 'json'], args: 0 },
  uninstall: { options: ['keep-data', 'yes', 'json'], args: 0 },
} as const satisfies Record<string, { options: readonly string[]; values?: readonly string[]; args: number }>;
export type Command = keyof typeof COMMANDS;

/** A mistake in how the command was typed (exit code 2). */
export class UsageError extends Error {}

/** Edits (insert, delete, replace) from one word to the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length];
}

/** The known word closest to a mistyped one, if any is close. */
function closest(typed: string, known: readonly string[]): string | undefined {
  const best = known.map((k) => ({ k, d: distance(typed, k) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= Math.max(1, Math.floor(best.k.length / 3)) ? best.k : undefined;
}

export interface Parsed {
  command?: Command;
  help: boolean;
  /** The command whose help was asked for: `jlm rules --help`, `jlm help rules`. */
  topic?: Command;
  version: boolean;
  args: string[];
  has: (option: string) => boolean;
  /** The value given to an option that takes one. */
  value: (option: string) => string | undefined;
}

/** Every option that takes a value, whichever command has it: parseArgs must know them to read the value after them. */
const VALUED = [...new Set(Object.values(COMMANDS).flatMap((c) => ('values' in c ? c.values : [])))];

/** The command line, checked against COMMANDS. */
export function parse(argv: string[]): Parsed {
  const { tokens } = parseArgs({
    args: argv, allowPositionals: true, strict: false, tokens: true,
    options: {
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }, yes: { type: 'boolean', short: 'y' },
      ...Object.fromEntries(VALUED.map((v) => [v, { type: 'string' as const }])),
    },
  });
  const options = tokens.filter((t) => t.kind === 'option');
  const [name, ...args] = tokens.flatMap((t) => (t.kind === 'positional' ? [t.value] : []));
  const given = new Set(options.map((o) => o.name));
  const values = new Map(options.flatMap((o) => (o.value !== undefined ? [[o.name, o.value] as const] : [])));
  const out: Parsed = { help: given.has('help') || name === 'help', version: given.has('version'), args, has: (o) => given.has(o), value: (o) => values.get(o) };
  if (out.help || out.version) {
    const topic = name === 'help' ? args[0] : name;
    return topic !== undefined && Object.hasOwn(COMMANDS, topic) ? { ...out, topic: topic as Command } : out;
  }
  if (name !== undefined && !Object.hasOwn(COMMANDS, name)) {
    const near = closest(name, Object.keys(COMMANDS));
    throw new UsageError(`unknown command: ${name}${near ? ` (did you mean ${near}?)` : ''}`);
  }
  const command = name as Command | undefined;
  const known: readonly string[] = command ? COMMANDS[command].options : [];
  const valued: readonly string[] = command && 'values' in COMMANDS[command] ? (COMMANDS[command] as { values: readonly string[] }).values : [];
  for (const o of options) {
    if (!known.includes(o.name)) {
      const near = closest(o.name, known);
      throw new UsageError(`${command ? `${command} has no option` : 'unknown option'} ${o.rawName}${near ? ` (did you mean --${near}?)` : ''}`);
    }
    if (valued.includes(o.name)) {
      if (!o.value) throw new UsageError(`${o.rawName} needs a value`);
    } else if (o.value !== undefined) throw new UsageError(`${o.rawName} takes no value`);
  }
  if (command && args.length > COMMANDS[command].args) throw new UsageError(`${command}: unexpected argument ${args[COMMANDS[command].args]}`);
  return { ...out, command };
}
