import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Pasted } from '../components/EvidenceDrawer';
import { useCopy } from '../hooks/useAction';
import { useReload } from '../hooks/useReload';
import { scanFailed } from '../components/settings';
import { SearchBox } from '../components/SearchBox';
import { ConfirmBox, Drawer, Empty, Icon, InlineError, LoadError, PageHead, Segmented, Skeleton } from '../components/ui';
import { MultiSelect } from '../components/MultiSelect';
import { byDay, plainLine, plural, splitPasted, tildify } from '../format';
import { list, locale, t } from '../i18n';
import { baseName, parseScope, pathWithin } from '../types';

type LeftOut = 'session' | 'project' | null;
type Status = 'all' | 'learning' | 'left-out';

interface Row {
  id: string;
  agent: string;
  project: string;
  startedAt: string;
  endedAt: string;
  prompts: number;
  /** The start of the first thing the user said; null once the session is left out. */
  firstPrompt: string | null;
  /** Claude Code's name for the session, when it has one. */
  title: string | null;
  leftOut: LeftOut;
  /** With a search: the first thing the user said that has the first search word. */
  hit: string | null;
}

/** A repository: where it is now, and every folder its sessions ran in (subfolders, worktrees, where it was before). */
interface Project {
  project: string;
  paths?: string[];
  sessions: number;
  leftOut: boolean;
  /** Left out because a folder it is inside was: adding it back adds that whole folder back. */
  leftOutWith?: string;
}
const pathsOf = (p: Project) => (p.paths?.length ? p.paths : [p.project]);

interface Page {
  sessions: Row[];
  total: number;
  projects: Project[];
  agents: string[];
}

interface Opened {
  id: string;
  agent: string;
  project: string;
  startedAt: string;
  endedAt: string;
  title: string | null;
  prompts: { id: string; ts: string; text: string; context?: string | null }[];
}

interface Filters {
  q: string;
  /** Projects shown; none means all. */
  projects: string[];
  agent: string;
  status: Status;
}

const NO_FILTERS: Filters = { q: '', projects: [], agent: '', status: 'all' };
const PAGE = 50;

/** Each session source (core sources/): its name, and how to pick one of its sessions up again in a terminal. */
const AGENTS: Record<string, { name: string; resume?: (id: string) => string }> = {
  'claude-code': { name: 'Claude Code', resume: (id) => `claude --resume ${id}` },
  codex: { name: 'Codex', resume: (id) => `codex resume ${id}` },
  gemini: { name: 'Gemini CLI', resume: (id) => `gemini --resume ${id}` },
  // A Cursor chat is reopened in Cursor itself, not from a terminal command.
  cursor: { name: 'Cursor' },
  // Copilot (VS Code chats among them), OpenCode, Kilo Code and Cline sessions are reopened in their own apps.
  copilot: { name: 'GitHub Copilot' },
  opencode: { name: 'OpenCode' },
  kilo: { name: 'Kilo Code' },
  cline: { name: 'Cline' },
  antigravity: { name: 'Antigravity', resume: (id) => `agy --conversation ${id}` },
};
const agentName = (a: string) => AGENTS[a]?.name ?? a;
const rowTime = (s: { endedAt: string; startedAt: string }) => s.endedAt || s.startedAt;

/** The search split into words, as the server splits it: quotes keep a phrase together. */
function searchTerms(q: string): string[] {
  return [...q.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => (m[1] ?? m[2]).trim()).filter(Boolean).slice(0, 8);
}

/** A session's name in the list: Claude Code's, else the first line of the first thing the user typed (pasted text left out). */
function firstWords(text: string | null | undefined): string | null {
  const own = splitPasted((text ?? '').replace(/^\s*<([a-z][\w-]*)>[\s\S]*?<\/\1>\s*/i, '')).own.trim();
  const line = own.split('\n').find((l) => l.trim())?.trim();
  return line ? (line.length > 120 ? `${line.slice(0, 120).trimEnd()}…` : line) : null;
}

/** "1 h 5 min", "12 min", or nothing for a session under a minute or without an end. */
function span(from: string, to: string): string {
  const m = Math.round((Date.parse(to) - Date.parse(from)) / 60000);
  if (!(m >= 1)) return '';
  return m < 60 ? t('{n} min', { n: m }) : t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 });
}

/** How to pick the session up again in a terminal, for agents that can. */
function resumeCommand(s: Opened): string | null {
  const resume = AGENTS[s.agent]?.resume;
  return resume ? `cd ${JSON.stringify(s.project)} && ${resume(s.id)}` : null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termsRe = (terms: string[]) => (terms.length ? new RegExp(`(${terms.map(escapeRe).join('|')})`, 'gi') : null);

/** Text with every search word marked. */
export function Marked({ text, terms }: { text: string; terms: string[] }) {
  const re = termsRe(terms);
  if (!re) return <>{text}</>;
  return <>{text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : <Fragment key={i}>{part}</Fragment>))}</>;
}

/** About a line of `text` around the first search word, on one line. */
function snippet(text: string, terms: string[]): string {
  const { own, pasted } = splitPasted(text);
  const re = termsRe(terms);
  const source = [own, ...pasted].find((x) => re && x.search(re) >= 0) ?? own;
  const flat = source.replace(/\s+/g, ' ').trim();
  const at = re ? Math.max(0, flat.search(new RegExp(re.source, 'i'))) : 0;
  const from = Math.max(0, at - 60);
  const to = Math.min(flat.length, at + 120);
  return `${from > 0 ? '…' : ''}${flat.slice(from, to).trim()}${to < flat.length ? '…' : ''}`;
}

const query = (f: Filters, offset: number, limit = PAGE) => {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set('q', f.q.trim());
  for (const project of f.projects) p.append('project', project);
  if (f.agent) p.set('agent', f.agent);
  if (f.status !== 'all') p.set('status', f.status);
  p.set('offset', String(offset));
  p.set('limit', String(limit));
  return `/api/sessions?${p}`;
};

/** One thing the user said, with what the agent had last said before it (folded to a line until opened). */
function Turn({ p, agent, terms }: { p: Opened['prompts'][number]; agent: string; terms: string[] }) {
  const { own, pasted } = splitPasted(p.text);
  const [ctx, setCtx] = useState(false);
  const time = p.ts ? new Date(p.ts).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }) : '';
  return (
    <li className="turn">
      <time className="turn-time" dateTime={p.ts}>{time}</time>
      <div className="turn-body">
        {p.context ? (
          <button className={`turn-agent ${ctx ? 'open' : ''}`} aria-expanded={ctx} onClick={() => setCtx(!ctx)} title={ctx ? undefined : t('Show what {agent} said before this', { agent: agentName(agent) })}>
            <span className="who">{agentName(agent)}</span> {ctx ? p.context.replace(/^…/, '') : plainLine(p.context)}
          </button>
        ) : null}
        {own ? <p className="turn-text"><Marked text={own} terms={terms} /></p> : <p className="faint">{t('You only pasted this.')}</p>}
        {pasted.map((x, i) => <Pasted key={i} text={x} />)}
      </div>
    </li>
  );
}

/** One session opened: its name, where and when, and everything the user said in it, by day; the search words marked. */
function SessionDrawer({ id, repo, leftOut, busy, terms, onAddBack, onClose }: { id: string; repo?: string; leftOut: LeftOut; busy: boolean; terms: string[]; onAddBack: () => void; onClose: () => void }) {
  const [s, setS] = useState<Opened | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { note, copy } = useCopy();
  const resume = s ? resumeCommand(s) : null;
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Again once added back: its words were read again.
    api.get<Opened>(`/api/sessions/${encodeURIComponent(id)}`).then(setS, (e) => setError((e as Error).message));
  }, [id, leftOut]);
  // Open at the first place the search words show up.
  useEffect(() => {
    if (s && terms.length) body.current?.querySelector('.turn-text mark')?.scrollIntoView?.({ block: 'center' });
  }, [s, terms.length]);
  const name = s?.title ?? (s?.prompts[0] ? firstWords(s.prompts[0].text) : null);
  const days: { day: string; prompts: Opened['prompts'] }[] = [];
  for (const p of s?.prompts ?? []) {
    const day = p.ts ? new Date(p.ts).toLocaleDateString(locale(), { weekday: 'short', month: 'short', day: 'numeric' }) : t('date unknown');
    if (days.at(-1)?.day === day) days.at(-1)!.prompts.push(p);
    else days.push({ day, prompts: [p] });
  }
  const end = s ? s.endedAt || s.prompts.at(-1)?.ts || s.startedAt : '';
  return (
    <Drawer
      label={t('Session')}
      className="session-drawer"
      onClose={onClose}
      head={
        <div className="session-head">
          <h2>{name ?? t('Untitled session')}</h2>
          {s ? (
            <>
              <p className="session-where">
                <strong>{baseName(repo ?? s.project)}</strong> <span className="faint mono" title={s.project}>{tildify(s.project)}</span>
              </p>
              <p className="muted session-when">
                {t('{agent}, {when}', { agent: agentName(s.agent), when: new Date(s.startedAt || end).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) })}
                {span(s.startedAt, end) ? `, ${t('for {time}', { time: span(s.startedAt, end) })}` : ''}
                {`, ${plural(s.prompts.length, 'thing you said', 'things you said')}`}
              </p>
            </>
          ) : null}
        </div>
      }
    >
      <div ref={body}>
        {error ? <InlineError>{error}</InlineError> : null}
        {!s && !error ? <Skeleton rows={3} /> : null}
        {s ? (
          <>
            {resume ? (
              <div className="session-resume">
                <code>{resume}</code>
                <button className="ghost sm" onClick={() => void copy(resume)}>{t('Copy resume command')}</button>
                {note ? <span className="muted" role="status">{note}</span> : null}
              </div>
            ) : null}
            {leftOut ? (
              <div className="session-left-out">
                <span>{leftOut === 'project' ? t('Its project is left out, so what you said here was forgotten.') : t('Left out, so what you said here was forgotten.')}</span>
                <button className="ghost sm" disabled={busy} onClick={onAddBack}>{busy ? t('Adding back…') : leftOut === 'project' ? t('Add project back') : t('Add back')}</button>
              </div>
            ) : null}
            {s.prompts.length ? <p className="muted session-note">{t("Only your own words are kept. The agent's replies show as the last thing it said before each message.")}</p> : null}
            {s.prompts.length === 0 && !leftOut ? (
              <p className="muted">{t('Nothing you said here was read.')}</p>
            ) : (
              days.map((d) => (
                <section key={d.day} className="session-day" aria-label={d.day}>
                  <h3 className="day-rule"><span>{d.day}</span></h3>
                  <ol className="plain turns">{d.prompts.map((p) => <Turn key={p.id} p={p} agent={s.agent} terms={terms} />)}</ol>
                </section>
              ))
            )}
          </>
        ) : null}
      </div>
    </Drawer>
  );
}

/** One session in the timeline: when, its name, the matching words, where, and whether it is learned from. */
function SessionRow({ s, repo, terms, showProject, busy, onOpen, onProject, onLeaveOut, onProjectBack }: {
  s: Row;
  /** The project the session's folder belongs to (its repo): what the row names, as the project filter does. */
  repo: string;
  /** This session (or its project) is being left out or added back. */
  busy: boolean;
  terms: string[];
  showProject: boolean;
  onOpen: () => void;
  onProject: () => void;
  onLeaveOut: (on: boolean) => void;
  onProjectBack: () => void;
}) {
  const name = s.title ?? firstWords(s.firstPrompt) ?? t('Untitled session');
  const time = rowTime(s) ? new Date(rowTime(s)).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }) : '';
  const long = span(s.startedAt, s.endedAt);
  return (
    <li className={`srow ${s.leftOut ? 'off' : ''}`}>
      <time className="srow-time" dateTime={rowTime(s)}>{time}</time>
      <div className="srow-main">
        <button className="srow-open" onClick={onOpen}>
          <span className="srow-name"><Marked text={name} terms={terms} /></span>
          {s.hit ? <span className="srow-hit"><Marked text={snippet(s.hit, terms)} terms={terms} /></span> : null}
        </button>
        <div className="srow-meta">
          {showProject ? (
            <button className="srow-project" onClick={onProject} title={t('Show only {project}', { project: tildify(s.project) })}>{baseName(repo)}</button>
          ) : null}
          <span>{agentName(s.agent)}</span>
          {s.prompts ? <span>{plural(s.prompts, 'thing you said', 'things you said')}</span> : null}
          {long ? <span>{long}</span> : null}
        </div>
      </div>
      <div className="srow-side">
        {s.leftOut === 'project' ? (
          <>
            <span className="pill">{t('Project left out')}</span>
            <button className="ghost sm" disabled={busy} onClick={onProjectBack} title={t('Add {project} back', { project: baseName(repo) })}>{busy ? t('Adding back…') : t('Add project back')}</button>
          </>
        ) : s.leftOut === 'session' ? (
          <>
            <span className="pill">{t('Left out')}</span>
            <button className="ghost sm" disabled={busy} onClick={() => onLeaveOut(false)}>{busy ? t('Adding back…') : t('Add back')}</button>
          </>
        ) : (
          <button className="quiet sm srow-leave" disabled={busy} onClick={() => onLeaveOut(true)}>{t('Leave out')}</button>
        )}
      </div>
    </li>
  );
}

/** The selected project: where it is, how many sessions, and leaving it out or learning from it again. */
/** How many rules are scoped to this project alone: what stops reaching it once it is left out. */
async function rulesFor(p: Project): Promise<number> {
  const mine = [p.project, ...pathsOf(p)];
  const pbs = await api.get<{ rules: { scope: string }[] }[]>('/api/playbooks');
  // A rule naming the repo, or a folder inside it (as the core matches what it leaves out).
  return pbs.flatMap((x) => x.rules).filter((r) => { const s = parseScope(r.scope); return s.kind === 'project' && s.refs.some((ref) => mine.some((m) => pathWithin(ref, m))); }).length;
}

/** The other projects whose folders are inside one of `p`'s: leaving `p` out leaves them out too. */
function projectsInside(p: Project, all: readonly Project[]): Project[] {
  return all.filter((o) => o.project !== p.project && !o.leftOut && pathsOf(o).some((x) => pathsOf(p).some((m) => x !== m && pathWithin(x, m))));
}

function ProjectBar({ p, all, busy, onLeaveOut, onClear }: { p: Project; all: readonly Project[]; busy: boolean; onLeaveOut: (on: boolean) => void; onClear: () => void }) {
  const inside = projectsInside(p, all);
  /** Leaving out asks first, saying what it does (null: not asking; a number: the rules scoped to it). */
  const [asking, setAsking] = useState<number | 'loading' | null>(null);
  /** The count being fetched: a later answer (after Cancel, or another Leave) is dropped. */
  const seq = useRef(0);
  const ask = () => {
    const n = ++seq.current;
    setAsking('loading');
    rulesFor(p).then((c) => n === seq.current && setAsking(c), () => n === seq.current && setAsking(0));
  };
  const cancel = () => (seq.current++, setAsking(null));
  return (
    <>
      <div className={`project-bar ${p.leftOut ? 'off' : ''}`}>
        <div className="project-bar-name">
          <strong>{baseName(p.project)}</strong>
          <span className="mono faint" title={pathsOf(p).join("\n")}>{tildify(p.project)}</span>
        </div>
        <span className="muted">
          {p.leftOutWith
            ? t('Left out with {folder}, the folder it is in: nothing in it is learned or written into.', { folder: tildify(p.leftOutWith) })
            : p.leftOut ? t('Left out. Nothing from it is learned, and no rules are written into it.') : plural(p.sessions, 'session')}
        </span>
        {p.leftOut ? (
          <button className="ghost sm" disabled={busy} onClick={() => onLeaveOut(false)}>
            {busy ? t('Adding back…') : p.leftOutWith ? t('Add {folder} back', { folder: tildify(p.leftOutWith) }) : t('Add project back')}
          </button>
        ) : (
          <button className="ghost sm" disabled={busy || asking !== null} onClick={ask}>{t('Leave this project out')}</button>
        )}
        <button className="quiet sm" onClick={onClear} aria-label={t('Show all projects')}><Icon name="close" /></button>
      </div>
      {asking !== null && !p.leftOut ? (
        <ConfirmBox
          label={t('Leave this project out')}
          actions={<>
            <button className="sm" disabled={busy || asking === 'loading'} onClick={() => (cancel(), onLeaveOut(true))}>{t('Leave it out')}</button>
            {/* The one that can take focus now: the other waits for the count. */}
            <button className="ghost sm" autoFocus onClick={cancel}>{t('Cancel')}</button>
          </>}
        >
          <p><strong>{t('Leave {name} out?', { name: baseName(p.project) })}</strong></p>
          {inside.length ? (
            <p className="callout" role="alert">
              <span>
                <strong>
                  {inside.length === 1
                    ? t('{name}, a project inside this folder, is left out with it.', { name: baseName(inside[0].project) })
                    : t('{n} projects inside this folder are left out with it: {names}.', {
                      n: inside.length,
                      names: list(inside.slice(0, 5).map((o) => baseName(o.project))) + (inside.length > 5 ? t(', and {n} more', { n: inside.length - 5 }) : ''),
                    })}
                </strong>{' '}
                {t('To keep learning from them, leave out only the folders you mean instead.')}
              </span>
            </p>
          ) : null}
          <ul className="leave-out-points">
            <li>{t('What you said in it is forgotten, and nothing from it is learned again, in any of its folders.')}</li>
            <li>
              {asking === 'loading' || asking === 0
                ? t("JustLikeMe stops writing rules into it: the next Apply takes out what it wrote there.")
                : t("{rules} only for this project stay in your playbooks, but stop reaching it: the next Apply takes out what JustLikeMe wrote there.", { rules: plural(asking, 'rule') })}
            </li>
            <li>{t('Add it back any time: it is read again, and its rules return with the next Apply.')}</li>
          </ul>
        </ConfirmBox>
      ) : null}
    </>
  );
}

/** `scanError`: the last look for new sessions failed (status.lastScanError). */
export function Sessions({ scanError }: { scanError?: string } = {}) {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  /** The filters now, for a reload after a slow answer: they may have changed meanwhile. */
  const latest = useRef(filters);
  latest.current = filters;
  /** The sessions on screen, with the filters they were loaded for (the filters may already be newer). */
  const [page, setPage] = useState<(Page & { for: Filters }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** The session id or project being left out or added back. */
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);

  /** Loads the first `limit` sessions for the filters, dropping any answer to an older request. */
  const load = useCallback(async (f: Filters, limit = PAGE) => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const next = await api.get<Page>(query(f, 0, limit));
      if (n === seq.current) {
        setPage({ ...next, for: f });
        setError(null);
      }
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(filters);
  }, [filters, load]);

  /** The same list again, as long as it is now. */
  const again = () => load(latest.current, Math.min(Math.max(page?.sessions.length ?? 0, PAGE), 200));
  useReload('', again);

  const more = async () => {
    if (!page) return;
    const n = seq.current;
    setLoading(true);
    try {
      const next = await api.get<Page>(query(page.for, page.sessions.length));
      if (n === seq.current) setPage({ ...next, for: page.for, sessions: [...page.sessions, ...next.sessions.filter((x) => !page.sessions.some((y) => y.id === x.id))] });
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  };

  /**
   * Leaves a session out, or a repository (every folder its sessions ran in), or adds it back; the server re-reads the
   * files before answering. Stops at the first folder that fails, and says so: the rest is not left out.
   */
  const toggle = async (kind: 'project' | 'session', values: string[], on: boolean) => {
    let failed: string | null = null;
    setError(null);
    for (const value of values) {
      setBusy(value);
      try {
        await api.post('/api/exclusions', { kind, value, on });
      } catch (e) {
        failed = values.length > 1 ? t('Stopped at {folder}: {error}', { folder: tildify(value), error: (e as Error).message }) : (e as Error).message;
        break;
      }
    }
    if (kind === 'project') await again();
    else if (!failed) {
      const [id] = values;
      // Keep the row where it is (even under "Learned from"), so it can be undone right there; added back, it gets
      // its words again.
      const back = on ? null : await api.get<Opened>(`/api/sessions/${encodeURIComponent(id)}`).catch(() => null);
      setPage((pg) => pg && {
        ...pg,
        sessions: pg.sessions.map((s) =>
          s.id !== id ? s : { ...s, leftOut: on ? ('session' as const) : null, ...(Array.isArray(back?.prompts) ? { prompts: back.prompts.length, firstPrompt: back.prompts[0]?.text ?? null } : {}) },
        ),
      });
    }
    // After the reload, which clears the last error.
    if (failed) setError(failed);
    setBusy(null);
  };

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const clearAll = () => setFilters(NO_FILTERS);
  const shown = page?.for ?? filters;
  const terms = useMemo(() => searchTerms(shown.q), [shown.q]);
  const groups = useMemo(() => byDay(page?.sessions ?? [], rowTime), [page]);

  const head = <PageHead title={t('Sessions')} sub={t('Everything JustLikeMe has read from your agents. Leave one out and what it learned from it is forgotten.')} />;
  if (!page) {
    return (
      <main className="page wide">
        {head}
        {scanError ? <InlineError>{scanFailed(scanError)}</InlineError> : null}
        {error ? <LoadError onRetry={again}>{error}</LoadError> : <Skeleton rows={4} />}
      </main>
    );
  }

  const filtered = (f: Filters) => f.q.trim() !== '' || f.projects.length > 0 || f.agent !== '' || f.status !== 'all';
  /** A project's name; with its folder when another project is called the same. */
  const nameOf = (p: Project) => (page.projects.some((o) => o !== p && baseName(o.project) === baseName(p.project)) ? p.project.split(/[/\\]/).filter(Boolean).slice(-2).join('/') : baseName(p.project));
  const everything = page.projects.reduce((n, p) => n + p.sessions, 0);
  // Exactly one project shown: its bar (where it is, leave it out) shows too.
  /** The repositories every folder of which is in the filter. */
  const chosen = page.projects.filter((p) => pathsOf(p).every((x) => filters.projects.includes(x)));
  const selected = chosen.length === 1 && pathsOf(chosen[0]).length === filters.projects.length ? chosen[0] : undefined;
  const groupOf = (folder: string) => page.projects.find((p) => pathsOf(p).includes(folder));
  const opened = page.sessions.find((s) => s.id === open);

  return (
    <main className="page wide">
      {head}
      {scanError ? <InlineError>{scanFailed(scanError)}</InlineError> : null}

      {!page.projects.length ? (
        <Empty title={t('Nothing read yet')}>
          <p>{t('Your agents’ sessions show up here once JustLikeMe has read them.')}</p>
        </Empty>
      ) : (
        <>
          <div className="sessions-tools">
            <SearchBox q={filters.q} onSearch={(q) => set({ q })} placeholder={t('Search everything you said')} label={t('Search sessions')} paused={!!open} />
            <div className="sessions-filters">
              <MultiSelect
                label={t('Projects')}
                allLabel={t('All projects')}
                options={page.projects.map((p): [string, string] => [p.project, p.leftOut ? t('{name} (left out)', { name: nameOf(p) }) : `${nameOf(p)} (${p.sessions})`])}
                value={chosen.map((p) => p.project)}
                onChange={(keys) => set({ projects: page.projects.filter((p) => keys.includes(p.project)).flatMap(pathsOf) })}
              />
              {page.agents.length > 1 ? (
                <MultiSelect
                  label={t('Agents')}
                  allLabel={t('All agents')}
                  options={page.agents.map((a): [string, string] => [a, agentName(a)])}
                  value={filters.agent ? filters.agent.split(',') : []}
                  onChange={(xs) => set({ agent: xs.join(',') })}
                />
              ) : null}
              <Segmented<Status>
                name={t('Learning')}
                value={filters.status}
                options={[['all', t('All')], ['learning', t('Learned from')], ['left-out', t('Left out')]]}
                onChange={(status) => set({ status })}
              />
            </div>
          </div>

          {selected ? <ProjectBar key={selected.project} p={selected} all={page?.projects ?? []} busy={busy !== null && pathsOf(selected).includes(busy)} onLeaveOut={(on) => void toggle('project', pathsOf(selected), on)} onClear={() => set({ projects: [] })} /> : null}

          <div className="sessions-summary" aria-live="polite">
            <span className="muted">
              {shown.q.trim()
                ? t('{sessions} with “{q}”', { sessions: plural(page.total, 'session'), q: shown.q.trim() })
                : filtered(shown)
                  ? t('{n} of {total} sessions', { n: page.total, total: everything })
                  : plural(page.total, 'session')}
            </span>
            {loading ? <span className="faint">{t('Loading…')}</span> : null}
            {filtered(filters) ? <button className="link" onClick={clearAll}>{t('Clear filters')}</button> : null}
          </div>
          {error ? <LoadError onRetry={again}>{error}</LoadError> : null}

          {page.sessions.length === 0 ? (
            <Empty title={t('No sessions match')}>
              <p>{shown.q.trim() ? t('Search looks through everything you said and each project’s folder. Try fewer or shorter words.') : t('Try another filter.')}</p>
            </Empty>
          ) : (
            <div className="timeline">
              {groups.map((g) => (
                <section key={g.day} className="timeline-day" aria-label={g.day}>
                  <h3 className="timeline-head"><span>{g.day}</span><span className="faint">{g.rows.length}</span></h3>
                  <ul className="plain list">
                    {g.rows.map((s) => (
                      <SessionRow
                        key={s.id}
                        s={s}
                        repo={groupOf(s.project)?.project ?? s.project}
                        terms={terms}
                        showProject={shown.projects.length !== 1}
                        busy={busy === s.id || busy === s.project}
                        onOpen={() => setOpen(s.id)}
                        onProject={() => set({ projects: pathsOf(groupOf(s.project) ?? { project: s.project, sessions: 0, leftOut: false }) })}
                        onLeaveOut={(on) => void toggle('session', [s.id], on)}
                        onProjectBack={() => void toggle('project', [s.project], false)}
                      />
                    ))}
                  </ul>
                </section>
              ))}
              {page.sessions.length < page.total ? (
                <div className="timeline-more">
                  <button className="ghost" onClick={() => void more()} disabled={loading}>
                    {t('Show {n} more', { n: Math.min(PAGE, page.total - page.sessions.length) })}
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </>
      )}
      {open ? (
        <SessionDrawer
          id={open}
          repo={opened ? groupOf(opened.project)?.project : undefined}
          leftOut={opened?.leftOut ?? null}
          busy={busy !== null && (busy === open || busy === opened?.project)}
          terms={terms}
          onAddBack={() => (opened?.leftOut === 'project' ? void toggle('project', [opened.project], false) : void toggle('session', [open], false))}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </main>
  );
}
