import { locale, t } from './i18n';

/** "3 min ago", "yesterday", "Nov 20" — short relative times for list rows. */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const s = Math.round((now - ms) / 1000);
  if (s < 0) return when(iso);
  if (s < 60) return t('just now');
  if (s < 3600) return t('{n} min ago', { n: Math.floor(s / 60) });
  if (s < 86_400) return t('{n} h ago', { n: Math.floor(s / 3600) });
  if (s < 2 * 86_400) return t('yesterday');
  if (s < 7 * 86_400) return t('{n} days ago', { n: Math.floor(s / 86_400) });
  return new Date(ms).toLocaleDateString(locale(), { month: 'short', day: 'numeric' });
}

/** A local date and time without seconds. */
export function when(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

/**
 * "1 reply", "3 replies"; `many` defaults to `one` + s. The noun is translated, so the dictionaries hold both forms
 * ("reply" and "replies" → "条回复"), giving "3 条回复". A language whose number goes elsewhere puts `{n}` in the noun
 * ("rules" → "규칙 {n}개" gives "규칙 3개").
 */
export const plural = (n: number, one: string, many = `${one}s`) => {
  const noun = t(n === 1 ? one : many);
  return noun.includes('{n}') ? noun.replaceAll('{n}', String(n)) : `${n} ${noun}`;
};

/**
 * What waits to be applied (the status's counts), as the sidebar, the Inbox and Playbooks say it: the rules going into
 * agents' files or coming out, the Apply page's lists; with none, but files to change (a skill or layout change), those.
 * `stuck`: rules wait, but no file can be written now (the Apply page says what is wrong with them).
 */
export function waitingToApply(c: { unapplied?: number; unappliedFiles?: number } | undefined): { n: number; words: string; known: boolean; stuck: boolean } {
  const rules = c?.unapplied ?? 0;
  const files = c?.unappliedFiles ?? 0;
  /** False while the status leaves the counts out (before onboarding, while macOS asks about a folder). */
  const known = c?.unapplied !== undefined;
  return rules ? { n: rules, words: plural(rules, 'rule'), known, stuck: c?.unappliedFiles === 0 } : { n: files, words: plural(files, 'change'), known, stuck: false };
}

/** An amount in US dollars, written as the app's language writes numbers ($12.50, $12,50). */
export const money = (n: number) => `$${n.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A path with the home folder shown as `~` (macOS /Users/<name>, Linux /home/<name>). */
export const tildify = (p: string) => p.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');

/**
 * Splits a message into what the user typed and what they pasted: Claude Code's `<pasted_content>` blocks, fenced
 * code, and runs of log-like lines. Mirrors packages/core/src/pasted.ts: only the typed part is the user's own words.
 */
const BLOCK = /<pasted_content id="([^"]*)">\n?([\s\S]*?)(?:\n?<\/pasted_content id="\1">|$)/g;
/** A fenced block over several lines (an unclosed fence runs to the end). */
const FENCE = /(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g;

/** A line a program wrote: a stack frame, a timestamped or levelled log line, a compiler or package-manager error. */
const MACHINE_LINE = [
  /^\s+at\s+\S.*(?:\(.*:\d+(?::\d+)?\)|:\d+:\d+)\s*$/, // JS/Java frame
  /^\s*File ".*", line \d+/, // Python frame
  /^Traceback \(most recent call last\)/,
  /^\s*#\d+\s+0x[0-9a-f]+/i, // native frame
  /^\s*\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/, // 2026-11-20 10:00:00 …
  /^\s*\[?\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\]?\s/, // 10:00:00 …
  /^\s*\[?(?:TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|ERR|FATAL|CRITICAL)\]?[\s:]/,
  /^\s*(?:npm (?:ERR!|WARN)|pnpm ERR|yarn error|error TS\d+|warning TS\d+|E\/|W\/|I\/|D\/)/, // tools, logcat
  /^\s*\S+\.\w+:\d+:\d+:?\s/, // file.ts:12:3 message
  /^\s*\S+\.\w+\(\d+,\d+\):\s/, // file.ts(12,3): message
];
/** This many machine lines in a row (blank lines aside) are a paste. */
const MACHINE_RUN = 3;
const isMachine = (line: string) => MACHINE_LINE.some((re) => re.test(line));

/** Runs of machine lines, cut out of `text` into `pasted`. */
function cutMachineRuns(text: string, pasted: string[]): string {
  const lines = text.split('\n');
  const keep: string[] = [];
  let run: string[] = [];
  let machine = 0;
  const flush = () => {
    if (machine >= MACHINE_RUN) {
      pasted.push(run.join('\n').trim());
      keep.push('');
    } else keep.push(...run);
    run = [];
    machine = 0;
  };
  for (const line of lines) {
    if (isMachine(line)) {
      run.push(line);
      machine++;
    } else if (!line.trim() && run.length) run.push(line);
    else {
      flush();
      keep.push(line);
    }
  }
  flush();
  return keep.join('\n');
}

export function splitPasted(text: string): { own: string; pasted: string[] } {
  const pasted: string[] = [];
  let own = text.replace(BLOCK, (_m, _id: string, body: string) => {
    pasted.push(body.trim());
    return '\n';
  });
  own = own.replace(FENCE, (_m, lead: string, _f: string, body: string) => {
    if (body.trim()) pasted.push(body.trim());
    return `${lead}\n`;
  });
  own = cutMachineRuns(own, pasted);
  return { own: own.replace(/\n{3,}/g, '\n\n').trim(), pasted };
}


/** A date as it reads in a sentence: "Nov 3", with the year when not this one. */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return d.toLocaleDateString(locale(), { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** The day heading a dated row sits under: Today, Yesterday, a weekday this week, else the date (with the year when not this one). */
export function dayLabel(iso: string, now = new Date()): string {
  if (!iso) return t('date unknown');
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86400000);
  if (days === 0) return t('Today');
  if (days === 1) return t('Yesterday');
  if (days > 1 && days < 7) return d.toLocaleDateString(locale(), { weekday: 'long' });
  return d.toLocaleDateString(locale(), { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** A time ahead, as near as it reads: "3:15 PM" today, "tomorrow 9:00 AM", "Mon 8:00 AM" this week, else the date. */
export function soon(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(d) - start(now)) / 86400000);
  const time = d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return time;
  if (days === 1) return t('tomorrow {time}', { time });
  if (days > 1 && days < 7) return `${d.toLocaleDateString(locale(), { weekday: 'short' })} ${time}`;
  return when(iso);
}

/** What an agent said, on one line for a preview: its Markdown marks and line breaks taken out. */
export const plainLine = (md: string): string =>
  md.replace(/^…/, '').replace(/\*\*|\\?`+/g, '').replace(/^\s*(?:#{1,6}|[-*>])\s+/gm, '').replace(/\s+/g, ' ').trim();

/** Rows split into runs of the same day, in order. */
export function byDay<T>(rows: T[], at: (r: T) => string): { day: string; rows: T[] }[] {
  const out: { day: string; rows: T[] }[] = [];
  for (const r of rows) {
    const day = dayLabel(at(r));
    if (out.at(-1)?.day === day) out.at(-1)!.rows.push(r);
    else out.push({ day, rows: [r] });
  }
  return out;
}

/**
 * A "decide for me" pass in words, from its log (core autoResolve: "N accepted, M merged into rules you have, P playbooks
 * created, R reworded", then contradictions left and whether it applied); null when the log is not that.
 */
export function decidedSummary(output: string | undefined): string | null {
  const m = output?.match(/(\d+) accepted, (\d+) merged into rules you have, (\d+) playbooks created, (\d+) reworded/);
  if (!m) return null;
  const [accepted, merged, playbooks, reworded] = m.slice(1).map(Number);
  const left = Number(output!.match(/(\d+) contradictions left for you/)?.[1] ?? 0);
  const done = [
    accepted ? t('{rules} accepted', { rules: plural(accepted, 'rule') }) : '',
    merged ? t('{n} merged into rules you have', { n: merged }) : '',
    playbooks ? t('{playbooks} created', { playbooks: plural(playbooks, 'playbook') }) : '',
    reworded ? t('{rules} reworded', { rules: plural(reworded, 'rule') }) : '',
  ].filter(Boolean);
  return [
    // Separate clauses (each with its own verb in some languages): a dot reads right in every language.
    done.length ? done.join(' · ') : t('Nothing to decide'),
    left ? t('{contradictions} left for you', { contradictions: plural(left, 'contradiction') }) : '',
    /applied to your agents/.test(output!) ? t('applied to your agents') : '',
  ].filter(Boolean).join(' · ');
}
