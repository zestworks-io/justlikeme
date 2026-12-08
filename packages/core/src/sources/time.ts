import type { Session } from '../types.js';

/** A timestamp as UTC ISO (`…Z`), whatever form or zone the agent wrote it in; '' when missing or not a date. */
export function isoTime(x: unknown): string {
  if ((typeof x !== 'string' || !x.trim()) && typeof x !== 'number') return '';
  const d = new Date(x);
  return Number.isFinite(d.getTime()) ? d.toISOString() : '';
}

/**
 * Every time in a session as UTC ISO, so they sort and compare as strings (evidence `ts >= since`, health's
 * `started > since`). A message without one takes the session's start: '' would drop it from every date range.
 */
export function withTimes(s: Session): Session {
  for (const m of s.messages) m.ts = isoTime(m.ts);
  const times = s.messages.map((m) => m.ts).filter(Boolean).sort();
  const start = isoTime(s.startedAt) || times[0] || '';
  for (const m of s.messages) if (!m.ts) m.ts = start;
  s.startedAt = start;
  s.endedAt = isoTime(s.endedAt) || times.at(-1) || start;
  return s;
}
