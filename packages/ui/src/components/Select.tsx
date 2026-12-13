import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

/**
 * The app's dropdown for one choice (MultiSelect is the one for several): a field that opens a menu styled like the
 * rest of the app in both themes, instead of the system's. It is a select-only combobox (WAI-ARIA): focus stays on the
 * field and the arrows move through the options; Enter or Space picks, Escape closes, a letter jumps to the next
 * option starting with it, and Tab leaves as a native select does. Named by a `<label htmlFor={id}>`, `labelledBy`
 * or `label`.
 */
export function Select<T extends string>({ id, value, options, onChange, label, labelledBy, disabled, className = '' }: {
  id?: string;
  value: T;
  /** [value, what it says]; a value not among them is shown as it is, so the field never claims a wrong one. */
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  label?: string;
  labelledBy?: string;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLSpanElement>(null);
  const field = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  /** Where the menu goes: over the page, under the field (above it when there is more room there), never clipped by a panel. */
  const [place, setPlace] = useState<CSSProperties>({});
  const list = useId();
  const all: (readonly [T, string])[] = options.some(([v]) => v === value) ? [...options] : [[value, value], ...options];
  const at = Math.max(0, all.findIndex(([v]) => v === value));

  useEffect(() => {
    if (!open) return;
    // A click on the field's own label is the field's click (it toggles the menu): not a click away, or it would reopen.
    const own = (n: Node) => box.current?.contains(n) || menu.current?.contains(n) || (!!id && (n as Element).closest?.(`label[for="${CSS.escape(id)}"]`));
    const away = (e: MouseEvent) => own(e.target as Node) || setOpen(false);
    // The page moving under it would leave the menu behind: it closes, as the system's does.
    const moved = (e: Event) => menu.current?.contains(e.target as Node) || setOpen(false);
    document.addEventListener('mousedown', away);
    window.addEventListener('scroll', moved, true);
    window.addEventListener('resize', moved);
    return () => {
      document.removeEventListener('mousedown', away);
      window.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', moved);
    };
  }, [open, id]);
  useLayoutEffect(() => {
    if (!open || !field.current) return;
    const r = field.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 180 && above > below;
    // Kept on screen sideways too: as wide as it needs up to the window, moved left when it would run off the right.
    const maxWidth = window.innerWidth - 16;
    const width = Math.min(maxWidth, Math.max(r.width, menu.current?.scrollWidth ?? r.width));
    setPlace({
      position: 'fixed', left: Math.max(8, Math.min(r.left, window.innerWidth - 8 - width)), minWidth: Math.min(r.width, maxWidth), maxWidth,
      maxHeight: Math.max(120, Math.min(288, up ? above : below)),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
    });
  }, [open]);
  // The active option stays in view in a long menu.
  useEffect(() => {
    if (open) document.getElementById(`${list}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, list]);

  const show = () => (setActive(at), setOpen(true));
  const pick = (i: number) => {
    setOpen(false);
    const v = all[i]?.[0];
    if (v !== undefined && v !== value) onChange(v);
    field.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const k = e.key;
    if (!open) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') {
        e.preventDefault();
        show();
      }
      return;
    }
    if (k === 'ArrowDown') setActive((i) => Math.min(all.length - 1, i + 1));
    else if (k === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
    else if (k === 'Home') setActive(0);
    else if (k === 'End') setActive(all.length - 1);
    else if (k === 'Enter' || k === ' ') pick(active);
    else if (k === 'Escape') {
      // Only the menu closes, not a drawer or dialog the field is in.
      e.stopPropagation();
      setOpen(false);
    }
    else if (k === 'Tab') {
      setOpen(false);
      return; // focus moves on, as from a native select
    } else if (k.length === 1 && /\S/.test(k)) {
      // Type to jump: the next option after the active one starting with the letter.
      const n = all.length;
      for (let s = 1; s <= n; s++) {
        const i = (active + s) % n;
        if (all[i][1].toLowerCase().startsWith(k.toLowerCase())) {
          setActive(i);
          break;
        }
      }
    } else return;
    e.preventDefault();
  };

  return (
    <span className={`select ${className}`} ref={box}>
      <button
        ref={field}
        id={id}
        type="button"
        role="combobox"
        className="select-field"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? list : undefined}
        aria-activedescendant={open ? `${list}-${active}` : undefined}
        aria-label={label}
        aria-labelledby={labelledBy}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
      >
        <span className="select-value">{all[at]?.[1]}</span>
      </button>
      {open ? createPortal(
        <ul ref={menu} id={list} className="select-menu" style={place} role="listbox" aria-label={label} aria-labelledby={label ? undefined : labelledBy ?? id}>
          {all.map(([v, l], i) => (
            <li
              key={v}
              id={`${list}-${i}`}
              role="option"
              aria-selected={v === value}
              className={i === active ? 'active' : undefined}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(i)}
            >
              {l}
            </li>
          ))}
        </ul>,
        document.body,
      ) : null}
    </span>
  );
}
