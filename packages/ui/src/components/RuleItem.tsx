import { useState } from 'react';
import { api } from '../api';
import { useAction } from '../hooks/useAction';
import { t } from '../i18n';
import { TYPE_LABEL, type Rule } from '../types';
import { holdWhy, RuleEditor, type RulePatch } from './RuleEditor';
import { InlineError } from './ui';

/**
 * One rule, managed in place: Edit (its wording, where it applies, its playbook), Hold back (kept in its playbook,
 * not sent; a held one gets Send to agents instead) or Delete (asked first: neither sent nor suggested again).
 */
export function RuleItem({ r, meta, held, onChanged }: { r: Rule; meta: string; held?: boolean; onChanged: () => unknown }) {
  const [editing, setEditing] = useState(false);
  const [ask, setAsk] = useState(false);
  const { busy, error, run } = useAction();
  const put = (patch: RulePatch | { held: boolean }) => run(async () => {
    await api.put(`/api/rules/${encodeURIComponent(r.id)}`, patch);
    setEditing(false);
    await onChanged();
  });
  const remove = () => run(async () => {
    await api.post(`/api/rules/${encodeURIComponent(r.id)}/delete`);
    await onChanged();
  });
  return (
    <li className={`outgoing${r.type === 'redline' ? ' is-redline' : ''}${held ? ' is-held' : ''}`}>
      <div className="outgoing-body">
        {editing ? (
          <RuleEditor r={r} busy={busy} onSave={put} onCancel={() => setEditing(false)} />
        ) : (
          <>
            <span className="outgoing-text">{r.text}</span>
            <span className="faint outgoing-meta"><span className={`tag tag-${r.type}`}>{TYPE_LABEL[r.type]}</span> · {meta}</span>
          </>
        )}
        {ask ? (
          <span className="undo-ask" role="group" aria-label={t('Delete this rule?')}>
            <span><strong>{t('Delete this rule?')}</strong> <span className="muted">{t("Your agents stop getting it the next time you apply, and it won't be suggested again.")}</span></span>{' '}
            <button className="sm danger" autoFocus disabled={busy} onClick={() => void remove()}>{t('Delete')}</button>{' '}
            <button className="ghost sm" disabled={busy} onClick={() => setAsk(false)}>{t('Cancel')}</button>
          </span>
        ) : null}
        {error ? <InlineError>{error}</InlineError> : null}
      </div>
      {!ask && !editing ? (
        <span className="outgoing-actions">
          {held ? (
            <button className="ghost sm" disabled={busy} onClick={() => void put({ held: false })} aria-label={t('Send to agents: {rule}', { rule: r.text })}>{t('Send to agents')}</button>
          ) : (
            <>
              <button className="quiet sm" disabled={busy} onClick={() => setEditing(true)} aria-label={t('Edit: {rule}', { rule: r.text })}>{t('Edit')}</button>
              <button className="quiet sm" disabled={busy} onClick={() => void put({ held: true })} aria-label={t('Hold back: {rule}', { rule: r.text })} title={holdWhy()}>{t('Hold back')}</button>
              <button className="quiet sm" disabled={busy} onClick={() => setAsk(true)} aria-label={t('Delete: {rule}', { rule: r.text })}>{t('Delete')}</button>
            </>
          )}
        </span>
      ) : null}
    </li>
  );
}
