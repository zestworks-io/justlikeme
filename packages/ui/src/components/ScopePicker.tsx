import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import { plural } from '../format';
import { t, list as listOf } from '../i18n';
import {
  TRAITS, TRAIT_GROUP_LABEL, formatScope, parseScope, projectName, repoMatches, scopeDetail, scopeLabel, traitLabel,
  type DomainId, type ParsedScope, type Repo, type TraitGroup,
} from '../types';

/** The repo list, shared by every picker on the page and refreshed at most once a minute. */
let reposCache: { at: number; load: Promise<Repo[]> } | null = null;
export function loadRepos(): Promise<Repo[]> {
  if (!reposCache || Date.now() - reposCache.at > 60_000) {
    const load = api.get<{ repos: Repo[] }>('/api/repos').then((r) => r.repos ?? [], () => []);
    reposCache = { at: Date.now(), load };
  }
  return reposCache.load;
}
/** Tests. */
export function resetRepos(): void {
  reposCache = null;
}

type Mode = ParsedScope['kind'];
const GROUPS: TraitGroup[] = ['platform', 'stack', 'service', 'ai'];

/** The names of the repos a draft scope reaches. */
function reached(p: ParsedScope, repos: Repo[]): Repo[] {
  if (p.kind === 'has') return repos.filter((r) => repoMatches(r.traits, p.traits));
  if (p.kind === 'project') return repos.filter((r) => p.refs.includes(r.root));
  return repos;
}

function listNames(rs: Repo[], max = 3): string {
  const names = listOf(rs.slice(0, max).map((r) => r.name));
  return rs.length > max ? t('{names} and {n} more', { names, n: rs.length - max }) : names;
}

/** What choosing this scope does, in one or two sentences. */
function effect(p: ParsedScope, repos: Repo[]): string {
  if (p.kind === 'global') return t('Written to your global CLAUDE.md and AGENTS.md, so every session in every project follows it.');
  const hit = reached(p, repos);
  if (p.kind === 'has') {
    if (!p.traits.length) return t('Pick at least one.');
    if (!hit.length) return t('No project matches yet. The rule is kept and reaches a project once one matches.');
    return t('Matches {n}: {names}. Written into each one’s CLAUDE.local.md (never committed). Projects that match later get it on the next apply.', { n: hit.length, names: listNames(hit) });
  }
  if (!p.refs.length) return t('Pick at least one.');
  return t('Written into {names}’s CLAUDE.local.md (never committed). Other projects never see it.', { names: listNames(hit.length ? hit : p.refs.map((r) => ({ name: projectName(r) ?? r }) as Repo)) });
}

/** Most patterns a rule may carry (core playbooks/scope.ts MAX_PATHS). */
const MAX_PATHS = 5;
/** A pattern core accepts (validPaths): project-relative, no spaces, commas, backslashes or `..`. */
const validPattern = (p: string) => p.length > 0 && p.length <= 200 && !/[\s,\\]/.test(p) && !p.startsWith('/') && !p.split('/').includes('..');
const sorted = (xs: string[]) => [...new Set(xs)].sort();
type PathInfo = { files: number; projects: { root: string; name: string; files: number }[]; suggestions: string[] };

/** The chip: where it applies, and its first path pattern (+ how many more). */
export function scopeChipLabel(scope: string, paths?: readonly string[]): string {
  if (!paths?.length) return scopeLabel(scope);
  return `${scopeLabel(scope)} · ${paths[0]}${paths.length > 1 ? ` +${paths.length - 1}` : ''}`;
}

/**
 * "Applies to" for one rule: a chip that opens a panel with the three kinds of scope (all projects, projects with
 * a trait, specific projects), shows which repos the choice reaches, and saves on Done.
 */
export function ScopePicker({ scope, paths, evidenceIds, domain, disabled, onChange }: {
  scope: string;
  /** Its path limits (Rule.paths); absent: every file. */
  paths?: string[];
  /** Its quotes: the files the agent edited near them become suggested patterns. */
  evidenceIds?: string[];
  domain: DomainId;
  disabled?: boolean;
  /** `paths` is undefined when unchanged, null when cleared. */
  onChange: (scope: string, paths?: string[] | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** Where the panel sits: under the chip (`top`), or above it with its bottom edge on the chip (`bottom`). */
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxH: number } | null>(null);
  const id = useId();

  const start = parseScope(scope);
  const [mode, setMode] = useState<Mode>(start.kind);
  const [traits, setTraits] = useState<string[]>(start.kind === 'has' ? start.traits : []);
  const [refs, setRefs] = useState<string[]>(start.kind === 'project' ? start.refs : []);
  const [query, setQuery] = useState('');
  const [pathList, setPathList] = useState<string[]>(paths ?? []);
  const [pathText, setPathText] = useState('');
  const [info, setInfo] = useState<PathInfo | null>(null);

  function openPanel() {
    const p = parseScope(scope);
    setMode(p.kind);
    setTraits(p.kind === 'has' ? p.traits : []);
    setRefs(p.kind === 'project' ? p.refs : []);
    setQuery('');
    setPathList(paths ?? []);
    setPathText('');
    setInfo(null);
    setOpen(true);
    void loadRepos().then(setRepos);
  }
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) chip.current?.focus();
  };

  // The list it sits in clips overflow, so the panel is fixed to the viewport, under the chip (above when there is
  // more room there). It is portaled to <body> too: inside the Inbox's sticky, scrolling detail pane WebKit (the
  // desktop app) positions and clips a fixed element against that pane, not the window.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = chip.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(440, window.innerWidth - 32);
      const left = Math.max(16, Math.min(r.left, window.innerWidth - width - 16));
      const below = window.innerHeight - r.bottom - 16;
      const above = r.top - 16;
      if (below >= 360 || below >= above) setPos({ top: r.bottom + 6, left, maxH: below - 6 });
      // Above: anchored by its bottom edge, so it grows up from the chip whatever its height (and stays on it as the
      // options change), instead of a guessed top that leaves a gap.
      else setPos({ bottom: window.innerHeight - r.top + 6, left, maxH: Math.min(above, 560) - 6 });
    };
    place();
    // Scrolling the panel's own project list doesn't move the chip.
    const onScroll = (e: Event) => panel.current?.contains(e.target as Node) || place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // The chosen kind, not the first radio: a selector list matches in document order, so it is asked separately.
    (panel.current?.querySelector<HTMLElement>('input:checked') ?? panel.current?.querySelector<HTMLElement>('input'))?.focus();
    const away = (e: MouseEvent) => {
      if (!panel.current?.contains(e.target as Node) && !chip.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const draft: ParsedScope = mode === 'has' ? { kind: 'has', traits } : mode === 'project' ? { kind: 'project', refs } : { kind: 'global' };
  const typed = pathText.trim();
  const badPattern = !!typed && !validPattern(typed);
  const full = pathList.length >= MAX_PATHS && !!typed && !pathList.includes(typed);
  const ready = (mode === 'global' || (mode === 'has' ? traits.length > 0 : refs.length > 0)) && !badPattern && !full;
  const draftScope = formatScope(draft);
  const pathKey = pathList.join(',');
  const evidenceKey = (evidenceIds ?? []).join(',');
  // What the patterns match where the scope reaches, and suggestions from the quotes' edited files: asked only when
  // there is something to ask (patterns chosen, or quotes to suggest from).
  useEffect(() => {
    if (!open || (!pathKey && !evidenceKey)) return;
    let live = true;
    const q = new URLSearchParams({ scope: draftScope, paths: pathKey, evidence: evidenceKey });
    api.get<PathInfo>(`/api/paths?${q}`).then(
      (r) => live && setInfo({ files: Number(r?.files) || 0, projects: Array.isArray(r?.projects) ? r.projects : [], suggestions: Array.isArray(r?.suggestions) ? r.suggestions : [] }),
      () => live && setInfo(null),
    );
    return () => {
      live = false;
    };
    // The scope matters only for what patterns match: without patterns, a scope change asks nothing again.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pathKey ? draftScope : '', pathKey, evidenceKey]);
  const addPath = (p: string) => {
    const x = p.trim();
    if (!validPattern(x) || pathList.includes(x) || pathList.length >= MAX_PATHS) return false;
    setPathList(sorted([...pathList, x]));
    return true;
  };
  const save = () => {
    if (!ready) return;
    const next = formatScope(draft);
    const nextPaths = sorted(typed ? [...pathList, typed] : pathList);
    const pathsChanged = nextPaths.join(',') !== sorted(paths ?? []).join(',');
    close();
    if (pathsChanged) onChange(next, nextPaths.length ? nextPaths : null);
    else if (next !== scope) onChange(next);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      save();
    } else if (e.key === 'Tab') {
      // It sits at the end of <body>, away from the chip: tabbing past either end closes it and goes back to the chip
      // instead of into the browser's toolbar or an unrelated part of the page. (Of the radios only the checked one is
      // in the tab order.)
      const all = [...(panel.current?.querySelectorAll<HTMLElement>("input:not([type='radio']), input:checked, button:not(:disabled)") ?? [])];
      if (document.activeElement === (e.shiftKey ? all[0] : all[all.length - 1])) {
        e.preventDefault();
        close();
      }
    }
  };

  const list = repos ?? [];
  // A testing area already names its platform, so platforms are not offered there; Testing — Mobile offers iOS and
  // Android, to keep a rule to one of them.
  const mobile = domain === 'testing-mobile';
  const groups = GROUPS.filter((g) => !(g === 'platform' && domain.startsWith('testing-') && !mobile));
  // Only traits some repo has (and any already chosen) are offered, each with how many repos have it.
  const count = (tr: string) => list.filter((r) => r.traits.includes(tr)).length;
  const offered = (g: TraitGroup) => TRAITS.filter((x) => x.group === g && (!mobile || g !== 'platform' || x.id === 'ios' || x.id === 'android') && (count(x.id) > 0 || traits.includes(x.id)));
  const q = query.trim().toLowerCase();
  const shown = list.filter((r) => !q || r.name.toLowerCase().includes(q) || r.root.toLowerCase().includes(q) || refs.includes(r.root));
  const toggle = (xs: string[], x: string) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

  return (
    <span className="scope-pick">
      <button
        ref={chip}
        type="button"
        className="chip"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={scopeDetail(scope)}
        onClick={() => (open ? close() : openPanel())}
      >
        <span className="sr-only">{t('Applies to')}: </span>
        {scopeChipLabel(scope, paths)}
        <span className="chip-caret" aria-hidden="true" />
      </button>
      {open ? createPortal(
        <div
          ref={panel}
          id={id}
          className="scope-panel"
          role="dialog"
          aria-label={t('Applies to')}
          style={pos ? { top: pos.top, bottom: pos.bottom, left: pos.left, maxHeight: pos.maxH } : { visibility: 'hidden' }}
          onKeyDown={onKey}
        >
          <p className="scope-title">{t('Applies to')}</p>
          <div className="scope-options" role="radiogroup" aria-label={t('Applies to')}>
            <label className={`scope-option ${mode === 'global' ? 'on' : ''}`}>
              <input type="radio" name={`${id}-mode`} checked={mode === 'global'} onChange={() => setMode('global')} />
              <span>
                <strong>{t('All projects')}</strong>
                <small>{t('Every project, every session.')}</small>
              </span>
            </label>

            <label className={`scope-option ${mode === 'has' ? 'on' : ''}`}>
              <input type="radio" name={`${id}-mode`} checked={mode === 'has'} onChange={() => setMode('has')} />
              <span>
                <strong>{t('Projects that use…')}</strong>
                <small>{t('Follows what each project is built with, including new ones.')}</small>
              </span>
            </label>
            {mode === 'has' ? (
              <div className="scope-sub">
                {repos === null ? <p className="faint">{t('Loading…')}</p> : null}
                {groups.map((g) => {
                  const items = offered(g);
                  if (!items.length) return null;
                  return (
                    <div key={g} className="trait-group">
                      <span className="trait-group-name">{TRAIT_GROUP_LABEL[g]}</span>
                      <div className="trait-list">
                        {items.map((x) => (
                          <button
                            key={x.id}
                            type="button"
                            className={`trait ${traits.includes(x.id) ? 'on' : ''}`}
                            aria-pressed={traits.includes(x.id)}
                            onClick={() => setTraits(toggle(traits, x.id))}
                          >
                            {traitLabel(x.id)} <span className="trait-n">{count(x.id)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
                {repos !== null && groups.every((g) => !offered(g).length) ? <p className="faint">{t('No project traits found yet.')}</p> : null}
              </div>
            ) : null}

            <label className={`scope-option ${mode === 'project' ? 'on' : ''}`}>
              <input type="radio" name={`${id}-mode`} checked={mode === 'project'} onChange={() => setMode('project')} />
              <span>
                <strong>{t('Specific projects')}</strong>
                <small>{t('Only the projects you pick.')}</small>
              </span>
            </label>
            {mode === 'project' ? (
              <div className="scope-sub">
                {list.length > 6 ? (
                  <input type="search" className="repo-search" placeholder={t('Search projects')} aria-label={t('Search projects')} value={query} onChange={(e) => setQuery(e.target.value)} />
                ) : null}
                <ul className="repo-list">
                  {shown.map((r) => (
                    <li key={r.root}>
                      <label title={r.root}>
                        <input type="checkbox" checked={refs.includes(r.root)} onChange={() => setRefs(toggle(refs, r.root))} />
                        <span className="repo-name">{r.name}</span>
                        <span className="repo-traits">{listOf(r.traits.filter((x) => x !== 'mobile').slice(0, 3).map(traitLabel))}</span>
                      </label>
                    </li>
                  ))}
                  {/* A project that is no longer on disk stays listed while chosen, so it can be removed. */}
                  {refs.filter((r) => !list.some((x) => x.root === r)).map((r) => (
                    <li key={r}>
                      <label title={r}>
                        <input type="checkbox" checked onChange={() => setRefs(toggle(refs, r))} />
                        <span className="repo-name">{projectName(r) ?? r}</span>
                        <span className="repo-traits">{t('not found')}</span>
                      </label>
                    </li>
                  ))}
                </ul>
                {repos !== null && !shown.length ? <p className="faint">{q ? t('No project matches “{q}”.', { q: query }) : t('No projects yet.')}</p> : null}
              </div>
            ) : null}
          </div>

          <div className="scope-paths">
            <label className="scope-paths-label" htmlFor={`${id}-paths`}>{t('Only when working on')}</label>
            {pathList.length ? (
              <div className="scope-path-list">
                {pathList.map((p) => (
                  <span key={p} className="trait on scope-path">
                    <code>{p}</code>
                    <button type="button" className="quiet xs" aria-label={t('Remove {pattern}', { pattern: p })} onClick={() => setPathList(pathList.filter((x) => x !== p))}>×</button>
                  </span>
                ))}
              </div>
            ) : null}
            <div className="scope-path-add">
              <input
                id={`${id}-paths`}
                value={pathText}
                placeholder={pathList.length ? t('Another pattern') : t('Every file (or a pattern like packages/ui/**)')}
                aria-invalid={badPattern || undefined}
                onChange={(e) => setPathText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
                    e.preventDefault();
                    if (addPath(pathText)) setPathText('');
                  }
                }}
              />
              <button type="button" className="ghost sm" disabled={!typed || badPattern || full} onClick={() => addPath(pathText) && setPathText('')}>{t('Add')}</button>
            </div>
            {badPattern ? <p className="field-error">{t('Use a pattern inside the project, like packages/ui/** or **/*.test.ts (no spaces, commas or ..).')}</p> : null}
            {full ? <p className="field-error">{t('At most {n} patterns.', { n: MAX_PATHS })}</p> : null}
            {info?.suggestions.filter((x) => !pathList.includes(x)).length ? (
              <div className="scope-path-list">
                <span className="faint">{t('Suggested:')}</span>
                {info.suggestions.filter((x) => !pathList.includes(x)).map((x) => (
                  <button key={x} type="button" className="trait" aria-label={t('Add {pattern}', { pattern: x })} disabled={pathList.length >= MAX_PATHS} onClick={() => addPath(x)}>+ <code>{x}</code></button>
                ))}
              </div>
            ) : null}
            {pathList.length && info ? (
              <p className="faint" aria-live="polite">
                {info.files
                  ? t('Matches {files} in {projects}: {names}', { files: plural(info.files, 'file'), projects: plural(info.projects.length, 'project'), names: listOf(info.projects.slice(0, 3).map((p) => p.name)) })
                  : t('No files match these patterns yet.')}
              </p>
            ) : null}
          </div>

          <p className="scope-effect" aria-live="polite">{repos === null && mode !== 'global' ? t('Loading…') : effect(draft, list)}</p>
          <div className="scope-actions">
            <button type="button" className="ghost sm" onClick={() => close()}>{t('Cancel')}</button>
            <button type="button" className="sm" disabled={!ready} onClick={save}>{t('Done')}</button>
          </div>
        </div>,
        document.body,
      ) : null}
    </span>
  );
}
