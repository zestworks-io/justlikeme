import { createPortal } from 'react-dom';
import { Component, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { t } from '../i18n';
import { ticks } from '../rich';
import type { RunProblem } from '../types';

/** 16px line icons, drawn on a 16 grid with a 1.5 stroke so they sit on the text baseline. */
const PATHS: Record<string, ReactNode> = {
  inbox: <><path d="M2 9.5 3.8 3.6A1 1 0 0 1 4.8 3h6.4a1 1 0 0 1 1 .6L14 9.5V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V9.5Z" /><path d="M2 9.5h3.2l.8 1.5h4l.8-1.5H14" /></>,
  book: <><path d="M3 3.5A1.5 1.5 0 0 1 4.5 2H13v10H4.5A1.5 1.5 0 0 0 3 13.5v-10Z" /><path d="M3 13.5A1.5 1.5 0 0 0 4.5 15H13v-3" /><path d="M6 5.5h4" /></>,
  pulse: <><path d="M1.5 8h3l1.5-4 3 8 1.5-4h4" /></>,
  layers: <><path d="m8 2 6 3-6 3-6-3 6-3Z" /><path d="m2 8 6 3 6-3M2 11l6 3 6-3" /></>,
  terminal: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="m5 6.5 2 1.75L5 10M8.5 10h2.5" /></>,
  // A cog: the 24-grid outline (Lucide "settings", ISC) drawn at 16 with the same 1.5 stroke.
  gear: (
    <g transform="scale(0.6667)" strokeWidth="2.25">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </g>
  ),
  close: <><path d="m4 4 8 8M12 4l-8 8" /></>,
  spark: <><path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l1.8 1.8M10.2 10.2 12 12M4 12l1.8-1.8M10.2 5.8 12 4" /></>,
  check: <><path d="m3 8.5 3.2 3L13 4.5" /></>,
  quote: <><path d="M3 7.5h3v3.5H3V7.5Zm0 0C3 5.5 4 4.3 5.8 4M9.5 7.5h3v3.5h-3V7.5Zm0 0c0-2 1-3.2 2.8-3.5" /></>,
  chevron: <><path d="m4 6 4 4 4-4" /></>,
  keyboard: <><rect x="1.5" y="4" width="13" height="8" rx="1.5" /><path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6" /></>,
  plus: <><path d="M8 3v10M3 8h10" /></>,
  search: <><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></>,
  pencil: <><path d="M10.5 2.5 13.5 5.5 5.5 13.5H2.5V10.5Z" /><path d="M9 4l3 3" /></>,
  clock: <><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></>,
  send: <><path d="M14 2 7 9" /><path d="M14 2 9.5 14 7 9 2 6.5 14 2Z" /></>,
  import: <><path d="M8 2v7.5M5 6.5l3 3 3-3" /><path d="M2.5 10.5V13a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5v-2.5" /></>,
  export: <><path d="M8 9.5V2M5 5l3-3 3 3" /><path d="M2.5 10.5V13a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5v-2.5" /></>,
  undo: <><path d="M5.5 4 2.5 7l3 3" /><path d="M2.5 7h7a3.5 3.5 0 0 1 0 7H7" /></>,
};

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

/** The mark: an opening quote in highlighter yellow — rules come from your own words. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1" y="1" width="22" height="22" rx="6.5" fill="#18191c" stroke="#ffffff1f" />
      {[0, 6.4].map((dx) => (
        <g key={dx} transform={`translate(${dx} 0)`}>
          <circle cx="8.7" cy="13.6" r="2.5" fill="#ffd84a" />
          <path d="M6.3 13.8c-.1-3.2 1.2-5.4 3.9-6.6" stroke="#ffd84a" strokeWidth="2" fill="none" strokeLinecap="round" />
        </g>
      ))}
    </svg>
  );
}

/**
 * Shown while the app connects to its service (and while a page's code loads). It matches the desktop app's native
 * starting page (apps/desktop main.rs STARTING_HTML), so the handover from one to the other does not flash.
 */
export function Splash({ status = t('Starting…') }: { status?: string }) {
  return (
    <main className="splash" aria-busy="true">
      <div className="splash-inner">
        <span className="splash-logo"><Logo size={72} /></span>
        <div className="splash-name">JustLikeMe</div>
        <p className="splash-tag">{t('Your agents, working just like you.')}</p>
        <div className="splash-bar" aria-hidden="true" />
        <p className="splash-status" role="status">{status}</p>
      </div>
    </main>
  );
}

/** Four-step meter for confidence; the number stays next to it for screen readers and precision. */
export function Meter({ value }: { value: number }) {
  const on = Math.max(1, Math.round(value * 4));
  return (
    <span className="meter" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => <i key={i} className={i < on ? 'on' : ''} />)}
    </span>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub ? <p className="sub">{sub}</p> : null}
      </div>
      {children ? <div className="actions">{children}</div> : null}
    </header>
  );
}

/** Placeholder rows while a list loads; screen readers hear `label`. */
export function Skeleton({ rows = 3, label = t('Loading…') }: { rows?: number; label?: string }) {
  return (
    <div className="skeleton" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row" aria-hidden="true">
          <i style={{ width: `${[62, 48, 70, 55][i % 4]}%` }} />
          <i className="short" />
        </div>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** An error shown in place, under the control that caused it. */
export function InlineError({ children }: { children: ReactNode }) {
  return <p className="error" role="alert">{children}</p>;
}

/** A page, or a part of one, that could not be loaded: what was said, and Try again. */
export function LoadError({ onRetry, children }: { onRetry: () => unknown; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return (
    <p className="callout red" role="alert">
      <span>{children}</span>
      <button type="button" className="ghost sm" disabled={busy} onClick={() => (setBusy(true), void Promise.resolve(onRetry()).finally(() => setBusy(false)))}>{t('Try again')}</button>
    </p>
  );
}

/** Why a run or a model call failed: what to do about it first, then what was said, quieter. */
export function ProblemText({ problem, error, mark = (s) => s }: { problem?: RunProblem; error: string; mark?: (text: string) => ReactNode }) {
  const said = mark(problem?.message ?? error);
  return problem?.next ? <>{mark(t(problem.next))} <span className="muted">{said}</span></> : <>{said}</>;
}

/** In place of the whole app: it could not start, or broke. */
export function StartError({ message, action, onAction }: { message: string; action: string; onAction: () => unknown }) {
  const [busy, setBusy] = useState(false);
  return (
    <main className="onboarding">
      <div className="wordmark brand"><Logo /> JustLikeMe</div>
      <p className="callout red" role="alert"><span>{ticks(message)}</span></p>
      <button type="button" disabled={busy} onClick={() => (setBusy(true), void Promise.resolve(onAction()).finally(() => setBusy(false)))}>{action}</button>
    </main>
  );
}

/**
 * Keeps one page's failure to that page: it says so and offers a reload, and the sidebar still works. `whole`: around the
 * app itself. React unmounts everything above an error nothing catches, which leaves an empty window.
 */
export class ErrorBoundary extends Component<{ whole?: boolean; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const reload = () => window.location.reload();
    if (this.props.whole) return <StartError message={t('JustLikeMe could not show this: {error}', { error: error.message })} action={t('Reload')} onAction={reload} />;
    return (
      <main className="page wide">
        <PageHead title={t('This page could not be shown')} sub={error.message}>
          <button type="button" onClick={reload}>{t('Reload')}</button>
        </PageHead>
      </main>
    );
  }
}

/** An inline confirmation step: what will happen, then the buttons, then any error from confirming. */
export function ConfirmBox({ label, danger, actions, error, children }: {
  label: string;
  /** Red, for actions that leave this computer or cannot be undone. */
  danger?: boolean;
  actions: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className={danger ? 'confirm red' : 'confirm'} role="dialog" aria-label={label}>
      {children}
      <div className="actions">{actions}</div>
      {error ? <InlineError>{error}</InlineError> : null}
    </div>
  );
}

/** What Tab can land on inside a drawer. */
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';

/**
 * A panel over the right side of the page: a scrim behind it, Esc or the scrim closes it, focus moves to its close
 * button and back to what opened it. The page behind stays put while it is open (see .scrim in styles.css).
 * Portaled to <body>: opened from a sticky, scrolling pane (the Inbox's detail), WebKit (the desktop app) would place
 * and clip a fixed drawer inside that pane.
 */
export function Drawer({ label, head, className = '', closeLabel, onClose, children }: { label: string; head: ReactNode; className?: string; closeLabel?: string; onClose: () => void; children: ReactNode }) {
  const closeBtn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    // Back to what opened it, if that is still on the page (a row decided meanwhile is gone).
    return () => {
      if (opener?.isConnected) opener.focus?.();
    };
  }, []);
  /** Tab and Shift+Tab stay inside the drawer (it is modal): past the last control comes the first, and back. */
  const trap = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Tab' || !panel.current) return;
    const all = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hasAttribute('disabled') && el.tabIndex >= 0);
    if (!all.length) return;
    const first = all[0];
    const last = all[all.length - 1];
    const at = document.activeElement;
    if (e.shiftKey && (at === first || !panel.current.contains(at))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (at === last || !panel.current.contains(at))) {
      e.preventDefault();
      first.focus();
    }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <>
      <div className="scrim" onClick={onClose} />
      <aside ref={panel} className={`drawer ${className}`} role="dialog" aria-modal="true" aria-label={label} onKeyDown={trap}>
        <header className="drawer-head">
          <div className="drawer-title">{head}</div>
          <button ref={closeBtn} type="button" className="quiet" onClick={onClose} aria-label={closeLabel ?? t('Close')}><Icon name="close" /></button>
        </header>
        {children}
      </aside>
    </>,
    document.body,
  );
}

/** A small set of choices shown side by side, one picked (a radio group). */
export function Segmented<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: readonly (readonly [T, ReactNode])[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={name}>
      {options.map(([v, label]) => (
        <label key={v} className={value === v ? 'on' : ''}>
          <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />
          {label}
        </label>
      ))}
    </div>
  );
}

/**
 * The keys of every box where a text is edited: ⌘↵ (Ctrl+Enter) saves when `ready`, Escape cancels. Not while an answer
 * is awaited, nor when an open panel took the key, nor while an input method (Japanese, Chinese) uses it on a word.
 */
export const editKeys = ({ busy, ready = true, save, cancel }: { busy: boolean; ready?: boolean; save: () => unknown; cancel: () => void }) => (e: ReactKeyboardEvent) => {
  if (e.defaultPrevented || busy || e.nativeEvent.isComposing) return;
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready) {
    e.preventDefault();
    void save();
  } else if (e.key === 'Escape') cancel();
};

/** A text box as tall as its text, at any width; past `max` pixels it scrolls. */
export function GrowingText({ max = Infinity, ...props }: { max?: number } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [props.value, max]);
  return <textarea ref={ref} className="growing" rows={1} {...props} />;
}
