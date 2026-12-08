/**
 * Claude Code wraps text the user pasted into a prompt as `<pasted_content id="…">…</pasted_content id="…">`.
 * Pasted text (logs, docs, notes an agent wrote) is not the user's own words, so it is never a source of their
 * standards: learning reads only what is outside these blocks. Mirrored in packages/ui/src/format.ts.
 *
 * Other agents keep no such marker, so paste-like blocks in any message count as pasted too: fenced code, stack
 * traces, and runs of log-like lines.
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

/** Whether a text may hold a paste: a marker, a fence, or enough lines for a run of machine lines. */
const mayHavePaste = (text: string) => text.includes('<pasted_content') || /```|~~~/.test(text) || text.split('\n', MACHINE_RUN).length >= MACHINE_RUN;

/** What learning reads from an evidence text: only the user's own words. */
export function ownWords(text: string): string {
  if (!mayHavePaste(text)) return text;
  const s = splitPasted(text);
  return s.pasted.length ? s.own : text;
}
