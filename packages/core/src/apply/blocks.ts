export const START = '<!-- justlikeme:start -->';
export const END = '<!-- justlikeme:end -->';

export type BlockResult = { ok: true; text: string } | { ok: false; reason: 'unclosed-marker' | 'duplicate-markers' | 'not-utf8' };

function count(s: string, needle: string): number {
  return s.split(needle).length - 1;
}

/** Replaces the managed block in `existing` (or appends one), leaving everything else byte-for-byte. */
export function replaceBlock(existing: string | null, body: string): BlockResult {
  const block = `${START}\n${body}\n${END}`;
  if (existing === null || existing === '') return { ok: true, text: block + '\n' };
  const starts = count(existing, START);
  const ends = count(existing, END);
  if (starts > 1 || ends > 1) return { ok: false, reason: 'duplicate-markers' };
  if (starts === 0 && ends === 0) {
    // UTF-16 without a byte order mark reads as UTF-8 with a NUL in every other place: our text would not fit in it.
    if (existing.includes('\0')) return { ok: false, reason: 'not-utf8' };
    const sep = existing.endsWith('\n') ? '\n' : '\n\n';
    return { ok: true, text: existing + sep + block + '\n' };
  }
  const s = existing.indexOf(START);
  const e = existing.indexOf(END);
  if (starts !== 1 || ends !== 1 || e < s) return { ok: false, reason: 'unclosed-marker' };
  return { ok: true, text: existing.slice(0, s) + block + existing.slice(e + END.length) };
}

/** Removes the managed block (and the blank line we added before it); other content is untouched. */
export function removeBlock(existing: string): BlockResult {
  if (!existing.includes(START) && !existing.includes(END)) return { ok: true, text: existing };
  const r = replaceBlock(existing, '');
  if (!r.ok) return r;
  const s = existing.indexOf(START);
  const e = existing.indexOf(END) + END.length;
  let before = existing.slice(0, s);
  let after = existing.slice(e);
  if (after.startsWith('\n')) after = after.slice(1);
  if (before.endsWith('\n\n')) before = before.slice(0, -1);
  return { ok: true, text: before + after };
}

/** The body inside the managed block, or null when there is none. */
export function blockBody(text: string | null): string | null {
  if (!text) return null;
  const s = text.indexOf(START);
  const e = text.indexOf(END);
  if (s < 0 || e < s) return null;
  return text.slice(s + START.length + 1, e - 1);
}
