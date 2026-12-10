import { useEffect, useState } from 'react';
import { api, events } from '../api';
import { StartingPlaybooks } from '../components/StartingPlaybooks';
import { CandidateCard } from '../components/CandidateCard';
import { ChangeList, type Change } from '../components/ChangeList';
import { Logo } from '../components/ui';
import { plural, tildify } from '../format';
import { list, t } from '../i18n';
import { AGENT_NAMES, APPLY_AGENTS, LEARNERS, REVIEW_BATCH, reviewOrder, type Agents, type ApplyAgent, type Candidate, type Config, type Learner, type Learning, type Status } from '../types';

/** Installed and not known to be signed out: learning can run through it. */
const usable = (a: Agents['claude'] | undefined) => !!a?.installed && !a.noCli && a.loggedIn !== false;
/** The agent learning should run through: the chosen one if it can, else the first that can. */
export function pickLearner(agents: Agents, chosen: Learner = 'claude'): Learner | null {
  if (usable(agents[chosen])) return chosen;
  return LEARNERS.find((k) => usable(agents[k])) ?? null;
}

export function AgentCheck({ agents }: { agents: Agents }) {
  const rows: [string, string, Agents['claude']][] = [
    // Gemini CLI only when it is here: most people learn through Claude Code or Codex.
    ...LEARNERS.flatMap((k): [string, string, Agents['claude']][] => {
      const s = agents[k];
      return s && (k !== 'gemini' || s.installed) ? [[k, AGENT_NAMES[k], s]] : [];
    }),
    // The GitHub CLI is looked for in the background: its row shows once the service knows.
    ...(agents.gh ? [['gh', t('GitHub CLI (optional, for your review comments)'), agents.gh] as [string, string, Agents['claude']]] : []),
  ];
  // One agent is enough, and the GitHub CLI is optional: a missing optional tool is grey, not red.
  const optional = (k: string) => k === 'gh' || LEARNERS.some((o) => o !== k && usable(agents[o]));
  return (
    <div>
      <ul className="checks">
        {rows.map(([k, name, s]) => (
          <li key={k} className={usable(s) ? 'ok' : optional(k) ? 'optional' : 'missing'}>
            <strong>{name}</strong> <span className="state">{usable(s) ? (s.version ? t('Ready, {version}', { version: s.version }) : t('Ready')) : s.installed && !s.noCli ? t('Needs sign-in') : optional(k) ? t('Not installed (optional)') : t('Not installed')}</span>
            {s.hint && !usable(s) ? <code>{s.hint}</code> : null}
            {s.warnings?.map((w) => (
              <span key={w.code} className="callout" role="alert">
                <span>{w.message} <span className="muted">{w.hint}</span></span>
              </span>
            ))}
          </li>
        ))}
      </ul>
      {!pickLearner(agents) ? (
        <p className="callout red">{t('JustLikeMe needs Claude Code, Codex or Gemini CLI installed and signed in — it uses one of them to read your history. Run one of the commands above, then check again.')}</p>
      ) : null}
    </div>
  );
}

export function ProjectPicker({ projects, onConfirm }: { projects: { path: string; sessions: number }[]; onConfirm: () => void }) {
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() ?? p;
  async function confirm() {
    setBusy(true);
    try {
      for (const p of off) await api.post('/api/exclusions', { kind: 'project', value: p, on: true });
      onConfirm();
    } catch (e) {
      // Leaving a project out is a privacy choice: never carry on as if it was saved.
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <p>{t('Choose which projects to learn from. Unchecked projects are left out and what was read from them is forgotten.')}</p>
      {/Mac/i.test(navigator.userAgent) ? <p className="muted">{t('macOS may ask whether JustLikeMe can open folders like Desktop or Documents. Click Allow so it can read the projects there.')}</p> : null}
      <ul className="plain picker">
        {projects.map((p) => (
          <li key={p.path}>
            <label className="inline">
              <input
                type="checkbox"
                checked={!off.has(p.path)}
                onChange={(e) => setOff((s) => {
                  const n = new Set(s);
                  if (e.target.checked) n.delete(p.path);
                  else n.add(p.path);
                  return n;
                })}
              />
              <strong>{name(p.path)}</strong> <span className="muted">{t('{path}, {n} sessions', { path: p.path, n: p.sessions })}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="actions">
        <button disabled={busy} onClick={confirm}>{t('Start learning')}</button>
        {error ? <span className="error" role="alert">{error}</span> : null}
      </div>
    </div>
  );
}

/** Before anything is sent: what leaves this computer, and where to see and limit what it costs. */
export function LearnNotice({ agent }: { agent: string }) {
  return (
    <p className="callout" role="note">
      <span>
        {t('Learning sends short excerpts of what you said to your {agent} account, with secrets redacted. Each run shows its token use under Activity, and the daily run limit is in Settings → Learning.', { agent })}
      </span>
    </p>
  );
}

const ranges = (): [string, string][] => [
  ['30d', t('Last 30 days')],
  ['90d', t('Last 90 days')],
  ['365d', t('Last year')],
];

type Step = 'agents' | 'range' | 'learn' | 'playbooks' | 'review' | 'use';

/**
 * Where onboarding opens. Learning is saved batch by batch, so after a quit or reload it picks up from the saved
 * progress instead of starting over: an unfinished run continues, a finished one goes to choosing playbooks.
 */
export function resumeStep(l: Learning | undefined): Step {
  if (!l || !l.total) return 'agents';
  if (l.running || (l.done > 0 && l.done < l.total)) return 'learn';
  return l.done >= l.total ? 'playbooks' : 'agents';
}

/** What applying writes for one agent, in a line: its files, then how many skills. */
function writesLine(changes: Change[]): string {
  const files = [...new Set(changes.filter((c) => !c.kind.startsWith('skill-') && !c.error).map((c) => tildify(c.target)))];
  const skills = changes.filter((c) => c.kind === 'skill-link').length;
  const parts = skills ? [...files, plural(skills, 'skill')] : files;
  return t('Writes {files}', { files: list(parts) });
}

/**
 * The last step: where the accepted rules go. Agent files are written only when the user clicks Finish, and can be
 * undone from Playbooks.
 */
function UseRules({ rules, plan, on, setOn }: {
  rules: number | null;
  plan: Change[] | null;
  on: Record<ApplyAgent, boolean>;
  setOn: (a: ApplyAgent, v: boolean) => void;
}) {
  const byAgent = (a: ApplyAgent) => (plan ?? []).filter((c) => c.agent === a);
  const agents = APPLY_AGENTS.filter((a) => byAgent(a).length);
  return (
    <>
      <p className="muted">
        {rules ? t('The {rules} you accepted will be used in:', { rules: plural(rules, 'rule') }) : t("You haven't accepted any rules yet. When you do, apply them to your agents from Playbooks.")}
      </p>
      {rules && plan && !agents.length ? <p className="muted">{t('Your agents already have the latest rules.')}</p> : null}
      {agents.length ? (
        <ul className="plain option-list">
          {agents.map((a) => (
            <li key={a}>
              <label className="inline">
                <input type="checkbox" checked={on[a]} onChange={(e) => setOn(a, e.target.checked)} /> <strong className="nowrap">{AGENT_NAMES[a]}</strong>{' '}
                <span className="muted">{writesLine(byAgent(a))}</span>
              </label>
              <details className="use-changes">
                <summary>{t('See changes')}</summary>
                <ChangeList changes={byAgent(a)} />
              </details>
            </li>
          ))}
        </ul>
      ) : null}
      {agents.length ? <p className="muted">{t('Files are written when you click Finish. Your own text in them is never changed, and you can undo it from Playbooks.')}</p> : null}
    </>
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function Onboarding({ agents, learner = 'claude', learning, onDone, recheck }: { agents: Agents; learner?: Learner; learning?: Learning; onDone: () => void; recheck: () => void }) {
  const [initial] = useState(() => resumeStep(learning));
  const [step, setStep] = useState<Step>(initial);
  const [since, setSince] = useState('90d');
  const [est, setEst] = useState<{ sessions: number; prompts: number; chars: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(learning?.done ? { done: learning.done, total: learning.total } : null);
  const [error, setError] = useState<string | null>(null);
  const [cands, setCands] = useState<Candidate[]>([]);
  const [projects, setProjects] = useState<{ path: string; sessions: number }[]>([]);
  const [rules, setRules] = useState<number | null>(null);
  const [plan, setPlan] = useState<Change[] | null>(null);
  const [on, setOnState] = useState<Record<ApplyAgent, boolean>>({ claude: true, codex: true, gemini: true, cursor: true, copilot: true, opencode: true, kilo: true, cline: true, antigravity: true });

  useEffect(
    () =>
      events((e) => {
        if (e.type === 'distill-progress') setProgress({ done: Number(e.done), total: Number(e.total) });
      }),
    [],
  );

  async function readHistory() {
    setBusy(true);
    setError(null);
    try {
      await api.put<Config>('/api/config', { scan: { since } });
      await api.post('/api/scan');
      setEst(await api.get(`/api/estimate?since=${since}`));
      const s = await api.get<{ projects: { project: string; sessions: number }[] }>('/api/sessions?limit=1');
      setProjects(s.projects.filter((p) => p.sessions > 0).map((p) => ({ path: p.project, sessions: p.sessions })).sort((a, b) => b.sessions - a.sessions));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function showReview() {
    const c = await api.get<{ pending: Candidate[] }>('/api/candidates');
    setCands(reviewOrder(c.pending).slice(0, REVIEW_BATCH));
    setStep('review');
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
      const r = await api.post<{ error?: string; busy?: boolean }>('/api/distill');
      if (r.busy) await waitForRun();
      if (r.error) setError(t('Stopped early: {error}. What was learned so far is kept; you can continue later from the inbox.', { error: r.error }));
      setStep('playbooks');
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

  /** Counts the accepted rules and works out what applying them would write. */
  async function showUse() {
    setStep('use');
    setError(null);
    try {
      const pbs = await api.get<{ rules: unknown[] }[]>('/api/playbooks');
      setRules(pbs.reduce((n, p) => n + p.rules.length, 0));
      setPlan(await api.get<Change[]>('/api/apply/plan'));
    } catch (e) {
      setPlan([]);
      setError((e as Error).message);
    }
  }

  /** Skips reviewing for good: "decide for me", then finishing onboarding decides the Inbox and applies (core). */
  async function decideForMe() {
    setBusy(true);
    setError(null);
    try {
      await api.put('/api/config', { review: 'auto' });
      await api.post('/api/onboarded');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true);
    setError(null);
    try {
      // Agent files are written only now, after the user has seen what changes.
      const agents = APPLY_AGENTS.filter((a) => on[a] && plan?.some((c) => c.agent === a && !c.error));
      if (agents.length) await api.post('/api/apply', { agents });
      await api.post('/api/onboarded');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const picked = pickLearner(agents, learner);
  const ready = !!picked;
  /** Learning runs through an agent that can: switch to one when the chosen one cannot (it was never picked by hand). */
  const goOn = async () => {
    if (picked && picked !== learner) {
      try {
        await api.put('/api/config', { agent: picked });
      } catch (e) {
        setError((e as Error).message);
        return;
      }
    }
    setStep('range');
  };
  const STEPS = ['agents', 'range', 'learn', 'playbooks', 'review', 'use'] as const;
  const LABELS = [t('Check your tools'), t('Choose what to read'), t('Learn'), t('Your playbooks'), t('Review'), t('Use your rules')];
  const at = STEPS.indexOf(step);
  // One sentence around the command, so the Chinese can put it where it reads naturally.
  return (
    <main className="onboarding">
      <div className="wordmark brand"><Logo size={26} /> JustLikeMe</div>
      <h1>{t('Teach your agents how you work')}</h1>
      <p className="lede">{t("JustLikeMe reads what you've said to your coding agents on this computer, and turns your repeated instructions into rules you approve. Nothing leaves this computer except short excerpts sent through your own Claude Code, Codex or Gemini CLI.")}</p>

      <ol className="steps" aria-label={t('Step {n} of {total}', { n: at + 1, total: STEPS.length })}>
        {STEPS.map((s, i) => <li key={s} className={i <= at ? 'done' : ''} />)}
      </ol>
      <p className="step-label">{t('Step {n} of {total}: {label}', { n: at + 1, total: STEPS.length, label: LABELS[at] })}</p>

      {step === 'agents' ? (
        <section>
          <h2>{t('Check your tools')}</h2>
          <AgentCheck agents={agents} />
          <div className="actions">
            <button disabled={!ready} onClick={() => void goOn()}>{t('Continue')}</button>
            <button className="ghost" onClick={recheck}>{t('Check again')}</button>
          </div>
        </section>
      ) : null}

      {step === 'range' ? (
        <section>
          <h2>{t('How far back should it read?')}</h2>
          <div className="choices" role="radiogroup" aria-label={t('History range')}>
            {ranges().map(([v, label]) => (
              <label key={v} className={since === v ? 'on' : ''}>
                <input type="radio" name="since" value={v} checked={since === v} onChange={() => (setSince(v), setEst(null))} /> {label}
              </label>
            ))}
          </div>
          {est ? (
            <p>
              {t('Found {prompts} things you said across {sessions} sessions (about {k}k characters). Learning from them uses your {agent} plan.', {
                prompts: est.prompts,
                sessions: est.sessions,
                k: Math.ceil(est.chars / 1000),
                agent: AGENT_NAMES[picked ?? learner],
              })}
            </p>
          ) : null}
          <LearnNotice agent={AGENT_NAMES[picked ?? learner]} />
          <div className="actions">
            {!est ? <button disabled={busy} onClick={readHistory}>{busy ? t('Reading…') : t('Read my history')}</button> : null}
          </div>
          {est ? <ProjectPicker projects={projects} onConfirm={learn} /> : null}
        </section>
      ) : null}

      {step === 'learn' ? (
        <section aria-live="polite">
          <h2>{t('Learning how you work')}</h2>
          {/* After the last message is read, similar rules are combined (more model calls, no per-message progress). */}
          {progress && progress.total > 0 && progress.done >= progress.total ? (
            <>
              <p>{t('Read all {total} messages. Combining similar rules…', { total: progress.total })}</p>
              <p className="muted">{t('This can take a few minutes.')}</p>
              <progress />
            </>
          ) : (
            <>
              <p>{progress ? t('Read {done} of {total} messages', { done: progress.done, total: progress.total }) : t('Starting…')}</p>
              <p className="muted">{t('Progress is saved as it goes. If JustLikeMe quits, it continues from here next time.')}</p>
              <progress max={progress?.total ?? 1} value={progress?.done ?? 0} />
            </>
          )}
        </section>
      ) : null}

      {step === 'playbooks' ? (
        <section>
          <h2>{t('Your playbooks')}</h2>
          <p className="muted">{t('Your rules are sorted into playbooks. Each one becomes a skill your agents load when their work matches. Keep the ones that fit how you work.')}</p>
          <StartingPlaybooks onDone={showReview} />
        </section>
      ) : null}

      {step === 'review' ? (
        <section>
          <h2>{t('Is this you?')}</h2>
          <p className="muted">{t("Accept what's true, edit what's close, reject the rest. Only accepted rules are ever used. The rest wait in your inbox.")}</p>
          {cands.length === 0 ? <p>{t('No rules found yet — try a longer range later from Settings.')}</p> : cands.map((c) => <CandidateCard key={c.id} c={c} onChanged={() => setCands((x) => x.filter((y) => y.id !== c.id))} />)}
          <div className="actions">
            <button disabled={busy} onClick={() => void showUse()}>{t('Continue')}</button>
            <button className="ghost" disabled={busy} onClick={() => void decideForMe()}>{t('Decide for me instead')}</button>
          </div>
          <p className="muted">{t("Rather not review? After each learning run JustLikeMe accepts what it learns, rewords rules your agents don't follow, and writes them for every agent it found on this computer; only contradictions wait for you. Change it any time in Settings → Learning.")}</p>
        </section>
      ) : null}

      {step === 'use' ? (
        <section>
          <h2>{t('Put your rules to use')}</h2>
          <UseRules rules={rules} plan={plan} on={on} setOn={(a, v) => setOnState((o) => ({ ...o, [a]: v }))} />
          <div className="actions">
            <button disabled={busy || plan === null} onClick={finish}>{busy ? t('Applying…') : t('Finish')}</button>
          </div>
        </section>
      ) : null}

      {error ? <p className="error" role="status">{error}</p> : null}
    </main>
  );
}
