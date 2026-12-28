import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { useReload } from '../hooks/useReload';
import { SearchBox } from '../components/SearchBox';
import { Drawer, Empty, Icon, InlineError, LoadError, PageHead, ProblemText, Segmented, Skeleton } from '../components/ui';
import { UsageSummary, tokens } from '../components/Usage';
import { byDay, dayLabel, decidedSummary, plural, soon } from '../format';
import { locale, t } from '../i18n';
import { AGENT_NAMES, noteProjectScopes, type DomainId, type Learned, type LearnedNow, type LearnedRule, type Learner, type RunRecord, type Status } from '../types';
import { JobLine, describeCron, learnNow, learnOn, limitNote } from '../components/settings';
import { RuleHead } from '../components/RuleHealthCard';
import { Marked } from './Sessions';

/** A run's name: Learning, Decided for you, or the task name as it is for runs of features JustLikeMe no longer has. */
const runName = (r: RunRecord) => (r.task === 'learn' ? t('Learning') : r.task === AUTO ? t('Decided for you') : r.task === TRY ? t('Tried a prompt') : r.task === COMPARE ? t('Compared your rules') : r.task);

/**
 * A learning run's result in words: what it read, from its "scan: …" line, and what it learned (runs from before that
 * was kept: from their "distill: …" line). Null when it says neither.
 */
function learned(r: RunRecord): string | null {
  const output = r.output ?? '';
  const scan = output.match(/scan: (\d+) new sessions?, (\d+) review comments?/);
  const more = r.learned?.more.length ?? 0;
  // New rules are the news; more evidence is said only when it is all there was (the panel lists both).
  const say = (rules: number) => (rules ? t('{rules} for your inbox', { rules: plural(rules, 'new rule') }) : more ? t('more evidence for {rules}', { rules: plural(more, 'rule') }) : t('no new rules'));
  const alone = (s: string) => s.charAt(0).toLocaleUpperCase(locale()) + s.slice(1);
  // Learning started from the app reads nothing itself, so its log has no "scan" line.
  if (!scan) return r.learned ? alone(say(r.learned.new.length)) : null;
  const sessions = Number(scan[1]);
  const comments = Number(scan[2]);
  const rules = r.learned?.new.length ?? Number(output.match(/distill: (\d+) candidates/)?.[1] ?? 0);
  const read = sessions || comments
    ? t('Read {what}', { what: [sessions ? plural(sessions, 'new session') : '', comments ? plural(comments, 'review comment') : ''].filter(Boolean).join(t(' and ')) })
    : t('Nothing new to read');
  if (/distill skipped/.test(output)) return read;
  const found = say(rules);
  // Rules can come from what an earlier run read; then there is nothing to say about reading.
  if (!sessions && !comments) return rules || more ? alone(found) : t('Nothing new to read');
  return `${read} · ${found}`;
}

/**
 * What did not go well in a learning run that still finished, from its log (core learnedRecord and learn): each step
 * that stopped is tried again: messages and comments by the next run, the rest by a later one, as after two failures it
 * rests up to a day. Why it stopped is in the log.
 */
function problems(r: RunRecord): string[] {
  const o = r.task === LEARN ? (r.output ?? '') : '';
  const aside = Number(o.match(/^(\d+) messages set aside/m)?.[1] ?? 0);
  return [
    /^stopped: this month's learning budget/m.test(o) ? t("Stopped at this month's learning budget.") : '',
    /^scan: .*review comments.* \(.+\)$/m.test(o) ? t("Couldn't read GitHub review comments. The next run tries again.") : '',
    /^batches skipped:/m.test(o) ? t("Some messages couldn't be read. The next run tries again.") : '',
    aside ? t('{messages} set aside after failing twice.', { messages: plural(aside, 'message') }) : '',
    /^dedupe skipped:/m.test(o) ? t("Combining similar rules didn't finish. A later run tries again.") : '',
    /^playbook suggestions skipped:/m.test(o) ? t("Looking for new playbooks didn't finish. A later run tries again.") : '',
    /^firmer wording skipped:/m.test(o) ? t("Firmer wording for rules not followed didn't finish. A later run tries again.") : '',
    /^comparing rules skipped:/m.test(o) ? t("Comparing your rules didn't finish. A later run tries again.") : '',
  ].filter(Boolean);
}

/** What a learning run, or a "decide for me" pass, did in a few words: its result, else the first line of its log. */
function subject(r: RunRecord): string | null {
  const first = r.output?.split('\n')[0].trim() || null;
  if (r.task === AUTO) return decidedSummary(r.output) ?? first;
  if (r.task === COMPARE) {
    const m = r.output?.match(/^(\d+) to merge, (\d+) contradictions/);
    if (!m) return null;
    return [Number(m[1]) ? plural(Number(m[1]), 'possible merge') : '', Number(m[2]) ? plural(Number(m[2]), 'contradiction') : ''].filter(Boolean).join(' · ') || t('No repeats or contradictions');
  }
  return r.task === 'learn' && r.output ? (learned(r) ?? first) : null;
}

/** How long a run took: "45 s", "3 min", "1 h 5 min". */
function took(r: RunRecord): string {
  if (!r.endedAt) return '';
  const s = Math.max(0, Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000));
  if (s < 60) return t('{n} s', { n: s });
  const m = Math.round(s / 60);
  return m < 60 ? t('{n} min', { n: m }) : t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 });
}

/** The scheduled job Activity shows: learning (reading sessions is local and free, so it is not listed). */
const LEARN = 'learn';
/** "Decide for me" passes (core autoResolve). */
const AUTO = 'auto-review';
/** Settings → Prompts, Try on recent messages (core tryReading). */
const TRY = 'try-prompt';
const COMPARE = 'compare-rules';

/**
 * When learning runs next, in one line. The schedule opens with its next and last run and Run now; when it runs is in
 * Settings → Learning.
 */
function ComingUp({ job, refreshStatus, onOpenSettings }: { job?: Status['jobs'][number]; refreshStatus: () => void; onOpenSettings?: () => void }) {
  const [open, setOpen] = useState(false);
  const name = t('Learning');
  const on = !!job && learnOn(job);
  const limit = limitNote(job);
  const line = job?.running ? t('{name} is running', { name }) : limit ?? (on && job.next ? t('Next: {name} {when}', { name, when: soon(job.next) }) : null);
  return (
    <section className="coming-up" aria-label={t('Coming up')}>
      <div className="coming-head">
        <p className="coming-line">
          {job?.running ? <span className="dot live" aria-hidden="true" /> : null}
          {line ?? <span className="muted">{t('Nothing scheduled.')}</span>}
        </p>
        <button className="link quiet-link" aria-expanded={open} aria-controls="all-schedules" onClick={() => setOpen((x) => !x)}>
          {open ? t('Hide schedule') : t('Schedule')}
        </button>
      </div>
      {open ? (
        <div className="list" id="all-schedules">
          <div className="coming-row" role="group" aria-label={name}>
            <span className="coming-name">
              <strong>{name}</strong> {!on ? <span className="pill">{t('Off')}</span> : limit ? <span className="pill amber">{t('Paused')}</span> : <span className="faint">{describeCron(job.cron)}</span>}
            </span>
            <JobLine job={job} onRun={() => learnNow(job, refreshStatus)} />
            <button className="quiet sm" onClick={onOpenSettings}>{t('Settings')}</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** Opens an Inbox item by its suggestion's id, or a playbook. */
interface Openers {
  onOpenInbox?: (id: string) => void;
  onOpenPlaybook?: (domain: DomainId) => void;
}

/** What became of something a run learned; a link while it waits in the Inbox, and to the playbook once accepted. */
function NowState({ id, now, onOpenInbox, onOpenPlaybook }: { id: string; now?: LearnedNow } & Openers) {
  if (!now) return null;
  const { state, domain } = now;
  if (state === 'inbox' || state === 'waiting')
    return <button className="link sm push" onClick={() => onOpenInbox?.(id)}>{state === 'inbox' ? t('In your Inbox') : t('Waiting for more evidence')}</button>;
  if (state === 'accepted' && domain) return <button className="link sm push" onClick={() => onOpenPlaybook?.(domain)}>{t('Accepted')}</button>;
  const label = { accepted: t('Accepted'), rejected: t('Rejected'), skipped: t('Skipped'), cleared: t('Cleared from the Inbox'), combined: t('Combined into another rule'), deleted: t('Deleted'), gone: t('Merged or removed') }[state];
  return <span className="faint push">{label}</span>;
}

/** One part of what a run learned, under its title and count. */
function Part<T extends { id: string }>({ title, items, children }: { title: string; items: T[] | undefined; children: (x: T) => ReactNode }) {
  if (!items?.length) return null;
  return (
    <section className="run-rules" aria-label={title}>
      <h3>{title} <span className="faint">{items.length}</span></h3>
      <ul className="plain list">{items.map((x) => <li key={x.id}>{children(x)}</li>)}</ul>
    </section>
  );
}

/** What a learning run learned, in full: what needs a decision first, then its rules. */
function LearnedParts({ learned: l, now, ...open }: { learned: Learned; now?: Record<string, LearnedNow> } & Openers) {
  const state = (id: string) => <NowState id={id} now={now?.[id]} {...open} />;
  const rule = (x: LearnedRule) => (
    <>
      <RuleHead r={x}>{state(x.id)}</RuleHead>
      <p>{x.text}</p>
    </>
  );
  return (
    <>
      <Part title={t('Contradictions')} items={l.clashes}>
        {(x) => (
          <>
            <div className="entry-meta"><span>{t('These two disagree')}</span>{state(x.id)}</div>
            <p>{x.text}</p>
            <p>{x.against}</p>
          </>
        )}
      </Part>
      <Part title={t('Suggested playbooks')} items={l.playbooks}>
        {(x) => <div className="entry-meta run-playbook"><span>{x.title}</span>{state(x.id)}</div>}
      </Part>
      <Part title={t('New rules')} items={l.new}>{rule}</Part>
      <Part title={t('More evidence found')} items={l.more}>{rule}</Part>
    </>
  );
}

/** A run opened: what it worked on, with which agent and rules, and what went wrong. */
function RunDetail({ r, ...open }: { r: RunRecord } & Openers) {
  const result = r.task === LEARN ? learned(r) : null;
  const wrong = problems(r);
  // Decisions made since the run are looked up as it opens; without them (a failed request) the rules still show.
  const [now, setNow] = useState<RunRecord['now']>();
  useEffect(() => {
    if (!r.learned) return;
    let on = true;
    api.get<RunRecord>(`/api/runs/${encodeURIComponent(r.id)}`).then((x) => on && setNow(x.now), () => {});
    return () => void (on = false);
  }, [r.id, r.learned]);
  return (
    <div className="run-detail">
      {result ? <p className="run-learned">{result}</p> : null}
      {wrong.length ? <div className="callout run-problems">{wrong.map((x) => <p key={x}>{x}</p>)}</div> : null}
      {r.learned ? <LearnedParts learned={r.learned} now={now} {...open} /> : null}
      <dl className="run-facts">
        {r.agent ? (
          <>
            <dt>{t('Agent')}</dt>
            <dd>{AGENT_NAMES[r.agent as Learner] ?? r.agent}</dd>
          </>
        ) : null}
        {r.task === 'learn' ? (
          <>
            <dt>{t('Started by')}</dt>
            <dd>{r.manual ? t('You') : t('On schedule')}</dd>
          </>
        ) : null}
      </dl>
      {r.status === 'failed' && r.error ? <InlineError><ProblemText problem={r.problem} error={r.error} /></InlineError> : null}
      {r.modelUsage?.calls ? <UsageSummary usage={r.modelUsage} open cost={false} /> : null}
      {result && r.output ? (
        <>
          <details className="run-log">
            <summary>{t('Log')}</summary>
            <pre className="output">{r.output}</pre>
          </details>
        </>
      ) : r.output ? (
        <pre className="output">{r.output}</pre>
      ) : null}
    </div>
  );
}

interface Summary {
  runs: number;
  failed: number;
  quiet: number;
  /** Input + output tokens the runs used. */
  tokens: number;
  /** New rules found, by local day (YYYY-MM-DD). */
  found?: Record<string, number>;
}

interface Filters {
  failed: boolean;
  /** Words to find in what a run worked on and said. */
  q: string;
}

/** New rules found on each of the last 7 days, as columns with their counts; nothing when none were found. */
function FoundByDay({ found }: { found: Record<string, number> }) {
  const now = new Date();
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + i);
    const key = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-');
    return { key, n: found[key] ?? 0, name: d.toLocaleDateString(locale(), { weekday: 'short' }), full: dayLabel(d.toISOString()) };
  });
  const max = Math.max(...days.map((d) => d.n));
  if (!max) return null;
  return (
    <figure className="found-days" aria-labelledby="found-days">
      <figcaption id="found-days">{t('New rules found')}</figcaption>
      <ol className="plain">
        {days.map((d) => (
          <li key={d.key} title={`${d.full}: ${plural(d.n, 'new rule')}`}>
            <span className="found-n">{d.n || ''}</span>
            <i style={{ height: `${(d.n / max) * 3}rem` }} aria-hidden="true" />
            <span className="found-day">{d.name}</span>
            <span className="sr-only">{plural(d.n, 'new rule')}</span>
          </li>
        ))}
      </ol>
    </figure>
  );
}

const PAGE = 50;
const NO_FILTERS: Filters = { failed: false, q: '' };

/** A run's icon: a book for learning, a check for "decide for me", a spark for runs of features JustLikeMe no longer has. */
const iconFor = (task: string) => (task === LEARN ? 'book' : task === AUTO ? 'check' : 'spark');

const runsQuery = (f: Filters, before?: string) => {
  const p = new URLSearchParams({ limit: String(PAGE) });
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.failed) p.set('failed', '1');
  // Learning checks that found nothing to learn are left out: Learning's last run under Schedule shows it runs.
  p.set('quiet', '0');
  if (before) p.set('before', before);
  return `/api/runs?${p}`;
};

/** Input + output tokens a run used: from its model calls, else what its agent reported. */
const runTokens = (r: RunRecord) => {
  const u = r.modelUsage?.calls ? r.modelUsage : r.usage;
  return (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0);
};

/** The tokens a run used, or No tokens for a finished run that never called the model. */
function usage(r: RunRecord): ReactNode {
  const n = runTokens(r);
  if (n) return t('{n} tokens', { n: tokens(n) });
  if (r.status === 'running') return '';
  return <span className="faint" title={t('This run did not call the model.')}>{t('No tokens')}</span>;
}

function StatusPill({ r }: { r: RunRecord }) {
  if (r.status === 'failed') return <span className="pill red">{t('Failed')}</span>;
  if (r.status === 'running') return <span className="pill"><span className="dot live" />{t('Running')}</span>;
  if (r.status === 'paused') return <span className="pill amber">{t('Paused')}</span>;
  return null;
}

/** Rules a run's row shows; the rest are in its panel. */
const ROW_RULES = 3;

/** One run in the timeline: when, what, what it worked on, how long and how many tokens it used; search words marked. */
function RunRow({ r, icon, terms, onOpen }: { r: RunRecord; icon: string; terms: string[]; onOpen: () => void }) {
  const what = subject(r);
  // What it learned: the new rules, or with none the ones it found more evidence for.
  const rules = (r.learned?.new.length ? r.learned.new : r.learned?.more) ?? [];
  const wrong = r.status === 'failed' ? [] : problems(r);
  const time = new Date(r.startedAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  return (
    <li className={`arow ${r.status === 'failed' ? 'failed' : ''}`}>
      <time className="arow-time" dateTime={r.startedAt} title={new Date(r.startedAt).toLocaleString(locale())}>{time}</time>
      <button className="arow-open" onClick={onOpen}>
        <span className="arow-name"><span className="arow-icon"><Icon name={icon} size={14} /></span><Marked text={runName(r)} terms={terms} /> <StatusPill r={r} /></span>
        {r.status === 'failed' && r.error ? <span className="arow-error"><ProblemText problem={r.problem} error={r.error} mark={(x) => <Marked text={x} terms={terms} />} /></span> : what ? <span className="arow-subject"><Marked text={what} terms={terms} /></span> : null}
        {wrong.map((x) => <span key={x} className="arow-subject arow-problem">{x}</span>)}
        {rules.slice(0, ROW_RULES).map((x) => <span key={x.id} className="arow-rule"><Marked text={x.text} terms={terms} /></span>)}
        {rules.length > ROW_RULES ? <span className="arow-rule more">{t('{n} more', { n: rules.length - ROW_RULES })}</span> : null}
      </button>
      <span className="arow-side">
        {took(r) ? <span>{took(r)}</span> : null}
        <span className="arow-tokens">{usage(r)}</span>
      </span>
    </li>
  );
}

const noop = () => {};

export function Runs({ onOpenSettings, status = null, refreshStatus = noop, ...open }: { onOpenSettings?: () => void; status?: Status | null; refreshStatus?: () => void } & Openers = {}) {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [more, setMore] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  /** The run opened, kept as it was: a reload may no longer list it. */
  const [openRun, setOpen] = useState<RunRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const shown = useRef(runs);
  shown.current = runs;

  /** `keep`: looking again at the same list, so older pages loaded under the newest one stay. */
  const load = useCallback(async (f: Filters, keep = false) => {
    const n = ++seq.current;
    try {
      const [list, sum] = await Promise.all([api.get<RunRecord[]>(runsQuery(f)), api.get<Summary>('/api/activity')]);
      if (n !== seq.current) return;
      const last = list.at(-1);
      const older = keep && last && list.length === PAGE ? (shown.current ?? []).filter((r) => r.startedAt < last.startedAt && !list.some((x) => x.id === r.id)) : [];
      setRuns([...list, ...older]);
      if (!older.length) setMore(list.length === PAGE);
      setSummary(sum);
      setError(null);
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load(filters);
  }, [filters, load]);

  // While something runs, check back until it ends.
  const running = runs?.some((r) => r.status === 'running') ?? false;
  useEffect(() => {
    if (!running) return;
    const h = setInterval(() => void load(filters, true), 5000);
    return () => clearInterval(h);
  }, [running, filters, load]);

  // A run that starts or ends elsewhere (the schedule, another window) shows in the status first.
  const job = status?.jobs.find((j) => j.name === LEARN);
  const jobAt = job ? `${job.running} ${job.lastRunAt}` : null;
  const seenAt = useRef(jobAt);
  useEffect(() => {
    if (jobAt === null || jobAt === seenAt.current) return;
    // The first status to arrive says nothing new.
    const first = seenAt.current === null;
    seenAt.current = jobAt;
    if (!first) void load(filters, true);
  }, [jobAt, filters, load]);
  useReload('', () => load(filters, true));

  const older = async () => {
    if (!runs?.length) return;
    const n = seq.current;
    try {
      const next = await api.get<RunRecord[]>(runsQuery(filters, runs.at(-1)!.startedAt));
      if (n !== seq.current) return;
      setRuns([...runs, ...next.filter((x) => !runs.some((y) => y.id === x.id))]);
      setMore(next.length === PAGE);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const clearAll = () => setFilters(NO_FILTERS);
  const groups = useMemo(() => byDay(runs ?? [], (r) => r.startedAt), [runs]);
  const terms = useMemo(() => filters.q.trim().split(/\s+/).filter(Boolean), [filters.q]);
  noteProjectScopes(runs?.flatMap((r) => [...(r.learned?.new ?? []), ...(r.learned?.more ?? [])].map((x) => x.scope)) ?? []);
  const opened = openRun && (runs?.find((r) => r.id === openRun.id) ?? openRun);
  const filtered = filters.failed || filters.q.trim() !== '';

  return (
    <main className="page wide">
      <PageHead title={t('Activity')} sub={t('Everything JustLikeMe did with your agent, and what runs next.')} />
      <ComingUp job={job} refreshStatus={refreshStatus} onOpenSettings={onOpenSettings} />

      {summary && (summary.runs > summary.quiet || summary.found) ? (
        <section className="week-part" aria-label={t('Last 7 days')}>
          <h2 className="part-title">{t('Last 7 days')}</h2>
          <div className="week">
            {summary.found ? <FoundByDay found={summary.found} /> : null}
            <dl className="week-figures">
              <div><dt>{t('Runs')}</dt><dd>{summary.runs - summary.quiet}</dd></div>
              <div><dt>{t('Tokens')}</dt><dd>{tokens(summary.tokens)}</dd></div>
              <div><dt>{t('Failures')}</dt><dd>{summary.failed ? <button className="link activity-failed" title={t('Show the failed runs')} onClick={() => set({ failed: true })}>{summary.failed}</button> : 0}</dd></div>
            </dl>
          </div>
        </section>
      ) : null}

      {/* The figures and the list come together: drawn one after the other, the list would jump down. */}
      {!runs && !error ? <Skeleton rows={6} /> : (
        <section aria-label={t('Past runs')}>
          <h2 className="part-title">{t('Past runs')}</h2>
          <div className="sessions-tools">
            <SearchBox q={filters.q} onSearch={(q) => set({ q })} placeholder={t('Search runs: what it worked on, or an error')} label={t('Search runs')} paused={!!openRun} />
            <Segmented<'all' | 'failed'> name={t('Result')} value={filters.failed ? 'failed' : 'all'} options={[['all', t('All')], ['failed', t('Failed')]]} onChange={(v) => set({ failed: v === 'failed' })} />
          </div>
          <div className="sessions-summary activity-found" aria-live="polite">
            {runs && filtered ? (
              <span className="muted">
                {filters.q.trim()
                  ? t('{runs} with “{q}”', { runs: `${plural(runs.length, 'run')}${more ? '+' : ''}`, q: filters.q.trim() })
                  : `${plural(runs.length, 'run')}${more ? '+' : ''}`}
              </span>
            ) : null}
            {filtered ? <button className="link" onClick={clearAll}>{t('Clear filters')}</button> : null}
          </div>

          {error ? <LoadError onRetry={() => load(filters, true)}>{error}</LoadError> : null}
          {!runs ? null : runs.length === 0 ? (
            filtered ? (
              <Empty title={filters.q.trim() ? t('No runs match “{q}”', { q: filters.q.trim() }) : t('No failed runs')} />
            ) : (
              <Empty title={t('Nothing has run yet')}>{t('Learning runs show up here once they run.')}</Empty>
            )
          ) : (
            <div className="timeline">
              {groups.map((g) => (
                <section key={g.day} className="timeline-day" aria-label={g.day}>
                  <h3 className="timeline-head"><span>{g.day}</span><span className="faint">{g.rows.length}</span></h3>
                  <ul className="plain list">
                    {g.rows.map((r) => <RunRow key={r.id} r={r} icon={iconFor(r.task)} terms={terms} onOpen={() => setOpen(r)} />)}
                  </ul>
                </section>
              ))}
              {more ? (
                <div className="timeline-more">
                  <button className="ghost" onClick={() => void older()}>{t('Show older runs')}</button>
                </div>
              ) : null}
            </div>
          )}
        </section>
      )}

      {opened ? (
        <Drawer
          label={t('Run')}
          className="run-drawer"
          onClose={() => setOpen(null)}
          head={
            <div className="run-drawer-head">
              <h2>{runName(opened)} <StatusPill r={opened} /></h2>
              <p className="muted">{t('{day}, {time}', { day: dayLabel(opened.startedAt), time: new Date(opened.startedAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }) })}{took(opened) ? ` · ${t('took {time}', { time: took(opened) })}` : ''}</p>
            </div>
          }
        >
          <RunDetail key={opened.id} r={opened} {...open} />
        </Drawer>
      ) : null}
    </main>
  );
}
