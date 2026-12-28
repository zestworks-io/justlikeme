import { useState } from 'react';
import { api } from '../api';
import { useAction } from '../hooks/useAction';
import { ScopePicker } from './ScopePicker';
import { PlaybookPicker } from './PlaybookPicker';
import { editKeys, GrowingText } from './ui';
import { t } from '../i18n';
import type { Rule } from '../types';

/** What a rule edit saves (PUT /api/rules/:id): only what changed; `paths` null clears them. */
export type RulePatch = { text?: string; scope?: string; domain?: string; paths?: string[] | null };

/** What a rule's row does in place (Playbooks, the Apply page): edit it, hold it back or send it again, delete it (asked first). */
export function useRuleActions(r: Rule, onChanged: () => unknown) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAction();
  const url = `/api/rules/${encodeURIComponent(r.id)}`;
  const save = (patch: RulePatch | { held: boolean }) => run(async () => {
    await api.put(url, patch);
    setEditing(false);
    await onChanged();
  });
  const remove = () => run(async () => {
    await api.post(`${url}/delete`);
    await onChanged();
  });
  return { editing, setEditing, asking, setAsking, busy, error, save, remove };
}

/** Asked before a rule is deleted, under it. Focus goes to Delete, as the button that asked is gone. */
export function DeleteRuleConfirm({ busy, onDelete, onCancel }: { busy: boolean; onDelete: () => unknown; onCancel: () => void }) {
  return (
    <div className="ask" role="group" aria-label={t('Delete this rule?')}>
      <span><strong>{t('Delete this rule?')}</strong> <span className="muted">{t("Your agents stop getting it the next time you apply, and it won't be suggested again.")}</span></span>
      <button className="danger sm" autoFocus disabled={busy} onClick={() => void onDelete()}>{t('Delete')}</button>
      <button className="ghost sm" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
    </div>
  );
}

/**
 * A rule's wording, where it applies and its playbook, edited in place and saved together (Playbooks and the Apply
 * panel). ⌘↵ saves and Escape cancels, as in the section editor; an open scope panel handles its own keys first.
 */
export function RuleEditor({ r, busy, onSave, onCancel }: { r: Rule; busy: boolean; onSave: (patch: RulePatch) => unknown; onCancel: () => void }) {
  const [text, setText] = useState(r.text);
  const [scope, setScope] = useState(r.scope);
  /** undefined: unchanged; null: cleared. */
  const [paths, setPaths] = useState<string[] | null | undefined>(undefined);
  const [domain, setDomain] = useState(r.domain);
  const changes: RulePatch = {
    ...(text.trim() !== r.text ? { text: text.trim() } : {}),
    ...(scope !== r.scope ? { scope } : {}),
    ...(paths !== undefined ? { paths } : {}),
    ...(domain !== r.domain ? { domain } : {}),
  };
  const ready = !busy && !!text.trim() && Object.keys(changes).length > 0;
  return (
    <div className="edit" onKeyDown={editKeys({ busy, ready, save: () => onSave(changes), cancel: onCancel })}>
      <GrowingText aria-label={t('Rule text')} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      <div className="edit-fields">
        <ScopePicker scope={scope} paths={paths === undefined ? r.paths : paths ?? undefined} evidenceIds={r.evidenceIds} domain={domain} disabled={busy} onChange={(s, p) => (setScope(s), p !== undefined && setPaths(p))} />
        <PlaybookPicker value={domain} disabled={busy} onChange={setDomain} />
      </div>
      <div className="actions">
        <button className="sm" disabled={!ready} onClick={() => void onSave(changes)}>{t('Save')}</button>
        <button className="ghost sm" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
      </div>
    </div>
  );
}

/** What Hold back does, for its tooltip. */
export const holdWhy = () => t('Keeps it in its playbook; your agents stop getting it from the next apply.');

/** On a held rule's row: kept, not sent. */
export function HeldPill() {
  const why = t("Your agents don't get this rule. Send it again to put it back on the next apply.");
  return <span className="pill" title={why}>{t('Held back')}<span className="sr-only">: {why}</span></span>;
}
