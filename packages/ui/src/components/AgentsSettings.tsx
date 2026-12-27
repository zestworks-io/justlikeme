import { Fragment, useEffect, useState, type KeyboardEvent } from 'react';
import { api, events } from '../api';
import { ago, plural, tildify } from '../format';
import { list, t } from '../i18n';
import { AGENT_NAMES, type AgentInfo, type AgentProblem, type AgentTarget, type ApplyAgent, type Config } from '../types';
import { skipReason } from './ChangeList';
import { DiffView } from './DiffView';
import { Select } from './Select';
import { Row, Switch } from './settings';
import { Skeleton } from './ui';

type Put = (patch: Record<string, unknown>, local: (c: Config) => Config) => Promise<unknown>;
type Status = 'ok' | 'warn' | 'off';

const statusOf = (a: AgentInfo): Status => (!a.installed ? 'off' : a.problems.length ? 'warn' : 'ok');
const nameOf = (a: AgentInfo) => a.name ?? AGENT_NAMES[a.key];
/** What the dot means, for its tooltip and for screen readers. */
function dotLabel(a: AgentInfo): string {
  if (!a.installed) return t('Not installed');
  if (!a.problems.length) return t('Ready');
  return a.problems.every((p) => p.id === 'changes-waiting') ? t('Changes waiting') : t('Needs you');
}
/** "A", "A and B", "A, B and C". */
const joinNames = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? '') : t('{list} and {last}', { list: list(xs.slice(0, -1)), last: xs[xs.length - 1] }));

/** The agent in the address (?agent=copilot), so a reload or a link keeps it. */
function agentInUrl(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('agent');
  } catch {
    return null;
  }
}
function setAgentInUrl(key: string) {
  try {
    const u = new URL(window.location.href);
    u.searchParams.set('agent', key);
    window.history.replaceState(window.history.state, '', `${u.pathname}${u.search}${u.hash}`);
  } catch {
    /* not in a browser */
  }
}

/** A path with break points after each `/`, so a long one wraps between folders, never inside a name. */
function PathText({ path }: { path: string }) {
  const parts = tildify(path).split('/');
  return <>{parts.map((s, i) => <Fragment key={i}>{s}{i < parts.length - 1 ? <>/<wbr /></> : null}</Fragment>)}</>;
}

/** The same file in more than this many projects is folded into one row. */
const FOLD_AT = 3;
const fileName = (p: string) => p.split(/[/\\]/).pop() ?? p;

/** Rows to show: each file on its own, except a file name repeated across many projects, folded into one group. */
function groupTargets(xs: readonly AgentTarget[]): (AgentTarget | { name: string; rows: AgentTarget[] })[] {
  const files = xs.filter((x) => x.kind !== 'skills');
  const counts = new Map<string, number>();
  for (const x of files) counts.set(fileName(x.path), (counts.get(fileName(x.path)) ?? 0) + 1);
  const out: (AgentTarget | { name: string; rows: AgentTarget[] })[] = [];
  const groups = new Map<string, { name: string; rows: AgentTarget[] }>();
  for (const x of xs) {
    const name = fileName(x.path);
    if (x.kind === 'skills' || (counts.get(name) ?? 0) <= FOLD_AT) {
      out.push(x);
      continue;
    }
    let g = groups.get(name);
    if (!g) {
      g = { name, rows: [] };
      groups.set(name, g);
      out.push(g);
    }
    g.rows.push(x);
  }
  return out;
}

/** One file name written in many projects: a count, and the files when opened. */
function TargetGroup({ agent, name, rows }: { agent: ApplyAgent; name: string; rows: AgentTarget[] }) {
  const [open, setOpen] = useState(false);
  const rules = rows.reduce((n, x) => n + x.rules, 0);
  return (
    <li className="agent-target agent-target-group">
      <div className="agent-target-row">
        <span className="agent-target-main">
          <span><code>{name}</code> {t('in {count} projects', { count: rows.length })}</span>
          <span className="help">
            {plural(rules, 'rule')}
            {rows.some((x) => x.pending) ? <> · <span className="pill amber">{t('changes waiting')}</span></> : null}
          </span>
        </span>
        <button type="button" className="ghost sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('Hide') : t('Show')}</button>
      </div>
      {open ? <ul className="agent-targets agent-target-sub">{rows.map((x) => <TargetRow key={`${x.path}:${x.pending}:${x.rules}`} agent={agent} x={x} />)}</ul> : null}
    </li>
  );
}

/** Found (with its version), or signed out. */
function StatusPill({ a }: { a: AgentInfo }) {
  if (!a.installed) return <span className="pill">{t('Not installed')}</span>;
  if (a.runsLearning && a.loggedIn === false) return <span className="pill amber">{t('Signed out')}</span>;
  return <span className="pill green">{a.version ? t('Found · {version}', { version: a.version }) : t('Found')}</span>;
}

/** How to get an agent: a download page as a link, a command to copy as code. */
function InstallHint({ hint }: { hint: string }) {
  if (/^https?:\/\//.test(hint)) return <a href={hint} target="_blank" rel="noreferrer">{t('Download')}</a>;
  const [command, alt] = hint.split(/\s+\(or:\s*/);
  return (
    <span className="install-hint">
      <code>{command}</code>
      {alt ? <span className="help">{t('or')} <code>{alt.replace(/\)$/, '')}</code></span> : null}
    </span>
  );
}

/** The files an apply would change for this agent, as diffs, then Apply or Cancel. */
function ReviewChanges({ a, busy, onApply, onCancel }: { a: AgentInfo; busy: boolean; onApply: () => void; onCancel: () => void }) {
  const pending = a.targets.filter((x) => x.pending && x.kind !== 'skills');
  const [texts, setTexts] = useState<Record<string, { before: string | null; after: string } | string>>({});
  useEffect(() => {
    // Every file's text in one request (the service works out one plan for them all), asked once per review.
    api.get<Record<string, { before: string | null; after: string }>>(`/api/agents/${a.key}/previews`).then(
      (r) => setTexts(Object.fromEntries(pending.map((x) => [x.path, r?.[x.path] ?? t('This file has no changes waiting now.')]))),
      (e) => setTexts(Object.fromEntries(pending.map((x) => [x.path, (e as Error).message]))),
    );
    // Once per review, on purpose: `pending` is worked out anew each render, and the review is opened for one agent.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="agent-review">
      {pending.map((x) => {
        const v = texts[x.path];
        return (
          <div key={x.path} className="agent-review-file">
            <code>{tildify(x.path)}</code>
            {v === undefined ? <Skeleton rows={2} label={t('Loading…')} /> : typeof v === 'string' ? <p className="callout red"><span>{v}</span></p> : <DiffView before={v.before} after={v.after} />}
          </div>
        );
      })}
      {pending.length ? null : <p className="help">{t('Only skill links change.')}</p>}
      <span className="agent-fixes">
        <button type="button" className="sm" disabled={busy} onClick={onApply}>{t('Apply')}</button>
        <button type="button" className="ghost sm" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
      </span>
    </div>
  );
}

/** Skills not written as another skill has their name: one notice for them all, settled on the Apply page. */
const skillInTheWay = (p: AgentProblem) => p.id === 'cannot-write' && p.detail === 'not-managed' && /[\\/]skills[\\/][^\\/]+$/.test(p.target ?? '');

/** One problem, said plainly, with the fixes it has. */
function Problem({ a, p, onFix, busy }: { a: AgentInfo; p: AgentProblem; onFix: (fix: string) => void; busy: boolean }) {
  const [reviewing, setReviewing] = useState(false);
  const name = nameOf(a);
  const button = (fix: string, label: string, primary = false) => (
    <button key={fix} type="button" className={primary ? 'sm' : 'ghost sm'} disabled={busy} onClick={() => onFix(fix)}>{label}</button>
  );
  if (p.id === 'no-cli')
    return <div className="callout amber agent-problem"><span>{t('{agent} runs your learning, but its command is not found, so learning cannot run. Install it with:', { agent: name })} <code>{p.detail}</code></span></div>;
  if (p.id === 'signed-out')
    return <div className="callout amber agent-problem"><span>{t('{agent} is signed out, so learning cannot run. Sign in with:', { agent: name })} <code>{p.detail}</code></span></div>;
  if (p.id === 'opencode-fallback')
    return (
      <div className="callout amber agent-problem">
        <span>{t('OpenCode has no AGENTS.md of its own, so it reads your CLAUDE.md. Giving it one would stop reading your CLAUDE.md there, unless what you wrote is copied over.')}</span>
        <span className="agent-fixes">{button('keep', t('Keep using CLAUDE.md'))}{button('own', t('Give OpenCode its own file'), true)}</span>
      </div>
    );
  if (p.id === 'skills-twice')
    return (
      <div className="callout amber agent-problem">
        <span>{t('{agent} also reads Claude Code’s skills, so it would see each playbook twice.', { agent: name })}</span>
        <span className="agent-fixes">{button('claude-only', t("Use Claude Code's skills only"), true)}</span>
      </div>
    );
  if (p.id === 'changes-waiting')
    return (
      <div className="callout agent-problem">
        <span>{t('Rule changes are waiting to reach {agent}.', { agent: name })}</span>
        {reviewing ? null : <span className="agent-fixes"><button type="button" className="sm" disabled={busy} onClick={() => setReviewing(true)}>{t('Review changes')}</button></span>}
        {reviewing ? <ReviewChanges a={a} busy={busy} onApply={() => onFix('apply')} onCancel={() => setReviewing(false)} /> : null}
      </div>
    );
  return <div className="callout red agent-problem"><span>{t('Cannot write {file}: {reason}', { file: tildify(p.target ?? ''), reason: skipReason({ target: p.target ?? '', kind: '', error: p.detail ?? '' }) })}</span></div>;
}

/** One file (or skills folder) the agent reads, with a preview of its exact text. */
function TargetRow({ agent, x }: { agent: ApplyAgent; x: AgentTarget }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<{ before: string | null; after: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    setOpen(!open);
    if (!open && !text) api.get<{ before: string | null; after: string }>(`/api/agents/${agent}/preview?path=${encodeURIComponent(x.path)}`).then(setText, (e) => setError((e as Error).message));
  };
  const count = x.kind === 'skills' ? plural(x.rules, 'skill') : plural(x.rules, 'rule');
  return (
    <li className="agent-target">
      <div className="agent-target-row">
        <span className="agent-target-main">
          <code><PathText path={x.path} /></code>
          <span className="help">
            {count}
            {x.paths?.length ? <> · {t('when working on')} {x.paths.map((p) => <code key={p}>{p}</code>)}</> : null}
            {x.via ? <> · <span className="pill">{x.via === 'gemini' ? t('via Gemini CLI') : t('via Claude Code')}</span></> : null}
            {x.pending ? <> · <span className="pill amber">{t('changes waiting')}</span></> : null}
          </span>
        </span>
        {x.kind !== 'skills' ? <button type="button" className="ghost sm" aria-expanded={open} onClick={toggle}>{t('Preview')}</button> : null}
      </div>
      {open ? (
        error ? <p className="callout red"><span>{error}</span></p> : !text ? <Skeleton rows={2} label={t('Loading…')} /> : x.pending ? <DiffView before={text.before} after={text.after} /> : <pre className="agent-preview">{text.after}</pre>
      ) : null}
    </li>
  );
}

/** The selected agent: what is wrong, its switches, what it gets, and (for the learning agent) how learning runs. */
function AgentDetail({ a, tracked, onTracked, onChange, onFix, onFallback, busy, onBack, onOpenApply }: {
  /** Also write each project's CLAUDE.md and AGENTS.md: one switch, shown on the two agents whose project file it writes. */
  tracked: boolean;
  onTracked: (on: boolean) => void;
  a: AgentInfo;
  onChange: (key: ApplyAgent, patch: { learn?: boolean; rules?: boolean }) => unknown;
  onFix: (problem: AgentProblem['id'], fix: string) => void;
  onFallback: (v: 'keep' | 'own') => void;
  busy: boolean;
  onBack: () => void;
  onOpenApply?: () => void;
}) {
  const name = nameOf(a);
  const skipped = a.problems.filter(skillInTheWay);
  return (
    <section className="agents-detail" aria-labelledby={`agent-${a.key}`}>
      <button type="button" className="quiet sm agents-back" onClick={onBack}><span aria-hidden="true">← </span>{t('All agents')}</button>
      <header className="agent-head">
        <h3 id={`agent-${a.key}`}>{name}</h3>
        <StatusPill a={a} />
        <span className="help agent-read">
          {a.sessions ? t('{sessions} read, the last {when}', { sessions: plural(a.sessions, 'session'), when: ago(a.lastSessionAt ?? undefined) }) : t('No sessions read yet')}
          {a.lastAppliedAt ? <> · {t('rules applied {when}', { when: ago(a.lastAppliedAt) })}</> : null}
        </span>
      </header>
      {!a.installed ? (
        <div className="set-card">
          <Row label={t('Not on this computer')} help={t('Install it and JustLikeMe starts learning from it and giving it your rules.')}>
            {a.hint ? <InstallHint hint={a.hint} /> : null}
          </Row>
        </div>
      ) : (
        <>
          {skipped.length ? (
            <div className="callout agent-problem">
              <span>{t('{skills} skipped: another skill has that name, maybe from an earlier install.', { skills: plural(skipped.length, 'skill') })}</span>
              <span className="agent-fixes"><button type="button" className="ghost sm" onClick={onOpenApply}>{t('Replace on the Apply page')}</button></span>
            </div>
          ) : null}
          {a.problems.filter((p) => !skillInTheWay(p)).map((p) => <Problem key={p.id + (p.target ?? '')} a={a} p={p} busy={busy} onFix={(fix) => onFix(p.id, fix)} />)}
          <div className="set-card">
            <Row id={`agent-learn-${a.key}`} label={t('Learn from its sessions')} help={<code>{tildify(a.readsFrom)}</code>}>
              <Switch id={`agent-learn-${a.key}`} checked={a.learn} onChange={(e) => onChange(a.key, { learn: e.target.checked })} />
            </Row>
            <Row
              id={`agent-rules-${a.key}`}
              label={t('Give it my rules')}
              help={a.rules ? undefined : a.keptBy?.length ? (a.key === 'claude' ? t('Its CLAUDE.md and skills stay written: {agents} read them.', { agents: joinNames(a.keptBy) }) : t('Its GEMINI.md stays written: {agents} read it.', { agents: joinNames(a.keptBy) })) : t('Your rules are taken out of its files on the next apply.')}
            >
              <Switch id={`agent-rules-${a.key}`} checked={a.rules} onChange={(e) => onChange(a.key, { rules: e.target.checked })} />
            </Row>
            {a.key === 'opencode' && a.opencodeMode ? (
              <Row
                id="agent-opencode-file"
                label={t('Where it reads your rules')}
                help={a.opencodeMode === 'keep' ? t('OpenCode reads your CLAUDE.md. Rules for one project, or for some files, do not reach it.') : a.opencodeMode === 'own' ? t('Its own AGENTS.md, with a copy of what you wrote in CLAUDE.md, kept up to date.') : t('The AGENTS.md you made for it.')}
              >
                {a.opencodeMode === 'file' ? null : (
                  <Select id="agent-opencode-file" value={a.opencodeMode} onChange={(v) => onFallback(v)} options={[['keep', t('Your CLAUDE.md')], ['own', t('Its own AGENTS.md')]] as const} />
                )}
              </Row>
            ) : null}
            {a.key === 'claude' || a.key === 'codex' ? (
              <Row
                id={`agent-tracked-${a.key}`}
                label={a.key === 'claude' ? t("Also write each project's CLAUDE.md") : t("Also write each project's AGENTS.md")}
                help={
                  <>
                    {a.key === 'claude'
                      ? t('Project rules go to CLAUDE.local.md, which is kept out of git. This also writes them into CLAUDE.md and AGENTS.md. One switch for both files: Codex shows it too.')
                      : t("Codex gets project rules in its own AGENTS.md in your home folder. This also writes them into each project's AGENTS.md and CLAUDE.md. One switch for both files: Claude Code shows it too.")}
                    {tracked ? <span className="warning" role="alert"> {t('These files are usually tracked by git, so your personal rules will show up in diffs and can be committed and seen by teammates.')}</span> : null}
                  </>
                }
              >
                <Switch id={`agent-tracked-${a.key}`} checked={tracked} onChange={(e) => onTracked(e.target.checked)} />
              </Row>
            ) : null}
          </div>
          <div className="set-head set-subhead">
            <h4>{t('What it gets')}</h4>
            <p className="help">{t('The files {agent} reads your rules from. Preview shows the exact text it sees.', { agent: name })}</p>
          </div>
          {a.targets.length ? (
            <ul className="set-card agent-targets">
              {groupTargets(a.targets).map((x) =>
                'rows' in x ? <TargetGroup key={`group:${x.name}`} agent={a.key} name={x.name} rows={x.rows} /> : <TargetRow key={`${x.path}:${x.pending}:${x.rules}`} agent={a.key} x={x} />,
              )}
            </ul>
          ) : (
            <p className="help">{a.rules ? t('Nothing yet: accept some rules and apply.') : t('Nothing: it does not get your rules.')}</p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The Agents page, a list beside the selected agent (like the Inbox): every agent JustLikeMe knows with a status
 * dot, and for the selected one what is wrong (with a fix), its two switches, the files it reads your rules from, and
 * J / K move through the list; on a narrow window list and agent take turns.
 */
/** The list last shown: opening Agents again shows it at once while it is asked afresh. */
let lastAgents: AgentInfo[] | null = null;
/** For tests: forget the list last shown. */
export const forgetAgents = () => void (lastAgents = null);

/** `cfg` may still be on its way: the agents are asked at the same time, and the page shows once both are here. */
export function AgentsSettings({ cfg, put, onOpenApply }: { cfg: Config | null; put: Put; onOpenApply?: () => void }) {
  const [agents, setAgentsState] = useState<AgentInfo[] | null>(lastAgents);
  const setAgents: typeof setAgentsState = (v) =>
    setAgentsState((prev) => (lastAgents = typeof v === 'function' ? v(prev) : v));
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(agentInUrl());
  const [showList, setShowList] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = (fresh = false) => api.get<AgentInfo[]>(`/api/agents${fresh ? '?fresh=1' : ''}`).then((xs) => (setAgents(xs), setError(null)), (e) => setError((e as Error).message));
  useEffect(() => {
    // The service answers from what it found last and looks again in the background; an "agents" event says when
    // something changed (signed in, installed), and the list is asked again then.
    void load();
    // Rules applied, accepted or edited elsewhere change what each agent gets.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = events((e) => {
      if (e.type !== 'agents' && e.type !== 'candidates' && e.type !== 'playbooks') return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 300);
    });
    return () => (off(), clearTimeout(timer));
  }, []);
  const current = agents?.find((a) => a.key === selected) ?? agents?.find((a) => a.key === cfg?.agent) ?? agents?.[0];
  /** On a narrow window list and agent take turns: the one shown starts at its top. */
  const toTop = () => {
    try {
      document.querySelector('.agents')?.scrollIntoView?.({ block: 'start' });
    } catch {
      /* not in a browser */
    }
  };
  const select = (key: string) => {
    setSelected(key);
    if (showList) toTop();
    setShowList(false);
    setAgentInUrl(key);
  };
  const change = async (key: ApplyAgent, patch: { learn?: boolean; rules?: boolean }) => {
    const before = agents?.find((x) => x.key === key);
    const set = (p: { learn?: boolean; rules?: boolean }) => setAgents((xs) => xs?.map((x) => (x.key === key ? { ...x, ...p } : x)) ?? xs);
    set(patch);
    const saved = await put({ agents: { [key]: patch } }, (c) => ({ ...c, agents: { ...c.agents, [key]: { ...c.agents?.[key], ...patch } } as Config['agents'] }));
    // Refused: the switch goes back (useConfig shows why). Saved: what the agent gets is asked again.
    if (!saved && before) set({ learn: before.learn, rules: before.rules });
    else if (saved) void load();
  };
  const fallback = async (v: 'keep' | 'own') => {
    const saved = await put({ agents: { opencode: { claudeFallback: v } } }, (c) => ({ ...c, agents: { ...c.agents, opencode: { ...c.agents?.opencode, claudeFallback: v } } as Config['agents'] }));
    if (saved) void load();
  };
  const fix = async (key: ApplyAgent, problem: AgentProblem['id'], f: string) => {
    setBusy(true);
    try {
      const updated = await api.post<AgentInfo>(`/api/agents/${key}/fix`, { problem, fix: f });
      if (updated && typeof updated === 'object' && 'key' in updated) setAgents((xs) => xs?.map((x) => (x.key === key ? updated : x)) ?? xs);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  /** Installed agents first, then the rest under "Not installed"; each group keeps its order. */
  const ordered = [...(agents ?? []).filter((a) => a.installed), ...(agents ?? []).filter((a) => !a.installed)];
  const onKey = (e: KeyboardEvent) => {
    if (!agents?.length || !current) return;
    const step = e.key === 'j' || e.key === 'ArrowDown' ? 1 : e.key === 'k' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = ordered.findIndex((a) => a.key === current.key);
    select(ordered[Math.max(0, Math.min(ordered.length - 1, i + step))].key);
  };
  if (error && !agents) return <p className="callout red" role="alert"><span>{error}</span></p>;
  if (!agents || !current || !cfg) return <Skeleton rows={4} label={t('Looking for your agents…')} />;
  return (
    <div className={`agents ${showList ? 'show-list' : 'show-detail'}`}>
      {error ? <p className="callout red agents-error" role="alert"><span>{error}</span></p> : null}
      <nav className="agents-list" aria-label={t('Your agents')} onKeyDown={onKey}>
        {ordered.map((a, i) => (
          <Fragment key={a.key}>
            {!a.installed && (i === 0 || ordered[i - 1].installed) ? <span className="agents-group">{t('Not installed')}</span> : null}
            <button type="button" data-name={nameOf(a)} data-status={statusOf(a)} title={dotLabel(a)} className={a.key === current.key ? 'on' : ''} aria-current={a.key === current.key ? 'true' : undefined} onClick={() => select(a.key)}>
              <span className={`dot ${statusOf(a)}`} aria-hidden="true" />
              <span className="agents-name">{nameOf(a)}</span>
              {a.installed && a.problems.length ? <span className="sr-only">{`, ${dotLabel(a)}`}</span> : null}
            </button>
          </Fragment>
        ))}
      </nav>
      <AgentDetail onOpenApply={onOpenApply} a={current} tracked={cfg.writeTrackedFiles} onTracked={(on) => void put({ writeTrackedFiles: on }, (c) => ({ ...c, writeTrackedFiles: on })).then(() => load())} busy={busy} onChange={(k, p) => void change(k, p)} onFix={(p, f) => void fix(current.key, p, f)} onFallback={(v) => void fallback(v)} onBack={() => (setShowList(true), toTop())} />
    </div>
  );
}
