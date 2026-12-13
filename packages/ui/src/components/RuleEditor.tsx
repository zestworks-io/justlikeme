import { useState } from 'react';
import { ScopePicker } from './ScopePicker';
import { PlaybookPicker } from './PlaybookPicker';
import { t } from '../i18n';
import type { Rule } from '../types';

/** What a rule edit saves (PUT /api/rules/:id): only what changed; `paths` null clears them. */
export type RulePatch = { text?: string; scope?: string; domain?: string; paths?: string[] | null };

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
    <div className="edit" onKeyDown={(e) => {
      if (e.defaultPrevented || busy) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready) {
        e.preventDefault();
        void onSave(changes);
      } else if (e.key === 'Escape') onCancel();
    }}>
      <textarea aria-label={t('Rule text')} autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(8, text.split('\n').length + 1)} />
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
