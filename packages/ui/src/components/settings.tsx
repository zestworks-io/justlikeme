import type { Config } from '../types';
/** The pieces the Settings page's sections are made of: rows, switches, text settings, a job's schedule line. */
import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { api } from '../api';
import { t } from '../i18n';
import { ago, plural, soon } from '../format';
import type { RunRecord, Status } from '../types';

export type Put = (patch: Record<string, unknown>, optimistic?: (c: Config) => Config) => Promise<unknown>;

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

/** A config setting by the name the app shows it under (status.configProblem); one the app does not show, as written. */
export function settingName(key: string): string {
  const names: Record<string, () => string> = {
    'ui.theme': () => t('Theme'),
    'ui.language': () => t('Language'),
    ui: () => t('General'),
    remind: () => t('Remind me when something waits for me'),
    learn: () => t('Learn from new sessions on its own'),
    learnEveryHours: () => t('Learn every'),
    scan: () => t('Read history from the last'),
    catchUp: () => t('Catch up on learning when the computer wakes up'),
    github: () => t('Learn from my GitHub review comments'),
    agentWritten: () => t('Skip what agents wrote as me'),
    review: () => t('Review suggestions'),
    minQuotes: () => t('Suggest a rule after you have said it'),
    inboxExpiryDays: () => t('Clear undecided suggestions after'),
    activityRetentionDays: () => t('Clear Activity after'),
    minConfidence: () => t('Use rules at or above this sureness'),
    agent: () => t('Learning runs on'),
    extractModel: () => t('Model for reading history'),
    model: () => t('Model for combining and reviewing'),
    monthlyBudgetUsd: () => t('Monthly learning budget (USD)'),
    agents: () => t('Agents'),
    prompts: () => t('Prompts'),
  };
  return (names[key] ?? names[key.split('.')[0]])?.() ?? key;
}

type LearnJob = Status['jobs'][number];
/** Learning is on: running on its schedule, or waiting out the agent's usage limit, which ends by itself. */
export const learnOn = (j?: LearnJob): boolean => !j?.paused || !!j.pausedUntil;
/** Learning waits for the agent's usage limit, in words; null when it does not. */
export const limitNote = (j?: LearnJob): string | null =>
  j?.paused && j.pausedUntil ? t("Waiting for your agent's usage limit, tries again {when}", { when: soon(j.pausedUntil) }) : null;

/** The last look for new sessions failed (status.lastScanError). */
export const scanFailed = (error: string): string => t('The last read of your sessions failed: {error}. It is tried again every 10 minutes.', { error: error.replace(/\.$/, '') });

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
      return t('Learning is off. Turn it on first.');
    default:
      return undefined;
  }
}

/** When a scheduled job runs next and ran last, with Run now; its outcome shows as a note. */
export function JobLine({ job, onRun }: { job?: LearnJob; onRun?: () => Promise<string | void> }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setNote(null);
    try {
      setNote((await onRun?.()) || t('Done.'));
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const on = learnOn(job);
  const limit = limitNote(job);
  const next = !on ? t('Off') : limit ?? (job?.next ? t('Next {when}', { when: soon(job.next) }) : null);
  return (
    <span className="job-line">
      <span className="faint">
        {next}
        {next ? ' · ' : ''}
        {job?.lastRunAt ? t('last {when}', { when: ago(job.lastRunAt) }) : t('not run yet')}
      </span>
      {onRun ? <button type="button" className="ghost sm" disabled={busy || !on} onClick={run}>{busy ? t('Running…') : limit ? t('Try now') : t('Run now')}</button> : null}
      {note ? <span className="muted job-note" role="status">{note}</span> : null}
    </span>
  );
}

/** A run that ended in an error, said with what to do about it. `kind`: core's name for the error, when it has one. */
export class RunFailed extends Error {
  kind?: string;
  constructor({ error, problem }: Pick<RunRecord, 'error' | 'problem'>) {
    super(problem?.next ? `${t(problem.next)} (${problem.message})` : (problem?.message ?? error ?? t('Failed')));
    this.kind = problem?.kind;
  }
}

/**
 * Run now for learning (Inbox, Activity and Learning settings), through a usage-limit wait too. The
 * status is asked again once it runs and once it is done; resolves to the note JobLine shows then.
 */
export async function learnNow(job: LearnJob | undefined, refreshStatus: () => unknown): Promise<string> {
  if (limitNote(job)) await api.post('/api/jobs/learn/resume');
  const started = setTimeout(refreshStatus, 500);
  const run = await api
    .post<RunRecord>('/api/jobs/learn/run')
    .catch((e: Error) => {
      throw new Error(runError(e.message) ?? e.message);
    })
    .finally(() => (clearTimeout(started), refreshStatus()));
  if (run?.status === 'failed') throw new RunFailed(run);
  const found = run?.learned?.new.length ?? 0;
  if (run?.output?.includes("stopped: this month's learning budget is used up"))
    return found ? t("Stopped at this month's budget: {suggestions} found.", { suggestions: plural(found, 'suggestion') }) : t("Not run: this month's learning budget is used up.");
  return found ? t('Done: {suggestions} found.', { suggestions: plural(found, 'suggestion') }) : t('Done. Nothing new to learn.');
}
