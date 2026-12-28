import { useEffect, useState } from 'react';
import { api } from '../api';
import { ago, plural } from '../format';
import { t } from '../i18n';
import type { RunRecord, Status } from '../types';
import { limitNote, RunFailed } from './settings';
import { UsageSummary } from './Usage';

type Estimate = { since: string; messages: number; modelCalls: number };
type RebuildAnswer = { ok: true; run: RunRecord } | { ok: false; reason: string };

const sinceLabel = (s: string) => (/^\d+d$/.test(s) ? t('the last {n} days', { n: s.slice(0, -1) }) : t('since {date}', { date: s }));

async function refusal(reason: string): Promise<string> {
  if (reason === 'running') return t('Learning is already running. Try again when it finishes.');
  if (reason === 'paused') {
    // Off, or only waiting for the agent's usage limit: the status tells which.
    const status = await api.get<Status>('/api/status').catch(() => null);
    return limitNote(status?.jobs.find((j) => j.name === 'learn')) ?? t('Learning is off. Turn it on first.');
  }
  return reason;
}

/** "Rebuild from scratch…": says what it will read and roughly cost before it starts (Learning settings, Prompts). */
export function Rebuild({ onDone }: { onDone: () => void }) {
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function ask() {
    setNote(null);
    try {
      setEstimate(await api.get<Estimate>('/api/learn/rebuild'));
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
  }

  async function rebuild() {
    setBusy(true);
    setNote(null);
    try {
      const r = await api.post<RebuildAnswer>('/api/learn/rebuild');
      setEstimate(null);
      if (!r.ok) setNote({ ok: false, text: await refusal(r.reason) });
      else {
        setNote({ ok: r.run.status !== 'failed', text: r.run.status === 'failed' ? new RunFailed(r.run).message : t('Rebuilt. New suggestions wait in the inbox.') });
        onDone();
      }
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {estimate ? (
        <div className="confirm rebuild-confirm" role="group" aria-label={t('Rebuild from scratch')}>
          <p>
            <strong>{t('Relearn everything from {range}?', { range: sinceLabel(estimate.since) })}</strong>{' '}
            {t('Reads {messages} in about {calls}.', { messages: plural(estimate.messages, 'message'), calls: plural(estimate.modelCalls, 'model call') })}
          </p>
          <p className="help">
            {t('Pending suggestions are discarded and learned again. Rules you accepted and suggestions you rejected are kept.')}
          </p>
          <div className="actions">
            <button className="sm" disabled={busy || !estimate.modelCalls} onClick={rebuild}>{busy ? t('Rebuilding… this can take a while') : t('Rebuild')}</button>
            <button className="ghost sm" disabled={busy} onClick={() => setEstimate(null)}>{t('Cancel')}</button>
          </div>
        </div>
      ) : (
        <p className="rebuild-row">
          <button className="ghost sm" onClick={() => void ask()}>{t('Rebuild from scratch…')}</button>
        </p>
      )}
      {note ? <p className={note.ok ? 'muted' : 'error'} role="status">{note.text}</p> : null}
    </>
  );
}

/**
 * Under Learning settings: what the last run that used the model took (calls, tokens and cost, per model), and
 * "Rebuild from scratch…", which says what it will read and roughly cost before it starts.
 */
export function LearningExtras({ tick, onDone }: { tick: number; onDone: () => void }) {
  const [last, setLast] = useState<RunRecord | null>(null);

  const load = () =>
    api.get<RunRecord[]>('/api/runs?task=learn').then(
      (runs) => setLast((Array.isArray(runs) ? runs : []).find((r) => r.task === 'learn' && r.modelUsage?.calls) ?? null),
      () => {},
    );
  useEffect(() => void load(), [tick]);

  return (
    <div className="learning-extras">
      {last?.modelUsage ? (
        <div>
          <p className="help">{t('Last run that used the model, {when}:', { when: ago(last.endedAt ?? last.startedAt) })}</p>
          <UsageSummary usage={last.modelUsage} />
        </div>
      ) : null}

      <Rebuild onDone={() => (void load(), onDone())} />
    </div>
  );
}
