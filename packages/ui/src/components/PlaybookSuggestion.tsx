import { useState } from 'react';
import { api } from '../api';
import { useAction } from '../hooks/useAction';
import { useDraft } from '../hooks/useDraft';
import { list, t } from '../i18n';
import { playbookTitle, type DomainId } from '../types';

/** Mirrors core distill/suggest.ts, with the rules it would take (core playbookSuggestions). */
export interface PlaybookSuggestionData {
  id: string;
  title: string;
  covers: string;
  when: string;
  items: { kind: 'candidate' | 'rule'; id: string; text: string; domain: DomainId }[];
  /** When learning suggested it (the Inbox's newest-first view). */
  createdAt?: string;
}

/**
 * A playbook learning suggests: several rules share a theme none of the user's playbooks covers. Creating it moves
 * them in (accepted rules and suggestions alike); "No thanks" means it is never suggested again.
 */
export function PlaybookSuggestion({ s, onChanged }: { s: PlaybookSuggestionData; onChanged: () => Promise<unknown> }) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(s.title);
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  useDraft(renaming);
  const from = list([...new Set(s.items.map((i) => playbookTitle(i.domain)))]);

  const decide = (kind: 'accept' | 'reject') => run(async () => {
    await api.post(`/api/playbook-suggestions/${s.id}`, kind === 'accept' ? { kind, title } : { kind });
    setRenaming(false);
    await onChanged();
  });

  return (
    <article className="panel pb-suggestion" aria-label={t('Suggested playbook: {name}', { name: s.title })}>
      {renaming ? (
        <div className="field">
          <label htmlFor={`pbs-${s.id}`}>{t('Name')}</label>
          <input id={`pbs-${s.id}`} value={title} maxLength={60} autoFocus onChange={(e) => setTitle(e.target.value)} />
        </div>
      ) : (
        <h3>{title}</h3>
      )}
      {s.covers ? <p>{s.covers[0].toUpperCase() + s.covers.slice(1)}</p> : null}
      <p className="muted">{t('{n} rules from {from} share this theme. Agents would load them when {when}.', { n: s.items.length, from, when: s.when || title.toLowerCase() })}</p>
      <button className="link" aria-expanded={open} onClick={() => setOpen((x) => !x)}>{open ? t('Hide the rules') : t('Show the rules')}</button>
      {open ? (
        <ul className="pb-suggestion-items">
          {s.items.map((i) => <li key={i.id}>{i.text} <span className="faint">· {playbookTitle(i.domain)}{i.kind === 'candidate' ? ` · ${t('to review')}` : ''}</span></li>)}
        </ul>
      ) : null}
      <div className="actions">
        <button className="sm" disabled={busy || !title.trim()} onClick={() => void decide('accept')}>{t('Create playbook')}</button>
        {!renaming ? <button className="ghost sm" disabled={busy} onClick={() => setRenaming(true)}>{t('Rename')}</button> : null}
        <button className="quiet sm" disabled={busy} onClick={() => void decide('reject')}>{t('No thanks')}</button>
      </div>
      {error ? <p className="error" role="status">{error}</p> : null}
    </article>
  );
}
