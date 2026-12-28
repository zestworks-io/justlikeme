import { t } from '../i18n';
import { TYPE_LABEL, type Rule } from '../types';
import { DeleteRuleConfirm, holdWhy, RuleEditor, useRuleActions } from './RuleEditor';
import { InlineError } from './ui';

/**
 * One rule, managed in place: Edit (its wording, where it applies, its playbook), Hold back (kept in its playbook,
 * not sent; a held one gets Send to agents instead) or Delete (asked first: neither sent nor suggested again).
 */
export function RuleItem({ r, meta, held, onChanged }: { r: Rule; meta: string; held?: boolean; onChanged: () => unknown }) {
  const { editing, setEditing, asking, setAsking, busy, error, save, remove } = useRuleActions(r, onChanged);
  return (
    <li className={`outgoing${r.type === 'redline' ? ' is-redline' : ''}${held ? ' is-held' : ''}`}>
      <div className="outgoing-body">
        {editing ? (
          <RuleEditor r={r} busy={busy} onSave={save} onCancel={() => setEditing(false)} />
        ) : (
          <>
            <span className="outgoing-text">{r.text}</span>
            <span className="faint outgoing-meta"><span className={`tag tag-${r.type}`}>{TYPE_LABEL[r.type]}</span> · {meta}</span>
          </>
        )}
        {asking ? <DeleteRuleConfirm busy={busy} onDelete={remove} onCancel={() => setAsking(false)} /> : null}
        {error ? <InlineError>{error}</InlineError> : null}
      </div>
      {!asking && !editing ? (
        <span className="outgoing-actions">
          {held ? (
            <button className="ghost sm" disabled={busy} onClick={() => void save({ held: false })} aria-label={t('Send to agents: {rule}', { rule: r.text })}>{t('Send to agents')}</button>
          ) : (
            <>
              <button className="quiet sm" disabled={busy} onClick={() => setEditing(true)} aria-label={t('Edit: {rule}', { rule: r.text })}>{t('Edit')}</button>
              <button className="quiet sm" disabled={busy} onClick={() => void save({ held: true })} aria-label={t('Hold back: {rule}', { rule: r.text })} title={holdWhy()}>{t('Hold back')}</button>
              <button className="quiet sm" disabled={busy} onClick={() => setAsking(true)} aria-label={t('Delete: {rule}', { rule: r.text })}>{t('Delete')}</button>
            </>
          )}
        </span>
      ) : null}
    </li>
  );
}
