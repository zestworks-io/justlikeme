import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { ApiError, api, events, useServiceLost } from './api';
import { FolderNotice } from './components/FolderNotice';
import { NoticeBox, Notices } from './components/Notice';
import { settingName } from './components/settings';
import { ErrorBoundary, Icon, Logo, Splash, StartError } from './components/ui';
import { plural, waitingToApply } from './format';
import { notificationFor } from './notify';
import { Inbox } from './pages/Inbox';
import { Playbooks } from './pages/Playbooks';
import { Agents } from './pages/Agents';
import { Apply } from './pages/Apply';
import { Runs } from './pages/Runs';
import { Sessions } from './pages/Sessions';
import { Settings, type SettingsSection } from './pages/Settings';
import { applyTheme } from './theme';
import { badgeCount, setBatch, useBatch } from './inboxBatch';
import { list, setLanguage, t, useLang } from './i18n';
import { ticks } from './rich';
import { AGENT_NAMES, setLeftOut, setPlaybooks, type Config, type Status } from './types';

// Loaded when needed, as it is seen once. The pages are not: React holds a page back 300 ms while its code loads, far
// longer than the code takes to arrive.
const Onboarding = lazy(() => import('./pages/Onboarding').then((m) => ({ default: m.Onboarding })));

/** Events that come in bursts (one per decision): the status is asked once they settle. */
const REFRESH_DEBOUNCE_MS = 200;

export type Page = 'inbox' | 'playbooks' | 'apply' | 'agents' | 'runs' | 'sessions' | 'settings';
/** The sidebar, built at render time so it follows the language: what you review and keep, then what happened. */
const nav = (): [Page, string, string][] => [
  ['inbox', t('Inbox'), 'inbox'],
  ['playbooks', t('Playbooks'), 'book'],
  ['apply', t('Apply'), 'send'],
  ['agents', t('Agents'), 'terminal'],
  ['runs', t('Activity'), 'pulse'],
  ['sessions', t('Sessions'), 'layers'],
];

/** The desktop app on macOS draws its own title bar area (traffic lights over the sidebar). */
const isMacDesktop = () => !!window.__JLM__?.desktop && /Mac/i.test(navigator.userAgent);

export function App() {
  // Every screen re-renders in the new language when it changes.
  useLang();
  const [status, setStatus] = useState<Status | null>(null);
  const batch = useBatch();
  // After a batch the badge counts what arrives since then; decided elsewhere meanwhile ("Decide for me", expiry), the
  // baseline comes down with the total, so new arrivals are never hidden behind ones already gone.
  const totalNow = status ? status.counts.pending + (status.counts.notFollowed ?? 0) + (status.counts.playbooks ?? 0) : null;
  useEffect(() => {
    if (totalNow !== null && batch.quietAt !== null && totalNow < batch.quietAt) setBatch({ quietAt: totalNow });
  }, [totalNow, batch.quietAt]);
  const [error, setError] = useState<string | null>(null);
  const lost = useServiceLost();
  /** The settings named in the notice that was closed: it comes back only for others. */
  const [closedProblem, setClosedProblem] = useState('');
  const [page, setPageState] = useState<Page>('inbox');
  // The Settings section to open: General from the sidebar, Learning from Activity and the Inbox.
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  /** What a link from Activity opens: an Inbox item (its suggestion's id) or a playbook; any other way in clears it. */
  const [target, setTarget] = useState<string | undefined>();
  const setPage = useCallback((p: Page) => (p === 'settings' && setSettingsSection('general'), setTarget(undefined), setPageState(p)), []);
  const openInbox = useCallback((id: string) => (setTarget(id), setPageState('inbox')), []);
  const openPlaybook = useCallback((domain: string) => (setTarget(domain), setPageState('playbooks')), []);
  const openLearningSettings = useCallback(() => (setSettingsSection('learning'), setPageState('settings')), []);
  const openApply = useCallback(() => setPageState('apply'), []);
  // Bumped when macOS has answered every folder prompt: the open page reloads what it showed with those projects missing.
  const [reload, setReload] = useState(0);

  const refresh = useCallback(() => {
    return api.get<Status>('/api/status').then(
      (s) => (setPlaybooks(s.playbooks), setLeftOut(s.leftOut), setStatus(s), setError(null)),
      (e) => setError(e instanceof ApiError && e.status === 401 ? t('This window is not connected. Open JustLikeMe from the app or run `jlm ui`.') : e.message),
    );
  }, []);

  /** Onboarding's "Check again": the agents are looked for afresh (the status reuses what was found last), then shown. */
  const recheckAgents = useCallback(() => {
    void api.get('/api/agents?fresh=1').catch(() => undefined).finally(refresh);
  }, [refresh]);

  useEffect(() => {
    document.documentElement.classList.toggle('is-mac-desktop', isMacDesktop());
    refresh();
    // The saved theme wins over the cached one (it may have been changed from the other app or `jlm ui`).
    api.get<Config>('/api/config').then((c) => (applyTheme(c.ui?.theme), setLanguage(c.ui?.language)), () => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, REFRESH_DEBOUNCE_MS);
    };
    const off = events((e) => {
      const n = notificationFor(e);
      // The reminder is for when you are elsewhere: with the window in front, its badges say the same.
      if (n && !(e.kind === 'waiting' && document.hasFocus())) void window.__JLM__?.notify?.(n.title, n.body).catch(() => {});
      // `agents`: the service found an agent signed in, installed or gone since it last looked; `counts`: what an apply
      // would change, counted again after the status answered; `scan`: whether reading sessions worked; `reconnected`: the
      // service is back, and what it sent meanwhile was missed.
      if (e.type === 'reconnected' || e.type === 'scan' || e.type === 'notify' || e.type === 'distill' || e.type === 'candidates' || e.type === 'playbooks' || e.type === 'agents' || e.type === 'counts') soon();
      if (e.type === 'folders') {
        refresh();
        if (!(e.folders as { state: string }[] | undefined)?.some((f) => f.state === 'asking')) setReload((n) => n + 1);
      }
    });
    return () => (off(), clearTimeout(timer));
  }, [refresh]);

  const strip = isMacDesktop() ? <div className="drag-strip" data-tauri-drag-region /> : null;
  if (error && !status)
    return (
      <>
        {strip}
        <StartError message={error} action={t('Try again')} onAction={refresh} />
      </>
    );
  if (!status) return <>{strip}<Splash /></>;
  const problem = list((status.configProblem ?? []).map(settingName));
  const notices = (
    <Notices>
      {lost ? (
        <NoticeBox red>
          <strong>{t("JustLikeMe's service is not answering.")}</strong>{' '}
          {ticks(window.__JLM__?.desktop ? t('Reconnecting… If this stays, quit JustLikeMe and open it again.') : t('Reconnecting… If this stays, run `jlm ui` in a terminal and use the window it opens.'))}
        </NoticeBox>
      ) : null}
      {problem && problem !== closedProblem ? <NoticeBox onClose={() => setClosedProblem(problem)}>{t('Back to the default, as what was saved could not be read: {settings}.', { settings: problem })}</NoticeBox> : null}
      <FolderNotice folders={status.folders} recheck={refresh} />
    </Notices>
  );
  if (!status.onboarded)
    return <>{strip}<Suspense fallback={<Splash />}><Onboarding agents={status.agents} learner={status.learner} learning={status.learning} onDone={refresh} recheck={recheckAgents} /></Suspense>{notices}</>;

  const learner = status.learner ?? 'claude';
  const agent = { name: AGENT_NAMES[learner], s: status.agents[learner] ?? { installed: false } };
  const agentOk = agent.s.installed && !agent.s.noCli && agent.s.loggedIn !== false;
  const warned = !!agent.s.warnings?.length;
  const billed = !!agent.s.warnings?.some((w) => w.code === 'anthropic-api-key');
  const agentLine = !agentOk
    ? t('{agent} unavailable', { agent: agent.name })
    : billed
      ? t('{agent} uses an API key', { agent: agent.name })
      : warned
        ? t('{agent} needs a look', { agent: agent.name })
        : t('{agent} ready', { agent: agent.name });
  // Decisions waiting on you (stale rules sit folded in the Inbox, like suggestions already covered); the badge counts
  // what is left of the Inbox's round of ten (inboxBatch.ts), not all of them.
  const inboxTotal = totalNow ?? 0;
  const inboxCount = badgeCount(batch, inboxTotal);
  // A batch's count says what it is part of; under "Show all" the count is the total already.
  const inboxHint = inboxCount === inboxTotal ? undefined
    : batch.quietAt !== null ? t('{n} new since your last batch · {total} waiting in all', { n: inboxCount, total: inboxTotal })
    : t('{n} in this batch · {total} waiting in all', { n: inboxCount, total: inboxTotal });
  // Rules going into agents' files or coming out on the next apply: counted on Apply, Playbooks and the Inbox.
  const { n: unapplied, words: unappliedWords, known } = waitingToApply(status.counts);
  const unappliedHint = t('{changes} not applied yet', { changes: unappliedWords });
  // With nothing to apply, the badge counts the rules there to settle (repeats and contradictions) instead.
  const overlapping = status.counts.overlaps ?? 0;
  const applyCount = unapplied || (known ? overlapping : 0);
  const applyHint = unapplied ? unappliedHint : t('Repeats and contradictions');
  const item = ([p, label, icon]: [Page, string, string]) => (
    <button key={p} className={page === p ? 'on' : ''} aria-current={page === p ? 'page' : undefined} onClick={() => setPage(p)} title={label}>
      <Icon name={icon} />
      <span className="label">{label}</span>
      {p === 'inbox' && inboxCount ? <><span className="count hot" title={inboxHint} aria-hidden="true">{inboxCount}</span><span className="sr-only">{`, ${inboxHint ?? inboxCount}`}</span></> : null}
      {p === 'apply' && applyCount ? <><span className="count warn" title={applyHint} aria-hidden="true">{applyCount}</span><span className="sr-only">{`, ${unapplied ? applyHint : `${applyHint}: ${overlapping}`}`}</span></> : null}
    </button>
  );
  return (
    <div className="shell">
      {strip}
      <nav className="rail" aria-label={t('Main')}>
        <div className="wordmark"><Logo /> <span className="label">JustLikeMe</span></div>
        <div className="rail-nav">{nav().map(item)}</div>
        <div className="rail-foot">
          {item(['settings', t('Settings'), 'gear'])}
          <span className="agent" title={agentOk ? `${agentLine} (${agent.s.version ?? t('version unknown')})` : agent.s.installed && !agent.s.noCli ? t('{status}: not signed in', { status: agentLine }) : agentLine}>
            <span className={`dot ${!agentOk ? 'bad' : warned ? 'warn' : 'ok'}`} /> <span className="label">{agentLine}</span>
          </span>
          <span className="faint rules-learned">{t('{rules} learned', { rules: plural(status.counts.rules, 'rule') })}</span>
        </div>
      </nav>
      <ErrorBoundary key={`${page}:${reload}`}>
      {page === 'inbox' ? <Inbox target={target} status={status} refreshStatus={refresh} onOpenLearningSettings={openLearningSettings} onOpenApply={openApply} /> : null}
      {page === 'playbooks' ? <Playbooks target={target} waiting={waitingToApply(status.counts)} refreshStatus={refresh} onOpenApply={openApply} onOpenInbox={openInbox} /> : null}
      {page === 'apply' ? <Apply waiting={unapplied} overlapping={overlapping} soon={status.applySoon} /> : null}
      {page === 'agents' ? <Agents onOpenApply={openApply} /> : null}
      {page === 'runs' ? <Runs status={status} refreshStatus={refresh} onOpenSettings={openLearningSettings} onOpenInbox={openInbox} onOpenPlaybook={openPlaybook} /> : null}
      {page === 'sessions' ? <Sessions scanError={status.lastScanError} /> : null}
      {page === 'settings' ? <Settings key={settingsSection} section={settingsSection} status={status} refreshStatus={refresh} /> : null}
      </ErrorBoundary>
      {notices}
    </div>
  );
}
