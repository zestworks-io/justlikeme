/** The pieces the Settings page's sections are made of: rows, switches, text settings, a job's schedule line. */
import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { api } from '../api';
import { t } from '../i18n';
import { plural, when } from '../format';
import type { RunRecord, Status } from '../types';

/** An on/off setting, drawn as a switch (styles.css .switch); still a checkbox to assistive tech. */
export function Switch(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <span className="switch">
      <input type="checkbox" {...props} />
      <span aria-hidden="true" />
    </span>
  );
}

/** One setting: its name and explanation on the left, the control on the right (stacked on narrow screens). */
export function Row({ id, label, help, children, top }: { id?: string; label: ReactNode; help?: ReactNode; children: ReactNode; top?: boolean }) {
  return (
    <div className={`set-row${top ? ' top' : ''}`}>
      <div className="set-text">
        {id ? <label htmlFor={id} className="set-label">{label}</label> : <span className="set-label">{label}</span>}
        {help ? <span className="help">{help}</span> : null}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

/** Learning's schedule in words (core config learnCron), else the cron expression as written. */
export function describeCron(c: string): string {
  if (c === '15 * * * *') return t('Every hour');
  if (c === '15 9 * * *') return t('Once a day');
  const n = /^15 \*\/(\d+) \* \* \*$/.exec(c)?.[1];
  return n ? t('Every {n} hours', { n }) : c;
}

/** A text setting saved when the field is left (or Enter is pressed), not on every keystroke. */
export function TextSetting({ value, onSave, ...rest }: { value: string; onSave: (v: string) => unknown } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? value;
  const commit = () => {
    if (text !== null && text !== value) void onSave(text);
    setText(null);
  };
  return <input {...rest} value={shown} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} />;
}

/** The core's refusal codes for "run now", in words. */
function runError(code: string): string | undefined {
  switch (code) {
    case 'running':
      return t('Already running.');
    case 'paused':
      return t('Paused. Resume it first.');
    default:
      return undefined;
  }
}

/** When a scheduled job runs next and ran last, with Run now; its outcome shows as a note. */
export function JobLine({ job, on, onRun }: { job?: Status['jobs'][number]; on: boolean; onRun?: () => Promise<string | void> }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setNote(null);
    try {
      setNote((await onRun?.()) || t('Done.'));
    } catch (e) {
      const m = (e as Error).message;
      setNote(runError(m) ?? m);
    } finally {
      setBusy(false);
    }
  }
  const next = on && job?.next && !job.paused ? t('Next {when}', { when: when(job.next) }) : job?.paused && on ? t('Paused: {reason}', { reason: job.pauseReason ?? '' }) : on ? null : t('Off');
  return (
    <span className="job-line">
      <span className="faint">
        {next}
        {next ? ' · ' : ''}
        {job?.lastRunAt ? t('last {when}', { when: when(job.lastRunAt) }) : t('not run yet')}
      </span>
      {onRun ? <button type="button" className="ghost sm" disabled={busy || !on} onClick={run}>{busy ? t('Running…') : t('Run now')}</button> : null}
      {note ? <span className="muted job-note" role="status">{note}</span> : null}
    </span>
  );
}

/** Run now for learning (Activity and Learning settings): the note JobLine shows once it is done. */
export async function learnNow(): Promise<string> {
  const run = await api.post<RunRecord>('/api/jobs/learn/run');
  if (run?.status === 'failed') throw new Error(run.error ?? t('Failed'));
  // The learning job's log says how many suggestions it made ("distill: 3 candidates, …").
  const found = Number(/distill: (\d+) candidates/.exec(run?.output ?? '')?.[1] ?? 0);
  if (run?.output?.includes("stopped: this month's learning budget is used up"))
    return found ? t("Stopped at this month's budget: {suggestions} found.", { suggestions: plural(found, 'suggestion') }) : t("Not run: this month's learning budget is used up.");
  return found ? t('Done: {suggestions} found.', { suggestions: plural(found, 'suggestion') }) : t('Done. Nothing new to learn.');
}
