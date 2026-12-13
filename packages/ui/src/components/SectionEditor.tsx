import { useLayoutEffect, useRef, useState, type TextareaHTMLAttributes } from 'react';
import { api } from '../api';
import { t } from '../i18n';
import type { DomainId, Rule, RuleType } from '../types';
import { ScopePicker } from './ScopePicker';
import { Icon } from './ui';

/** A text box as tall as its text (up to a limit, then it scrolls), so a long rule is never cut off. */
function GrowingTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 320)}px`;
  }, [props.value]);
  return <textarea ref={ref} rows={1} {...props} />;
}

/** One row while editing: a rule's text and where it applies. `id` stays here, never on screen. */
interface Row {
  key: number;
  id?: string;
  text: string;
  scope: string;
  paths?: string[];
}

/**
 * Edits one section of a playbook (all its red lines, rules, procedures or setups) as rows: text and scope each,
 * added, removed or (procedures) reordered. Saved as data (PUT …/sections/:type), so the file's notes, its other
 * sections and each kept rule's history are looked after by the service, not by what the user types.
 */
export function SectionEditor({ domain, type, name, rules, onSaved, onCancel }: {
  domain: DomainId;
  type: RuleType;
  name: string;
  rules: Rule[];
  onSaved: () => Promise<unknown>;
  onCancel: () => void;
}) {
  const next = useRef(0);
  const blank = (): Row => ({ key: next.current++, text: '', scope: 'global' });
  const [rows, setRows] = useState<Row[]>(() => (rules.length ? rules.map((r) => ({ key: next.current++, id: r.id, text: r.text, scope: r.scope, ...(r.paths ? { paths: r.paths } : {}) })) : [blank()]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const steps = type === 'procedure';
  /** Focus, once the rows have re-rendered (`pick` gets the list): run from a layout effect, not the next frame. */
  const pending = useRef<((list: HTMLOListElement) => HTMLElement | null | undefined) | null>(null);
  const focusLater = (pick: (list: HTMLOListElement) => HTMLElement | null | undefined) => {
    pending.current = pick;
  };
  useLayoutEffect(() => {
    const pick = pending.current;
    pending.current = null;
    if (pick && listRef.current) pick(listRef.current)?.focus();
  }, [rows]);

  const set = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  // The removed row's button goes with it: focus moves to the row now in its place (or the one before, or Add), not
  // to the top of the page.
  const remove = (i: number) => {
    setRows((rs) => rs.filter((_, j) => j !== i));
    focusLater((list) => {
      const boxes = list.querySelectorAll<HTMLTextAreaElement>('textarea');
      return boxes[Math.min(i, boxes.length - 1)] ?? addRef.current;
    });
  };
  // A step moved to the top or bottom disables the arrow just pressed, which drops focus: the other arrow takes it.
  const move = (i: number, by: -1 | 1) => {
    setRows((rs) => {
      const out = [...rs];
      [out[i], out[i + by]] = [out[i + by], out[i]];
      return out;
    });
    focusLater((list) => {
      const arrows = list.children[i + by]?.querySelectorAll<HTMLButtonElement>('.section-move');
      const pressed = arrows?.[by < 0 ? 0 : 1];
      return pressed?.disabled ? arrows?.[by < 0 ? 1 : 0] : pressed;
    });
  };
  const add = () => {
    setRows((rs) => [...rs, blank()]);
    focusLater((list) => list.querySelector<HTMLTextAreaElement>('li:last-child textarea'));
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put(`/api/playbooks/${domain}/sections/${type}`, { rules: rows.filter((r) => r.text.trim()).map(({ id, text, scope, paths }) => ({ id, text, scope, ...(paths?.length ? { paths } : {}) })) });
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="section-edit" role="group" aria-label={t('Editing {section}', { section: name })} onKeyDown={(e) => {
      // A scope panel handles its own Escape and ⌘↵ (it is portaled, but its key events still reach here).
      if (e.defaultPrevented || busy) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void save();
      } else if (e.key === 'Escape') onCancel();
    }}>
      <p className={`rule-group tag tag-${type}`}>{name}</p>
      <ol className="section-rows" ref={listRef}>
        {rows.map((r, i) => (
          <li key={r.key} className="section-row">
            {steps ? <span className="section-step" aria-hidden="true">{i + 1}.</span> : null}
            <div className="section-row-main">
              <GrowingTextarea
                aria-label={steps ? t('Step {n}', { n: i + 1 }) : t('Rule {n}', { n: i + 1 })}
                value={r.text}
                placeholder={steps ? t('What to do in this step') : t('Write the rule')}
                autoFocus={i === 0 && !rules.length}
                onChange={(e) => set(r.key, { text: e.target.value })}
              />
              <div className="section-row-tools">
                <ScopePicker scope={r.scope} paths={r.paths} domain={domain} disabled={busy} onChange={(scope, paths) => set(r.key, { scope, ...(paths !== undefined ? { paths: paths ?? undefined } : {}) })} />
                {steps ? <>
                  <button type="button" className="quiet sm section-move" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={t('Move step {n} up', { n: i + 1 })}>↑</button>
                  <button type="button" className="quiet sm section-move" disabled={busy || i === rows.length - 1} onClick={() => move(i, 1)} aria-label={t('Move step {n} down', { n: i + 1 })}>↓</button>
                </> : null}
                <button type="button" className="quiet sm push" disabled={busy} onClick={() => remove(i)} aria-label={steps ? t('Remove step {n}', { n: i + 1 }) : t('Remove rule {n}', { n: i + 1 })}>{t('Remove')}</button>
              </div>
            </div>
          </li>
        ))}
      </ol>
      <button ref={addRef} type="button" className="ghost sm section-add-row" disabled={busy} onClick={add}><Icon name="plus" size={12} />{steps ? t('Add a step') : t('Add a rule')}</button>
      <div className="actions">
        <button disabled={busy} onClick={() => void save()}>{busy ? t('Saving…') : t('Save')}</button>
        <button className="ghost" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
    </div>
  );
}
