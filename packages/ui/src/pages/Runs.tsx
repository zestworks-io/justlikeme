import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { SearchBox } from '../components/SearchBox';
import { Drawer, Empty, Icon, InlineError, PageHead, Segmented, Skeleton } from '../components/ui';
import { UsageSummary, tokens } from '../components/Usage';
import { byDay, dayLabel, decidedSummary, plural, soon } from '../format';
import { list, locale, t } from '../i18n';
import { AGENT_NAMES, playbookTitle, type Learner, type RunRecord, type Status } from '../types';
import { JobLine, describeCron, learnNow } from '../components/settings';
import { Marked } from './Sessions';

/** A run's name: Learning, Decided for you, or the task name as it is for runs of features JustLikeMe no longer has. */
const runName = (r: RunRecord) => (r.task === 'learn' ? t('Learning') : r.task === AUTO ? t('Decided for you') : r.task === TRY ? t('Tried a prompt') : r.task);

/** A learning run's result in words, from its "scan: … / distill: …" lines; null when they are not there. */
function learned(output: string): string | null {
  const scan = output.match(/scan: (\d+) new sessions?, (\d+) review comments?/);
  if (!scan) return null;
  const sessions = Number(scan[1]);
  const comments = Number(scan[2]);
  const rules = Number(output.match(/distill: (\d+) candidates/)?.[1] ?? 0);
  const read = sessions || comments
    ? t('Read {what}', { what: [sessions ? plural(sessions, 'new session') : '', comments ? plural(comments, 'review comment') : ''].filter(Boolean).join(t(' and ')) })
    : t('Nothing new to read');
  if (/distill skipped/.test(output)) return read;
  const found = rules ? t('{rules} for your inbox', { rules: plural(rules, 'new rule') }) : t('no new rules');
  // Rules can come from what an earlier run read; then there is nothing to say about reading.
  if (!sessions && !comments) return rules ? found : t('Nothing new to read');
  return `${read} · ${found}`;
}

/** What a learning run, or a "decide for me" pass, did in a few words: its result, else the first line of its log. */
function subject(r: RunRecord): string | null {
  const first = r.output?.split('\n')[0].trim() || null;
  if (r.task === AUTO) return decidedSummary(r.output) ?? first;
  return r.task === 'learn' && r.output ? (learned(r.output) ?? first) : null;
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

/**
 * When learning runs next, in one line. The schedule opens with its next and last run and Run now; when it runs is in
 * Settings → Learning.
 */
function ComingUp({ status, refreshStatus, onOpenSettings }: { status: Status | null; refreshStatus?: () => void; onOpenSettings?: () => void }) {
  const [open, setOpen] = useState(false);
  const name = t('Learning');
  const job = status?.jobs.find((j) => j.name === LEARN);
  const on = !!job && !job.paused;
  const line = job?.running ? t('{name} is running', { name }) : on && job.next ? t('Next: {name} {when}', { name, when: soon(job.next) }) : null;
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
              <strong>{name}</strong> {!job ? <span className="pill">{t('Off')}</span> : job.paused ? <span className="pill amber">{t('Paused')}</span> : <span className="faint">{describeCron(job.cron)}</span>}
            </span>
            <JobLine job={job} on={on} onRun={async () => {
              const note = await learnNow();
              refreshStatus?.();
              return note;
            }} />
            <button className="quiet sm" onClick={onOpenSettings}>{t('Settings')}</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** A run opened: what it worked on, with which agent and rules, and what went wrong. */
function RunDetail({ r }: { r: RunRecord }) {
  const areas = Object.keys(r.playbookVersions ?? {}).map((d) => playbookTitle(d));
  return (
    <div className="run-detail">
      {r.task === 'learn' && r.output && learned(r.output) ? <p className="run-learned">{learned(r.output)}</p> : null}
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
        <dt>{t('Rules it followed')}</dt>
        <dd>{areas.length ? list(areas) : t('None')}</dd>
      </dl>
      {r.status === 'failed' && r.error ? <InlineError>{r.error}</InlineError> : null}
      {r.modelUsage?.calls ? <UsageSummary usage={r.modelUsage} open cost={false} /> : null}
      {r.task === 'learn' && r.output && learned(r.output) ? (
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
}

interface Filters {
  failed: boolean;
  /** Words to find in what a run worked on and said. */
  q: string;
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

/** One run in the timeline: when, what, what it worked on, how long and how many tokens it used; search words marked. */
function RunRow({ r, icon, terms, onOpen }: { r: RunRecord; icon: string; terms: string[]; onOpen: () => void }) {
  const what = subject(r);
  const time = new Date(r.startedAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  return (
    <li className={`arow ${r.status === 'failed' ? 'failed' : ''}`}>
      <time className="arow-time" dateTime={r.startedAt} title={new Date(r.startedAt).toLocaleString(locale())}>{time}</time>
      <button className="arow-open" onClick={onOpen}>
        <span className="arow-name"><span className="arow-icon"><Icon name={icon} size={14} /></span><Marked text={runName(r)} terms={terms} /> <StatusPill r={r} /></span>
        {r.status === 'failed' && r.error ? <span className="arow-error"><Marked text={r.error} terms={terms} /></span> : what ? <span className="arow-subject"><Marked text={what} terms={terms} /></span> : null}
      </button>
      <span className="arow-side">
        {took(r) ? <span>{took(r)}</span> : null}
        <span className="arow-tokens">{usage(r)}</span>
      </span>
    </li>
  );
}

export function Runs({ onOpenSettings, status = null, refreshStatus }: { onOpenSettings?: () => void; status?: Status | null; refreshStatus?: () => void } = {}) {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [more, setMore] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async (f: Filters) => {
    const n = ++seq.current;
    try {
      const [list, sum] = await Promise.all([api.get<RunRecord[]>(runsQuery(f)), api.get<Summary>('/api/activity')]);
      if (n !== seq.current) return;
      setRuns(list);
      setMore(list.length === PAGE);
      setSummary(sum);
      setError(null);
    } catch (e) {
      if (n === seq.current) {
        setRuns((r) => r ?? []);
        setError((e as Error).message);
      }
    }
  }, []);
  useEffect(() => {
    void load(filters);
  }, [filters, load]);

  // While something runs, check back until it ends.
  const running = runs?.some((r) => r.status === 'running') ?? false;
  useEffect(() => {
    if (!running) return;
    const h = setInterval(() => void load(filters), 5000);
    return () => clearInterval(h);
  }, [running, filters, load]);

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
  const opened = runs?.find((r) => r.id === open);
  const filtered = filters.failed || filters.q.trim() !== '';

  return (
    <main className="page">
      <PageHead title={t('Activity')} sub={t('Everything JustLikeMe did with your agent, and what runs next.')} />
      <ComingUp status={status} refreshStatus={refreshStatus} onOpenSettings={onOpenSettings} />

      <section aria-label={t('Past runs')}>
        <div className="activity-head">
          <h2 className="runs-title">{t('Past runs')}</h2>
          {summary ? (
            <p className="activity-week muted">
              {t('Last 7 days')}: {plural(summary.runs - summary.quiet, 'run')}
              {summary.tokens ? ` · ${t('{n} tokens', { n: tokens(summary.tokens) })}` : ''}
              {summary.failed ? (
                <>
                  {' · '}
                  <button className="link activity-failed" onClick={() => set({ failed: true })}>{plural(summary.failed, 'failure')}</button>
                </>
              ) : null}
            </p>
          ) : null}
        </div>

        <div className="activity-tools">
          <SearchBox className="activity-search" q={filters.q} onSearch={(q) => set({ q })} placeholder={t('Search runs: what it worked on, or an error')} label={t('Search runs')} paused={!!open} />
          <Segmented<'all' | 'failed'> name={t('Result')} value={filters.failed ? 'failed' : 'all'} options={[['all', t('All')], ['failed', t('Failed')]]} onChange={(v) => set({ failed: v === 'failed' })} />
        </div>
        <div className="activity-found" aria-live="polite">
          {runs && filtered ? (
            <span className="muted">
              {filters.q.trim()
                ? t('{runs} with “{q}”', { runs: `${plural(runs.length, 'run')}${more ? '+' : ''}`, q: filters.q.trim() })
                : `${plural(runs.length, 'run')}${more ? '+' : ''}`}
            </span>
          ) : null}
          {filtered ? <button className="link sm activity-clear" onClick={clearAll}>{t('Clear filters')}</button> : null}
        </div>

        {error ? <InlineError>{error}</InlineError> : null}
        {!runs ? (
          <Skeleton rows={5} />
        ) : runs.length === 0 ? (
          filtered ? (
            <Empty title={filters.q.trim() ? t('No runs match “{q}”', { q: filters.q.trim() }) : t('No failed runs')}>
              <button className="ghost sm" onClick={clearAll}>{t('Clear filters')}</button>
            </Empty>
          ) : (
            <Empty title={t('Nothing has run yet')}>{t('Learning runs show up here once they run.')}</Empty>
          )
        ) : (
          <div className="timeline">
            {groups.map((g) => (
              <section key={g.day} className="timeline-day" aria-label={g.day}>
                <h3 className="timeline-head"><span>{g.day}</span><span className="faint">{g.rows.length}</span></h3>
                <ul className="plain list">
                  {g.rows.map((r) => <RunRow key={r.id} r={r} icon={iconFor(r.task)} terms={terms} onOpen={() => setOpen(r.id)} />)}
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
          <RunDetail r={opened} />
        </Drawer>
      ) : null}
    </main>
  );
}
