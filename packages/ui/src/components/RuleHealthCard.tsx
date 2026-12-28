import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { plural, shortDate } from '../format';
import { useAction } from '../hooks/useAction';
import { useDraft } from '../hooks/useDraft';
import { t } from '../i18n';
import { playbookTitle, scopeLabel, TYPE_LABEL, type NotFollowed, type Rule, type StaleRule } from '../types';
import { QuoteList } from './EvidenceDrawer';
import { editKeys, GrowingText } from './ui';

/** Called after a change: a changed or removed rule reaches the agents on the next Apply to agents. */
type OnChanged = () => unknown;

const ruleUrl = (r: Rule, action = '') => `/api/rules/${encodeURIComponent(r.id)}${action}`;

/** The rule as the agents have it: type, playbook, where it applies, its wording. */
export function RuleHead({ r, children }: { r: Pick<Rule, 'type' | 'domain' | 'scope'>; children?: ReactNode }) {
  return (
    <div className="entry-meta">
      <span className={`tag tag-${r.type}`}>{TYPE_LABEL[r.type]}</span>
      <span>{playbookTitle(r.domain)}</span>
      {r.scope !== 'global' ? <span className="inbox-chip">{scopeLabel(r.scope)}</span> : null}
      {children}
    </div>
  );
}

/** Why a stale rule is offered for removal, in a few words for its row. */
export function staleReason(s: StaleRule): string {
  if (s.reason === 'gone') return t('Project folder is gone');
  if (s.reason === 'unsaid') return s.lastSaidAt ? t('Last said {date}', { date: shortDate(s.lastSaidAt) }) : t('Not said in 120 days');
  return s.lastWorkedAt ? t('No work there since {date}', { date: shortDate(s.lastWorkedAt) }) : t('No work there in 90 days');
}

/**
 * A rule that reached the agents and that the user still had to say again: firmer wording (the model's, or their own),
 * a red line, or more time. A changed rule clears the flag at once; the agents get it on the next apply.
 */
export function NotFollowedCard({ r, nf, onChanged }: { r: Rule; nf: NotFollowed; onChanged: OnChanged }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(nf.stronger ?? r.text);
  const { busy, error, run } = useAction();
  useDraft(editing);
  const put = (patch: { text?: string; type?: 'redline' }) => run(async () => {
    await api.put(ruleUrl(r), patch);
    setEditing(false);
    await onChanged();
  });
  const keepWatching = () => run(async () => {
    await api.post(ruleUrl(r, '/keep-watching'));
    await onChanged();
  });
  const changed = !!text.trim() && text.trim() !== r.text;
  const save = () => put({ text: text.trim() });
  const cancel = () => (setEditing(false), setText(nf.stronger ?? r.text));
  return (
    <article className={`entry review-row ${r.type === 'redline' ? 'is-redline' : ''}`} aria-label={`${TYPE_LABEL[r.type]}: ${r.text}`}>
      <div className="review-main">
        <RuleHead r={r} />
        {editing ? (
          <div className="edit" onKeyDown={editKeys({ busy, ready: changed, save, cancel })}>
            <GrowingText aria-label={t('Rule text')} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
            <div className="actions">
              <button className="sm" disabled={busy || !changed} onClick={() => void save()}>{t('Save')}</button>
              <button className="ghost sm" disabled={busy} onClick={cancel}>{t('Cancel')}</button>
            </div>
          </div>
        ) : (
          <p className="rule-text">{r.text}</p>
        )}
        <p className="health-line">{t('You said this again in {sessions} since it reached your agents on {date}.', { sessions: plural(nf.sessions, 'session'), date: shortDate(nf.appliedAt) })}{nf.since !== nf.appliedAt ? ` ${t('Counting since you chose to keep watching on {date}.', { date: shortDate(nf.since) })}` : ''}</p>
        {nf.stronger && !editing ? (
          <div className="similar-rule" role="group" aria-label={t('Suggested wording')}>
            <p className="similar-head">{t('Suggested wording')}</p>
            <blockquote>{nf.stronger}</blockquote>
          </div>
        ) : null}
        {error ? <p className="error" role="status">{error}</p> : null}
      </div>
      {!editing ? (
        <div className="review-actions">
          {nf.stronger ? <button className="ghost sm review-accept" disabled={busy} onClick={() => void put({ text: nf.stronger })}>{t('Use this wording')}</button> : null}
          {r.type !== 'redline' ? <button className="ghost sm" disabled={busy} onClick={() => void put({ type: 'redline' })}>{t('Make it a red line')}</button> : null}
          <button className="ghost sm" disabled={busy} onClick={() => setEditing(true)}>{t('Edit')}</button>
          <button className="ghost sm" disabled={busy} onClick={() => void keepWatching()} title={t('Leave it as it is and count again from now')}>{t('Keep watching')}</button>
        </div>
      ) : null}
      <section className="inline-quotes" aria-label={t('What you said again')}>
        <p className="inline-quotes-head">{t('What you said again, newest first.')}</p>
        <QuoteList ids={nf.evidenceIds} />
      </section>
    </article>
  );
}

/** A rule nobody said lately whose projects went quiet or are gone, or a global one unsaid for 120 days: remove it, or keep it. */
export function StaleCard({ r, s, onChanged }: { r: Rule; s: StaleRule; onChanged: OnChanged }) {
  const { busy, error, run } = useAction();
  const act = (action: '/delete' | '/keep') => run(async () => {
    await api.post(ruleUrl(r, action));
    await onChanged();
  });
  const why =
    s.reason === 'unsaid'
      ? s.lastSaidAt
        ? t("You last said this on {date}. If your agents follow it, keep it; if your work changed, remove it.", { date: shortDate(s.lastSaidAt) })
        : t("You haven't said this in 120 days. If your agents follow it, keep it; if your work changed, remove it.")
      : s.reason === 'gone'
      ? t("Its project folder is gone from this computer, and you haven't said it in 90 days.")
      : s.lastWorkedAt
        ? t("You haven't worked where it applies since {date}, or said it in 90 days.", { date: shortDate(s.lastWorkedAt) })
        : t("You haven't worked where it applies, or said it, in 90 days.");
  return (
    <article className={`entry review-row ${r.type === 'redline' ? 'is-redline' : ''}`} aria-label={`${TYPE_LABEL[r.type]}: ${r.text}`}>
      <div className="review-main">
        <RuleHead r={r} />
        <p className="rule-text">{r.text}</p>
        <p className="health-line">{why}</p>
        <p className="health-line">{t("Removing it keeps it out of your agents' files from the next apply, and it won't be suggested again.")}</p>
        {error ? <p className="error" role="status">{error}</p> : null}
      </div>
      <div className="review-actions">
        <button className="ghost sm review-reject" disabled={busy} onClick={() => void act('/delete')}>{t('Remove rule')}</button>
        <button className="ghost sm" disabled={busy} onClick={() => void act('/keep')} title={t('Not offered again for 90 days')}>{t('Keep')}</button>
      </div>
    </article>
  );
}
