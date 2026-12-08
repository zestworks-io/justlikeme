import { useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';
import { playbookList, playbookTitle, type DomainId } from '../types';
import { Select } from './Select';
import { ConfirmBox } from './ui';

/** What the form edits; `id` is set for a playbook that exists. */
export interface PlaybookFields {
  id?: DomainId;
  title: string;
  covers: string;
  when: string;
  /** Work style: rules from deleted playbooks move there, so it can be renamed but not deleted. */
  core?: boolean;
}

/**
 * A new playbook, or an existing one's name and descriptions. "What belongs here" tells learning which suggestions go
 * in it; "Agents use it when" is the line its skill is found by. Deleting is DeletePlaybook, from the playbook's header.
 */
export function PlaybookForm({ initial, onSaved, onCancel }: {
  initial: PlaybookFields;
  onSaved: (id: DomainId) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<PlaybookFields>) => setD((x) => ({ ...x, ...patch }));

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const save = () => act(async () => {
    // An unchanged name is left out: a built-in's shown name is its translation, and storing it would pin that language.
    const body = { ...(initial.id && d.title.trim() === initial.title ? {} : { title: d.title }), covers: d.covers, when: d.when };
    const p = initial.id ? await api.post<{ id: DomainId }>(`/api/playbooks/${initial.id}`, body) : await api.post<{ id: DomainId }>('/api/playbooks', body);
    onSaved(p.id);
  });

  return (
    <form className="panel playbook-form" aria-label={initial.id ? t('Playbook details') : t('New playbook')} onSubmit={(e) => (e.preventDefault(), void save())}>
      <div className="field">
        <label htmlFor="pb-title">{t('Name')}</label>
        <input id="pb-title" value={d.title} maxLength={60} required autoFocus={!initial.id} onChange={(e) => set({ title: e.target.value })} placeholder={t('For example: Desktop apps')} />
      </div>
      <div className="field">
        <label htmlFor="pb-covers">{t('What belongs here')}</label>
        <textarea id="pb-covers" rows={2} maxLength={400} value={d.covers} onChange={(e) => set({ covers: e.target.value })} placeholder={t('The kind of rule that goes here, and what stays in other playbooks.')} />
        <p className="help">{t('Learning uses this to decide which suggestions go here.')}</p>
      </div>
      <div className="field">
        <label htmlFor="pb-when">{t('Agents use it when')}</label>
        <input id="pb-when" maxLength={200} value={d.when} onChange={(e) => set({ when: e.target.value })} placeholder={t('For example: building or packaging desktop apps')} />
        <p className="help">{t('Your agents load these rules when their work matches this.')}</p>
      </div>
      <div className="actions">
        <button type="submit" disabled={busy || !d.title.trim()}>{initial.id ? t('Save') : t('Add playbook')}</button>
        <button type="button" className="ghost" onClick={onCancel}>{t('Cancel')}</button>
      </div>
      {initial.id && initial.core ? <p className="help">{t('Rules from deleted playbooks move here, so it can be renamed but not deleted.')}</p> : null}
      {error ? <p className="error" role="status">{error}</p> : null}
    </form>
  );
}

/** Deleting one of the user's playbooks (never a core one): its rules and suggestions move to another first. */
export function DeletePlaybook({ id, onDeleted, onCancel }: { id: DomainId; onDeleted: () => void; onCancel: () => void }) {
  const others = playbookList().filter((p) => p.id !== id);
  const [moveTo, setMoveTo] = useState<DomainId>(others.some((p) => p.id === 'workstyle') ? 'workstyle' : others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/playbooks/${id}/delete`, { moveTo });
      onDeleted();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <ConfirmBox
      label={t('Delete playbook')}
      danger
      error={error}
      actions={<>
        <button type="button" className="danger" disabled={busy || !moveTo} onClick={() => void remove()}>{t('Delete playbook')}</button>
        <button type="button" className="ghost" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
      </>}
    >
      <p><strong>{t('Delete {name}?', { name: playbookTitle(id) })}</strong></p>
      {/* Always asked: pending suggestions move too, even when it has no accepted rules. */}
      <div className="field">
        <label htmlFor="pb-move">{t('Move its rules and suggestions to')}</label>
        <Select id="pb-move" value={moveTo} onChange={setMoveTo} options={others.map((p) => [p.id, playbookTitle(p.id)] as const)} />
      </div>
      <p>{t('Its file is kept beside the others, renamed, in case you wrote notes in it.')}</p>
    </ConfirmBox>
  );
}
