import { useEffect, useRef, useState } from 'react';
import { Icon } from './ui';

/**
 * The search field of Activity and Sessions: searches as you type (once typing pauses), Enter searches at once, Esc
 * clears, and "/" jumps here from anywhere on the page (not while `paused`, e.g. with a drawer open). `q` is the
 * search in effect; clearing it from outside (Clear filters) empties the field too.
 */
export function SearchBox({ q, onSearch, placeholder, label, className = '', paused = false }: {
  q: string;
  onSearch: (q: string) => void;
  placeholder: string;
  label: string;
  className?: string;
  paused?: boolean;
}) {
  const [typed, setTyped] = useState(q);
  const input = useRef<HTMLInputElement>(null);
  const search = useRef(onSearch);
  search.current = onSearch;

  // A search changed from outside (cleared) shows in the field. Only on a change: run on mount it could land after
  // the first keystroke and wipe it.
  const outside = useRef(q);
  useEffect(() => {
    if (q === outside.current) return;
    outside.current = q;
    setTyped(q);
  }, [q]);

  useEffect(() => {
    if (typed === q) return;
    const h = setTimeout(() => search.current(typed), 250);
    return () => clearTimeout(h);
  }, [typed, q]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || el?.closest('input, textarea, select, [contenteditable="true"]') || paused) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [paused]);

  return (
    <label className={`sessions-search ${className}`}>
      <Icon name="search" />
      <input
        ref={input}
        type="search"
        value={typed}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') search.current(typed);
          if (e.key === 'Escape' && typed) {
            e.stopPropagation();
            setTyped('');
            search.current('');
          }
        }}
      />
      {!typed ? <kbd aria-hidden="true">/</kbd> : null}
    </label>
  );
}
