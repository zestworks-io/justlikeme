/** Settings → Learning: how rules are learned, whether you review them, which are used, and where they are written. */
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { sentences, t } from '../i18n';
import { Select } from './Select';
import { AGENT_NAMES, LEARNERS, type Config, type Spending, type Status } from '../types';
import { LearningExtras } from './LearningExtras';
import { money } from '../format';
import { JobLine, Row, Switch, TextSetting, learnNow, learnOn, scanFailed, type Put } from './settings';
import { Segmented } from './ui';


/** The rule threshold, saved once the slider settles rather than on every step of a drag, or as the page is left. */
function ConfidenceSlider({ value, onSave }: { value: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(value);
  /** The change not saved yet. */
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void } | null>(null);
  useEffect(() => setV(value), [value]);
  useEffect(() => () => {
    clearTimeout(pending.current?.timer);
    pending.current?.save();
  }, []);
  return (
    <span className="confidence-setting">
      <input
        id="set-confidence"
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={v}
        aria-valuetext={`${Math.round(v * 100)}%`}
        onChange={(e) => {
          const n = Number(e.target.value);
          setV(n);
          clearTimeout(pending.current?.timer);
          const save = () => {
            pending.current = null;
            onSave(n);
          };
          pending.current = { timer: setTimeout(save, 400), save };
        }}
      />
      <span className="num">{Math.round(v * 100)}%</span>
    </span>
  );
}


/** What the budget figure is, and what happens once it is used up (the amounts are in SpendMeter). */
function spendingHelp(s: Spending | undefined, agent: Config['agent']): string {
  return sentences(
    s?.over && t('Used up: learning calls no model until next month, or until you raise it.'),
    agent === 'codex' ? t("Codex doesn't report what runs cost, so it is not held to a budget.") : t('Estimated by your agent at API prices. On a subscription it is a share of your plan, not a bill.'),
    t('Empty: no limit.'),
  );
}

/** This month's learning spend under the budget field: a bar against the budget (amber from 80%, red when used up), else the total. */
function SpendMeter({ s }: { s?: Spending }) {
  if (!s) return null;
  const budget = s.budgetUsd;
  if (budget === undefined) return <span className="spend-line">{t('≈{spent} this month', { spent: money(s.usd) })}</span>;
  const share = budget > 0 ? s.usd / budget : 1;
  const tone = s.over ? 'over' : share >= 0.8 ? 'near' : 'ok';
  return (
    <span className={`spend ${tone}`}>
      <span className="spend-bar" role="meter" aria-valuemin={0} aria-valuemax={budget} aria-valuenow={Math.round(s.usd * 100) / 100} aria-label={t('Spent this month')}>
        <i style={{ width: `${Math.min(100, Math.round(share * 100))}%` }} />
      </span>
      <span className="spend-line">{t('≈{spent} of {budget} this month', { spent: money(s.usd), budget: money(budget) })}</span>
    </span>
  );
}

/** Review comments are read through the GitHub CLI on this computer: say whether it can be used. */
function ghHelp(gh?: Status['agents']['gh']): string {
  if (!gh) return t('Read through the GitHub CLI on this computer.');
  if (!gh.installed) return t('Needs the GitHub CLI: install it from cli.github.com, then run gh auth login.');
  if (gh.loggedIn === false) return t('The GitHub CLI is not signed in: run gh auth login in a terminal.');
  return t('Read through the GitHub CLI, signed in on this computer.');
}

export function LearningSettings({ cfg, put, status, refreshStatus }: { cfg: Config; put: Put; status: Status | null; refreshStatus: () => void }) {
  const learn = status?.jobs.find((j) => j.name === 'learn');
  // Until the status answers, as it was saved.
  const on = learn ? learnOn(learn) : cfg.learn !== false;
  const [tick, setTick] = useState(0);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const aw = cfg.agentWritten ?? { skip: true, markers: [] };
  return (
    <>
      <div className="set-card">
        <Row
          id="set-learn"
          label={t('Learn from new sessions on its own')}
          help={
            <>
              {sentences(
                cfg.github.enabled ? t('Learns from new sessions and your GitHub review comments.') : t('Learns from new sessions.'),
                cfg.review === 'auto' ? t('What it finds is decided for you.') : t('What it finds waits in your inbox.'),
                t('Off, sessions are still read every 10 minutes, but nothing calls the model.'),
              )}{' '}
              <JobLine job={learn} onRun={async () => {
                const note = await learnNow(learn, refreshStatus);
                setTick((n) => n + 1);
                return note;
              }} />
              {status?.lastScanError ? <span className="error" role="status">{scanFailed(status.lastScanError)}</span> : null}
              {toggleError ? <span className="error" role="alert">{toggleError}</span> : null}
            </>
          }
        >
          <Switch
            id="set-learn"
            checked={on}
            onChange={async (e) => {
              const v = e.target.checked;
              setToggleError(null);
              try {
                await api.post(`/api/jobs/learn/${v ? 'resume' : 'pause'}`);
                refreshStatus();
              } catch (err) {
                const error = (err as Error).message;
                setToggleError(v ? t("Couldn't turn learning on: {error}", { error }) : t("Couldn't turn learning off: {error}", { error }));
              }
            }}
          />
        </Row>
        <Row id="set-every" label={t('Learn every')} help={t('A run with nothing new to learn calls no model. Run now is never held back.')}>
          <Select id="set-every" value={String(cfg.learnEveryHours ?? 4)} onChange={(v) => {
            const learnEveryHours = Number(v);
            void Promise.resolve(put({ learnEveryHours }, (c) => ({ ...c, learnEveryHours }))).then(refreshStatus);
          }} options={[1, 2, 4, 6, 12, 24].map((h) => [String(h), h === 1 ? t('Hour') : h === 24 ? t('Day') : t('{n} hours', { n: h })] as const)} />
        </Row>
        <Row id="set-since" label={t('Read history from the last')} help={t('Older sessions and review comments are not read or learned from.')}>
          <Select id="set-since" value={cfg.scan.since} onChange={(since) => void put({ scan: { since } }, (c) => ({ ...c, scan: { since } }))}
            options={[...new Set(['30d', '90d', '365d', cfg.scan.since])].map((v) => [v, /^\d+d$/.test(v) ? t('{n} days', { n: v.slice(0, -1) }) : v] as const)} />
        </Row>
        <Row id="set-catchup" label={t('Catch up on learning when the computer wakes up')} help={t('A missed run happens once, not once per missed hour.')}>
          <Switch id="set-catchup" checked={cfg.catchUp} onChange={(e) => void put({ catchUp: e.target.checked }, (c) => ({ ...c, catchUp: e.target.checked }))} />
        </Row>
        <Row id="set-github" label={t('Learn from my GitHub review comments')} help={ghHelp(status?.agents.gh)}>
          <Switch id="set-github" checked={cfg.github.enabled} onChange={(e) => void put({ github: { ...cfg.github, enabled: e.target.checked } }, (c) => ({ ...c, github: { ...c.github, enabled: e.target.checked } }))} />
        </Row>
        <Row id="set-agent-written" label={t('Skip what agents wrote as me')} help={t('Review comments an agent or GitHub app posted with your account, and messages an agent marked as its own.')}>
          <Switch id="set-agent-written" checked={aw.skip} onChange={(e) => {
            const agentWritten = { ...aw, skip: e.target.checked };
            void put({ agentWritten }, (c) => ({ ...c, agentWritten }));
          }} />
        </Row>
        {aw.skip ? (
          <Row id="set-agent-markers" label={t('Agent markers')} help={t("A line starting with one of these is an agent's. Separate with commas.")}>
            <TextSetting id="set-agent-markers" className="markers-setting" value={aw.markers.join(', ')} placeholder="🤖, Generated with" onSave={(v) => {
              const markers = [...new Set(v.split(',').map((m) => m.trim()).filter(Boolean))];
              const agentWritten = { ...aw, markers };
              void put({ agentWritten }, (c) => ({ ...c, agentWritten }));
            }} />
          </Row>
        ) : null}
        <div className="set-row">
          <div className="set-text">
            <span className="set-label">{t('Review suggestions')}</span>
            <span className="help">
              {cfg.review === 'auto'
                ? t("After each learning run JustLikeMe accepts what it learned, merges repeats into your rules, creates suggested playbooks, gives firmer wording to rules your agents don't follow, and applies them. Contradictions and stale rules still wait for you.")
                : t('Suggestions wait in your inbox for a yes or no.')}
            </span>
          </div>
          <div className="set-control">
            <Segmented<'manual' | 'auto'> name={t('Review suggestions')} value={cfg.review ?? 'manual'} options={[['manual', t('I review them')], ['auto', t('Decide for me')]]} onChange={(review) => void put({ review }, (c) => ({ ...c, review }))} />
          </div>
        </div>
        {/* "Decide for me" applies too. */}
        {cfg.review === 'auto' ? null : (
          <Row id="set-auto-apply" label={t('Apply accepted rules automatically')} help={t('About 30 seconds after your last change. An apply you undo stays undone.')}>
            <Switch id="set-auto-apply" checked={cfg.autoApply ?? false} onChange={(e) => {
              const autoApply = e.target.checked;
              void put({ autoApply }, (c) => ({ ...c, autoApply }));
            }} />
          </Row>
        )}
        <Row id="set-quotes" label={t('Suggest a rule after you have said it')} help={t('Fewer is sooner but noisier. Red lines are suggested the first time.')}>
          <Select id="set-quotes" value={String(cfg.minQuotes ?? 4)} onChange={(v) => {
            const minQuotes = Number(v);
            void put({ minQuotes }, (c) => ({ ...c, minQuotes }));
          }} options={[...new Set([1, 2, 3, 4, 5, 6, 8, 10, cfg.minQuotes ?? 4])].sort((a, b) => a - b).map((n) => [String(n), n === 1 ? t('Once') : t('{n} times', { n })] as const)} />
        </Row>
        <Row id="set-expiry" label={t('Clear undecided suggestions after')} help={t("Only ones nothing new was said about. If it comes up again, it's suggested again.")}>
          <Select id="set-expiry" value={String(cfg.inboxExpiryDays ?? 30)} onChange={(v) => {
            const inboxExpiryDays = Number(v);
            void put({ inboxExpiryDays }, (c) => ({ ...c, inboxExpiryDays }));
          }} options={[...new Set([14, 30, 60, 90, 0, cfg.inboxExpiryDays ?? 30])].map((d) => [String(d), d ? t('{n} days', { n: d }) : t('Never')] as const)} />
        </Row>
        <Row id="set-activity" label={t('Clear Activity after')} help={t("Older runs, with their logs, are deleted once a day. This month's are always kept: the spending above is counted from them.")}>
          <Select id="set-activity" value={String(cfg.activityRetentionDays ?? 90)} onChange={(v) => {
            const activityRetentionDays = Number(v);
            void put({ activityRetentionDays }, (c) => ({ ...c, activityRetentionDays }));
          }} options={[...new Set([30, 90, 180, 365, 0, cfg.activityRetentionDays ?? 90])].map((d) => [String(d), d === 365 ? t('1 year') : d ? t('{n} days', { n: d }) : t('Never')] as const)} />
        </Row>
        <Row id="set-confidence" label={t('Use rules at or above this sureness')} help={t('Accepted rules below this are kept but not written for your agents.')}>
          <ConfidenceSlider value={cfg.minConfidence} onSave={(v) => void put({ minConfidence: v }, (c) => ({ ...c, minConfidence: v }))} />
        </Row>
      </div>
      <h3 className="set-sub">{t('Where learning runs')}</h3>
      <div className="set-card">
        <Row id="set-agent" label={t('Learning runs on')} help={t('Learning reads your sessions with this agent. Nothing runs through the others.')}>
          <Select id="set-agent" value={cfg.agent} onChange={(agent) => {
            // A model name belongs to one agent's CLI (sonnet means nothing to Gemini CLI): switching starts from its default.
            void put({ agent, model: null, extractModel: null }, (c) => ({ ...c, agent, model: undefined, extractModel: undefined }));
          }} options={LEARNERS.map((k) => [k, status?.agents[k]?.installed === false || status?.agents[k]?.noCli ? t('{agent} (not found)', { agent: AGENT_NAMES[k] }) : AGENT_NAMES[k]] as const)} />
        </Row>
        <Row
          id="set-read-model"
          label={t('Model for reading history')}
          help={cfg.agent === 'claude' && !cfg.model
            ? t('Most of a run goes here. Empty: sonnet, which costs far less than the largest model.')
            : t('Most of a run goes here. Empty: the model below.')}
        >
          <TextSetting id="set-read-model" value={cfg.extractModel ?? ''} placeholder={cfg.model || (cfg.agent === 'claude' ? 'sonnet' : t("agent's default"))} onSave={(v) => void put({ extractModel: v.trim() || null }, (c) => ({ ...c, extractModel: v.trim() || undefined }))} />
        </Row>
        <Row id="set-model" label={t('Model for combining and reviewing')} help={t("Fewer, harder calls: merging repeats, spotting contradictions, suggesting playbooks. Leave empty for the agent's default.")}>
          <TextSetting id="set-model" value={cfg.model ?? ''} placeholder={cfg.agent === 'claude' ? t('e.g. opus') : cfg.agent === 'codex' ? t('e.g. gpt-5') : t('e.g. gemini-2.5-pro')} onSave={(v) => void put({ model: v.trim() || null }, (c) => ({ ...c, model: v.trim() || undefined }))} />
        </Row>
        <Row id="set-budget" label={t('Monthly learning budget (USD)')} help={spendingHelp(status?.spending, cfg.agent)}>
          <span className="budget-setting">
            <TextSetting id="set-budget" type="number" min={0} step="any" placeholder={t('No limit')} value={cfg.monthlyBudgetUsd === undefined ? '' : String(cfg.monthlyBudgetUsd)} onSave={(v) => {
              const n = Number(v);
              const monthlyBudgetUsd = v.trim() === '' || !Number.isFinite(n) || n < 0 ? null : Math.round(n * 100) / 100;
              void Promise.resolve(put({ monthlyBudgetUsd }, (c) => ({ ...c, monthlyBudgetUsd: monthlyBudgetUsd ?? undefined }))).then(refreshStatus);
            }} />
            <SpendMeter s={status?.spending} />
          </span>
        </Row>
      </div>
      <div className="set-card set-pad">
        <LearningExtras tick={tick} onDone={refreshStatus} />
      </div>

    </>
  );
}
