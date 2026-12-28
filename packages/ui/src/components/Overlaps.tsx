import { useState } from 'react';
import { api } from '../api';
import { plural } from '../format';
import { useAction } from '../hooks/useAction';
import { t } from '../i18n';
import { playbookTitle, scopeLabel, TYPE_LABEL, type Rule, type RunProblem } from '../types';
import { RuleItem } from './RuleItem';
import { GrowingText, InlineError, ProblemText } from './ui';

/** GET /api/overlaps (core distill/overlaps.ts): accepted rules that repeat or contradict each other. */
interface Merge { id: string; rules: Rule[]; text: string; type: Rule['type']; scope: string }
interface Clash { id: string; rules: [Rule, Rule]; why: string }
export interface Overlaps { merges: Merge[]; clashes: Clash[]; /** Rules new or changed since they were last compared. */ uncompared: number }
export const NO_OVERLAPS: Overlaps = { merges: [], clashes: [], uncompared: 0 };

const where = (r: Rule) => [playbookTitle(r.domain), r.scope !== 'global' ? scopeLabel(r.scope) : null].filter(Boolean).join(' · ');
const url = (id: string, action: 'merge' | 'keep') => `/api/overlaps/${encodeURIComponent(id)}/${action}`;

/** Rules that say much the same: the one rule that would replace them, to edit before merging, over the ones it replaces. */
function MergeCard({ m, onChanged }: { m: Merge; onChanged: () => unknown }) {
  const [text, setText] = useState(m.text);
  const { busy, error, run } = useAction();
  const act = (action: 'merge' | 'keep') => run(async () => {
    await api.post(url(m.id, action), action === 'merge' ? { text: text.trim() } : {});
    await onChanged();
  });
  return (
    <li className="overlap" aria-label={t('Merge into one rule')}>
      <p className="overlap-head">{t('Merge into one rule')}</p>
      <GrowingText aria-label={t('Merged rule')} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      <span className="faint outgoing-meta"><span className={`tag tag-${m.type}`}>{TYPE_LABEL[m.type]}</span> · {scopeLabel(m.scope)}</span>
      <p className="overlap-sub">{t('Replaces')}</p>
      <ul className="overlap-rules">
        {m.rules.map((r) => <li key={r.id}>{r.text} <span className="faint">{where(r)}</span></li>)}
      </ul>
      {error ? <InlineError>{error}</InlineError> : null}
      <div className="actions">
        <button className="sm" disabled={busy || !text.trim()} onClick={() => void act('merge')}>{t('Merge {rules}', { rules: plural(m.rules.length, 'rule') })}</button>
        <button className="ghost sm" disabled={busy} onClick={() => void act('keep')}>{t('Keep separate')}</button>
      </div>
    </li>
  );
}

/** Two rules an agent cannot both follow: each can be edited, held back or deleted here, or both kept. */
function ClashCard({ c, onChanged }: { c: Clash; onChanged: () => unknown }) {
  const { busy, error, run } = useAction();
  const keep = () => run(async () => {
    await api.post(url(c.id, 'keep'));
    await onChanged();
  });
  return (
    <li className="overlap is-clash" aria-label={t('These contradict each other')}>
      <p className="overlap-head">{t('These contradict each other')}</p>
      <p className="overlap-why">{c.why}</p>
      <ul className="plain outgoing-list">
        {c.rules.map((r) => <RuleItem key={`${r.id}:${r.text}`} r={r} meta={where(r)} onChanged={onChanged} />)}
      </ul>
      {error ? <InlineError>{error}</InlineError> : null}
      <div className="actions">
        <button className="ghost sm" disabled={busy} onClick={() => void keep()}>{t('Keep both as they are')}</button>
      </div>
    </li>
  );
}

type Compared = { ok: true } | { ok: false; reason: 'running' | 'budget' } | { ok: false; reason: 'failed'; error: string; problem?: RunProblem };

/** Rules accepted or reworded since the last look are compared after the next learning run, or here, before applying. */
function CompareNow({ n, onChanged }: { n: number; onChanged: () => unknown }) {
  const { busy, error, setError, run } = useAction();
  const [failed, setFailed] = useState<Extract<Compared, { reason: 'failed' }> | null>(null);
  const compare = () => run(async () => {
    setFailed(null);
    const r = await api.post<Compared>('/api/overlaps/compare');
    if (r.ok) return void (await onChanged());
    if (r.reason === 'failed') return setFailed(r);
    setError(r.reason === 'running' ? t('Learning is already running. Try again when it finishes.')
      : t("This month's learning budget is used up."));
  });
  return (
    <div className="overlap-compare">
      <span className="muted" role="status">{busy ? t('Comparing your rules… this can take a minute.') : t('{rules} not checked yet for repeats and contradictions.', { rules: plural(n, 'rule') })}</span>
      <button type="button" className="ghost sm" disabled={busy} onClick={() => void compare()}>{t('Check now')}</button>
      {error ? <InlineError>{error}</InlineError> : null}
      {failed ? <InlineError><ProblemText {...failed} /></InlineError> : null}
    </div>
  );
}

/** The Apply page's first section: what to settle before the rules go out. Nothing here holds up an apply. */
export function OverlapList({ o, onChanged }: { o: Overlaps; onChanged: () => unknown }) {
  const n = o.clashes.length + o.merges.length;
  if (!n && !o.uncompared) return null;
  return (
    <section aria-label={t('Repeats and contradictions')}>
      {n ? (
        <>
          <h2 className="part-title">{t('Repeats and contradictions')} <span className="count">{n}</span></h2>
          <ul className="plain overlap-list">
            {o.clashes.map((c) => <ClashCard key={c.id} c={c} onChanged={onChanged} />)}
            {o.merges.map((m) => <MergeCard key={m.id} m={m} onChanged={onChanged} />)}
          </ul>
        </>
      ) : null}
      {o.uncompared ? <CompareNow n={o.uncompared} onChanged={onChanged} /> : null}
    </section>
  );
}
