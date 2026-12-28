import { useEffect, useRef, useState } from 'react';
import { api, events } from '../api';
import { StartingPlaybooks } from '../components/StartingPlaybooks';
import { Logo } from '../components/ui';
import { t } from '../i18n';
import { AGENT_NAMES, baseName, LEARNERS, type Agents, type Config, type Learner, type Learning, type RunProblem, type Status } from '../types';

/** Installed and not known to be signed out: learning can run through it. */
const usable = (a: Agents['claude'] | undefined) => !!a?.installed && !a.noCli && a.loggedIn !== false;
/** The agent learning should run through: the chosen one if it can, else the first that can. */
export function pickLearner(agents: Agents, chosen: Learner = 'claude'): Learner | null {
  if (usable(agents[chosen])) return chosen;
  return LEARNERS.find((k) => usable(agents[k])) ?? null;
}

/** The agent learning will run through, or, when none can, how to get one. */
export function AgentCheck({ agents, learner }: { agents: Agents; learner?: Learner }) {
  const picked = pickLearner(agents, learner);
  // Gemini CLI only when it is here: most people learn through Claude Code or Codex.
  const shown = picked ? [picked] : LEARNERS.filter((k) => k !== 'gemini' || agents[k]?.installed);
  return (
    <div>
      <ul className="checks">
        {shown.map((k) => {
          const s = agents[k] ?? { installed: false };
          return (
            <li key={k} className={usable(s) ? 'ok' : 'missing'}>
              <strong>{AGENT_NAMES[k]}</strong> <span className="state">{usable(s) ? (s.version ? t('Ready, {version}', { version: s.version }) : t('Ready')) : s.installed && !s.noCli ? t('Needs sign-in') : t('Not installed')}</span>
              {s.hint && !usable(s) ? <code>{s.hint}</code> : null}
              {s.warnings?.map((w) => (
                <span key={w.code} className="callout" role="alert">
                  <span>{w.message} <span className="muted">{w.hint}</span></span>
                </span>
              ))}
            </li>
          );
        })}
      </ul>
      {!picked ? (
        <p className="callout red">{t('JustLikeMe needs Claude Code, Codex or Gemini CLI installed and signed in — it uses one of them to read your history. Run one of the commands above, then check again.')}</p>
      ) : null}
    </div>
  );
}

/** Every project is learned from unless unticked here; folded, since most people keep them all. */
function ProjectPicker({ projects, off, onToggle }: { projects: { path: string; sessions: number }[]; off: Set<string>; onToggle: (path: string, on: boolean) => void }) {
  return (
    <details className="project-choice">
      <summary>{t('Projects to learn from: {n} of {total}', { n: projects.filter((p) => !off.has(p.path)).length, total: projects.length })}</summary>
      <p className="muted">{t('Choose which projects to learn from. Unchecked projects are left out and what was read from them is forgotten.')}</p>
      <ul className="plain picker">
        {projects.map((p) => (
          <li key={p.path}>
            <label className="inline">
              <input type="checkbox" checked={!off.has(p.path)} onChange={(e) => onToggle(p.path, e.target.checked)} />
              <strong>{baseName(p.path)}</strong> <span className="muted">{p.sessions ? t('{path}, {n} sessions', { path: p.path, n: p.sessions }) : p.path}</span>
            </label>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Before anything is sent (the page's first lines say what is): that secrets are not, and where to see and limit what it costs. */
export function LearnNotice() {
  return (
    <p className="callout plain" role="note">
      <span>
        {t('Secrets are taken out before anything is sent. Each run shows its token use under Activity, and you can set a monthly budget in Settings → Learning.')}
      </span>
    </p>
  );
}

const ranges = (): [string, string][] => [
  ['30d', t('Last 30 days')],
  ['90d', t('Last 90 days')],
  ['365d', t('Last year')],
];

type Step = 'setup' | 'learn' | 'playbooks';

/**
 * Where onboarding opens. Learning is saved batch by batch, so after a quit or reload it picks up from the saved
 * progress instead of starting over: an unfinished run continues, a finished one goes to choosing playbooks.
 */
export function resumeStep(l: Learning | undefined): Step {
  if (!l || !l.total) return 'setup';
  if (l.running || (l.done > 0 && l.done < l.total)) return 'learn';
  return l.done >= l.total ? 'playbooks' : 'setup';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function Onboarding({ agents, learner = 'claude', learning, onDone, recheck }: { agents: Agents; learner?: Learner; learning?: Learning; onDone: () => unknown; recheck: () => void }) {
  const [initial] = useState(() => resumeStep(learning));
  const [step, setStep] = useState<Step>(initial);
  const [since, setSince] = useState('90d');
  const [est, setEst] = useState<{ sessions: number; prompts: number; chars: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(learning?.done ? { done: learning.done, total: learning.total } : null);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<{ path: string; sessions: number }[]>([]);
  /** Projects unticked: left out when learning starts. */
  const [off, setOff] = useState<Set<string>>(new Set());
  /** What the service leaves out now, and the projects ticked or unticked here: only what differs is saved. */
  const leftOut = useRef(new Set<string>());
  const touched = useRef(new Set<string>());
  const reading = useRef(false);

  useEffect(
    () =>
      events((e) => {
        if (e.type === 'distill-progress') setProgress({ done: Number(e.done), total: Number(e.total) });
      }),
    [],
  );

  /** Reads the history on this computer: as far back as `range`, saved first, or as the settings say. */
  async function readHistory(range?: string) {
    if (reading.current) return;
    reading.current = true;
    setBusy(true);
    setError(null);
    setEst(null);
    try {
      if (range) {
        setSince(range);
        await api.put('/api/config', { scan: { since: range } });
      } else setSince((await api.get<Config>('/api/config')).scan.since);
      await api.post('/api/scan');
      const found = await api.get<NonNullable<typeof est>>('/api/estimate');
      const s = await api.get<{ projects: { project: string; sessions: number; leftOut?: boolean }[] }>('/api/sessions?limit=1');
      // One left out may have no session to show any more (what it said is forgotten): still listed, to add it back.
      const list = s.projects.filter((p) => p.sessions > 0 || p.leftOut);
      setProjects(list.map((p) => ({ path: p.project, sessions: p.sessions })).sort((a, b) => b.sessions - a.sessions));
      // Left out already (setup reopened): unticked, and what was unticked here stays so.
      for (const p of list) if (p.leftOut) leftOut.current.add(p.project);
      setOff((o) => new Set([...o, ...list.filter((p) => p.leftOut && !touched.current.has(p.project)).map((p) => p.project)]));
      setEst(found);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      reading.current = false;
      setBusy(false);
    }
  }

  /** A run already in progress (started before a reload): follow it until it ends. */
  async function waitForRun() {
    for (;;) {
      const s = await api.get<Status>('/api/status');
      if (s.learning) setProgress({ done: s.learning.done, total: s.learning.total });
      if (!s.learning?.running) return;
      await sleep(1500);
    }
  }

  async function learn() {
    setStep('learn');
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ error?: string; problem?: RunProblem; busy?: boolean }>('/api/distill');
      if (r.busy) await waitForRun();
      // Stopped early: say so here, where it can be tried again, rather than offer playbooks with little found.
      if (r.error) setError(t('Stopped early: {error}. What was learned so far is kept, and JustLikeMe learns the rest later on its own.', { error: r.problem?.message ?? r.error }) + (r.problem?.next ? ` ${t(r.problem.next)}` : ''));
      else setStep('playbooks');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Reopened mid-way: continue the saved run, or load what it found.
  useEffect(() => {
    if (initial === 'learn') void learn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Setup ends with the playbooks: the app opens on the Inbox, where the suggestions are reviewed. */
  async function finish() {
    await api.post('/api/onboarded');
    await onDone();
  }

  const picked = pickLearner(agents, learner);
  const ready = !!picked;
  // Read (on this computer only) as soon as an agent can learn from it; another range reads again.
  useEffect(() => {
    if (step === 'setup' && ready) void readHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, ready]);

  /** Saves the choices, then learns. */
  async function start() {
    setBusy(true);
    setError(null);
    try {
      // Learning runs through an agent that can: switch to one when the chosen one cannot (it was never picked by hand).
      if (picked && picked !== learner) await api.put('/api/config', { agent: picked });
      const set = async (value: string, on: boolean) => {
        await api.post('/api/exclusions', { kind: 'project', value, on });
        if (on) leftOut.current.add(value);
        else leftOut.current.delete(value);
      };
      for (const p of off) if (!leftOut.current.has(p)) await set(p, true);
      for (const p of [...leftOut.current]) if (!off.has(p)) await set(p, false);
    } catch (e) {
      // Leaving a project out is a privacy choice: never carry on as if it was saved.
      setError((e as Error).message);
      setBusy(false);
      return;
    }
    await learn();
  }
  const toggle = (path: string, on: boolean) => {
    touched.current.add(path);
    setOff((o) => {
      const n = new Set(o);
      if (on) n.delete(path);
      else n.add(path);
      return n;
    });
  };
  const STEPS = ['setup', 'learn', 'playbooks'] as const;
  const at = STEPS.indexOf(step);
  return (
    <main className="onboarding">
      <div className="wordmark brand"><Logo size={26} /> JustLikeMe</div>
      <h1>{t('Teach your agents how you work')}</h1>
      <p className="lede">{t("JustLikeMe reads what you've said to your coding agents on this computer, and turns your repeated instructions into rules you approve. Nothing leaves this computer except short excerpts sent through your own Claude Code, Codex or Gemini CLI.")}</p>

      <ol className="steps" aria-hidden="true">
        {STEPS.map((s, i) => <li key={s} className={i <= at ? 'done' : ''} />)}
      </ol>
      <p className="step-label">{t('Step {n} of {total}', { n: at + 1, total: STEPS.length })}</p>

      {step === 'setup' && !picked ? (
        <section>
          <h2>{t('Check your tools')}</h2>
          <AgentCheck agents={agents} learner={learner} />
          <div className="actions">
            <button onClick={recheck}>{t('Check again')}</button>
          </div>
        </section>
      ) : null}

      {step === 'setup' && picked ? (
        <section>
          <h2>{t('How far back should it read?')}</h2>
          <div className="choices" role="radiogroup" aria-label={t('History range')}>
            {ranges().map(([v, label]) => (
              <label key={v} className={since === v ? 'on' : ''}>
                <input type="radio" name="since" value={v} checked={since === v} disabled={busy} onChange={() => void readHistory(v)} /> {label}
              </label>
            ))}
          </div>
          <div className="found" aria-live="polite">
            {est ? (
              <>
                <p>
                  {t('Found {prompts} things you said across {sessions} sessions (about {k}k characters). Learning from them uses your {agent} plan.', {
                    prompts: est.prompts,
                    sessions: est.sessions,
                    k: Math.ceil(est.chars / 1000),
                    agent: AGENT_NAMES[picked],
                  })}
                </p>
                {projects.length ? <ProjectPicker projects={projects} off={off} onToggle={toggle} /> : null}
              </>
            ) : busy ? (
              <>
                <p>{t('Reading…')}</p>
                {/Mac/i.test(navigator.userAgent) ? <p className="muted">{t('macOS may ask whether JustLikeMe can open folders like Desktop or Documents. Click Allow so it can read the projects there.')}</p> : null}
                <progress aria-label={t('Reading…')} />
              </>
            ) : null}
          </div>
          {/* Ready is said by the notice naming it; only a warning (it would bill an API key) needs the card. */}
          {agents[picked]?.warnings?.length ? <AgentCheck agents={agents} learner={learner} /> : null}
          <LearnNotice />
          <div className="actions">
            {!est && !busy && error ? <button onClick={() => void readHistory(since)}>{t('Try again')}</button> : <button disabled={busy || !est} onClick={() => void start()}>{t('Start learning')}</button>}
          </div>
        </section>
      ) : null}

      {step === 'learn' ? (
        <section aria-live="polite">
          <h2>{t('Learning how you work')}</h2>
          {/* After the last message is read, similar rules are combined (more model calls, no per-message progress). */}
          {error && !busy ? null : progress && progress.total > 0 && progress.done >= progress.total ? (
            <>
              <p>{t('Read all {total} messages. Combining similar rules…', { total: progress.total })}</p>
              <p className="muted">{t('This can take a few minutes.')}</p>
              <progress aria-label={t('Learning how you work')} />
            </>
          ) : (
            <>
              <p>{progress ? t('Read {done} of {total} messages', { done: progress.done, total: progress.total }) : t('Starting…')}</p>
              <p className="muted">{t('Progress is saved as it goes. If JustLikeMe quits, it continues from here next time.')}</p>
              <progress aria-label={t('Learning how you work')} max={progress?.total ?? 1} value={progress?.done ?? 0} />
            </>
          )}
          {error && !busy ? (
            <>
              <p className="error">{error}</p>
              <div className="actions">
                <button onClick={() => void learn()}>{t('Try again')}</button>
                <button className="ghost" onClick={() => (setError(null), setStep('playbooks'))}>{t('Continue')}</button>
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      {step === 'playbooks' ? (
        <section>
          <h2>{t('Your playbooks')}</h2>
          <p className="muted">{t('Your rules are sorted into playbooks. Each one becomes a skill your agents load when their work matches. Keep the ones that fit how you work.')}</p>
          <StartingPlaybooks onDone={finish} />
        </section>
      ) : null}

      {error && step !== 'learn' ? <p className="error" role="status">{error}</p> : null}
    </main>
  );
}
