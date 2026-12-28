import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { list, t } from '../i18n';

/**
 * A dropdown of checkboxes: "All" (nothing picked) first, then each option. The button says what is picked; Escape or
 * a click outside closes it, and so does tabbing out of it. Picking every option is the same as All.
 */
export function MultiSelect({ label, allLabel, options, value, onChange }: {
  /** What it picks ("Agents"): the button's name and the menu's. */
  label: string;
  allLabel: string;
  options: [string, string][];
  /** The picked option values; empty means all. */
  value: readonly string[];
  onChange: (value: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => box.current?.contains(e.target as Node) || setOpen(false);
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  const picked = options.filter(([v]) => value.includes(v));
  const summary = !picked.length ? allLabel : picked.length <= 2 ? list(picked.map(([, l]) => l)) : t('{n} chosen', { n: picked.length });
  const toggle = (v: string) => {
    const next = value.includes(v) ? value.filter((x) => x !== v) : [...value, v];
    onChange(next.length === options.length ? [] : options.map(([o]) => o).filter((o) => next.includes(o)));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    setOpen(false);
    button.current?.focus();
  };
  return (
    <span className="multi" ref={box} onBlur={(e) => e.relatedTarget && !box.current?.contains(e.relatedTarget) && setOpen(false)}>
      <button ref={button} type="button" className={`multi-button ${picked.length ? 'on' : ''}`} aria-haspopup="true" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${label}: ${summary}`} onClick={() => setOpen(!open)}>
        {summary}
        <span className="chip-caret" aria-hidden="true" />
      </button>
      {open ? (
        <div id={id} className="multi-menu" role="group" aria-label={label} onKeyDown={onKey}>
          <label className="multi-all">
            <input type="checkbox" checked={!picked.length} onChange={() => onChange([])} autoFocus />
            <span>{allLabel}</span>
          </label>
          {options.map(([v, l]) => (
            <label key={v}>
              <input type="checkbox" checked={value.includes(v)} onChange={() => toggle(v)} />
              <span>{l}</span>
            </label>
          ))}
        </div>
      ) : null}
    </span>
  );
}
