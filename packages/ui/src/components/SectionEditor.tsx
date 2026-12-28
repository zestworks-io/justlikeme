import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api';
import { useAction } from '../hooks/useAction';
import { t } from '../i18n';
import type { DomainId, Rule, RuleType } from '../types';
import { ScopePicker } from './ScopePicker';
import { editKeys, GrowingText, Icon } from './ui';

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
 * sections and each kept rule's history are looked after by the service, not by what the user types. It is told which
 * rules were on screen and how they read, so one added or changed elsewhere meanwhile is never lost.
 */
export function SectionEditor({ domain, type, name, rules, onSaved, onStale, onCancel }: {
  domain: DomainId;
  type: RuleType;
  name: string;
  rules: Rule[];
  onSaved: () => Promise<unknown>;
  /** Rules here changed elsewhere since the editor opened: loads the playbook's rules again. */
  onStale: () => Promise<Rule[] | undefined>;
  onCancel: () => void;
}) {
  const next = useRef(0);
  const blank = (): Row => ({ key: next.current++, text: '', scope: 'global' });
  const [rows, setRows] = useState<Row[]>(() => (rules.length ? rules.map((r) => ({ key: next.current++, id: r.id, text: r.text, scope: r.scope, ...(r.paths ? { paths: r.paths } : {}) })) : [blank()]));
  /** The rules the editor opened with, by id: their wording then. */
  const was = useRef(Object.fromEntries(rules.map((r) => [r.id, r.text])));
  const { busy, error, run } = useAction();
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
  /** A rule was reworded elsewhere: rows not touched here take the new wording, the rest keep what was typed. */
  const rebase = (now: Rule[]) => {
    const old = was.current;
    const text = new Map(now.map((r) => [r.id, r.text]));
    was.current = Object.fromEntries(Object.keys(old).map((id) => [id, text.get(id) ?? old[id]]));
    setRows((rs) => rs.map((r) => (r.id && r.text === old[r.id] ? { ...r, text: was.current[r.id] } : r)));
  };
  const save = () => run(async () => {
    try {
      await api.put(`/api/playbooks/${domain}/sections/${type}`, {
        rules: rows.filter((r) => r.text.trim()).map(({ id, text, scope, paths }) => ({ id, text, scope, ...(paths?.length ? { paths } : {}) })),
        seen: Object.keys(was.current),
        was: was.current,
      });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      const now = await onStale();
      if (now) rebase(now);
      throw new Error(t('Not saved: a rule here changed since you opened this. What you typed is kept. Look it over, then save again.'));
    }
    await onSaved();
  });

  return (
    <div className="section-edit" role="group" aria-label={t('Editing {section}', { section: name })} onKeyDown={editKeys({ busy, save, cancel: onCancel })}>
      <p className={`rule-group tag tag-${type}`}>{name}</p>
      <ol className="section-rows" ref={listRef}>
        {rows.map((r, i) => (
          <li key={r.key} className="section-row">
            {steps ? <span className="section-step" aria-hidden="true">{i + 1}.</span> : null}
            <div className="section-row-main">
              <GrowingText max={320}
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
