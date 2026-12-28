import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { basename, isAbsolute, join } from 'node:path';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { pendingRules, type AppliedLine, type ApplyRules } from './apply/pending.js';
import { agentOf, appliedLines, applyRecord, opencodeMode, readsClaudeNow, applyChanges, forAgents, listApplies, managedTargets, lineText, plan, readOrNull, replacements, ruleLine, ruleLines, skillUnlinks, undo, type AgentChoice, type ApplyChange } from './apply/apply.js';
import { AGENTS, agentByKey, type AgentKey } from './agents/index.js';
import { agentProblems, ownSkillCopies, SKILL_KINDS, targetsFor, type ProblemId } from './agents/problems.js';
import { AGENT_KEYS, type Config, learnCron, mergeConfig, resolveSince, saveConfig } from './config.js';
import { deleteSetting, getSetting, setSetting, tx, type Db } from './db.js';
import { batches, clip, fullRunSize, LEARNED_KINDS, learnCounts, sampleBatch } from './distill/batch.js';
import { combineAgain, combiningTemplate, dedupe } from './distill/dedupe.js';
import { compareAgain, compareRules, comparingTemplate, keepApart, mergedScope, overlaps, settleMerge, type Overlaps } from './distill/overlaps.js';
import { expireCandidates, extract, isWaiting, knownProjects, learnedPending, listCandidates, pruneCandidates, readAnswer, rejectedTexts, settleFailures, STOP_LEARNING, type FailedBatch, type StoredCandidate } from './distill/extract.js';
import { buildExtractionPrompt, CANDIDATES_SCHEMA, readingTemplate, type KnownRule } from './distill/prompt.js';
import { describePrompts, sayWith, withDraft, type PromptView } from './distill/prompts.js';
import { learnedNow, learnedSince, snapshot, type Clash, type Learned, type LearnedNow } from './distill/learned.js';
import { pool } from './distill/pool.js';
import { needsReview, notTheirWords } from './distill/validate.js';
import { ownWords } from './pasted.js';
import type { Runner } from './runner/ask.js';
import { conflictPairs, contradicts, mergeCandidates, negated, similar } from './distill/merge.js';
import { dismissedCandidates, restore, review, type ReviewAction } from './distill/review.js';
import { CoreError } from './errors.js';
import { folderAccess, folderReady, foldersSettled, needFolders, onFolderChange } from './folders.js';
import { estimate, getEvidence } from './evidence.js';
import { meter, type RunUsage } from './runner/meter.js';
import { problemOf, type RunProblem } from './runner/problem.js';
import { isDir, isInside, writeFileAtomic } from './fsutil.js';
import { clearProjectCache, projectOf } from './projects.js';
import { appliesTo, formatScope, normalizePaths, parseScope, redundantScope } from './playbooks/scope.js';
import { hasAny, knownTraitsOf, refreshTraits, restoreTraits, savedTraits, traitsOf } from './traits.js';
import { addExclusion, forgetAgentWritten, leftOutMatcher, leftOutRoots, removeExclusion, rereadAll, scan, type ScanResult } from './indexer.js';
import { listSessions, type SessionPage, type SessionQuery } from './sessions.js';
import { FALLBACK, PROJECT_FIT, addPlaybook, deletable, dropPlaybook, isPlaybook, playbookDef, playbookDefs, updatePlaybook, type PlaybookDef, type PlaybookInput } from './playbooks/registry.js';
import { playbooksAgain, playbooksTemplate, saveSuggestions, suggestPlaybooks, suggestions } from './distill/suggest.js';
import * as health from './health.js';
import type { PlaybookStore } from './playbooks/store.js';
import { checkPlaybooks, exportPlaybook, importPlaybook, importPlaybooks, type CheckedFile, type ExportedPlaybook, type ImportFile, type ImportResult } from './playbooks/transfer.js';
import { detectGh, detectLocalAgents, type AgentStatus, type AgentStatuses } from './runner/detect.js';
import { pathReady } from './shellpath.js';
import { READ_MODEL, runAgent } from './runner/run.js';
import { forgetLearned, getRun, INTERRUPTED, listRuns, monthStart, pruneRuns, runSummary, saveUsage, spentSince, type RunFilter, type RunRecord, startRun, finishRun, syntheticRun } from './runs.js';
import { Scheduler, type Limit } from './scheduler.js';
import { agentKey, allSources, sourceOf } from './sources/index.js';
import { backfillEditedFiles } from './backfill.js';
import { matchPaths, suggestPaths } from './pathmatch.js';
import { type AgentId, type DomainId, type Rule, type RuleType, type Scope } from './types.js';


/** How long a kept plan or suggestion list is used without a change through JustLikeMe (Core.changed). */
const CACHE_TTL_MS = 30_000;
/** Agent detection older than this is asked again in the background (Core.detected). */
const DETECTION_TTL_MS = 60_000;
/** How long after a status its old counts are counted again: what the page asks for with it is answered first. */
const RECOUNT_AFTER_MS = 500;
/** Setting: the agents the last detection found (JSON), what a restarted service starts from (Core.warmUp). */
const AGENTS_FOUND = 'agents:found';
/** Setting: what each repo is built with, as last read (JSON), the same way. */
const TRAITS_FOUND = 'repos:traits';

/** Setting prefix: a job's usage limit (JSON, scheduler.ts), so its wait goes on after a restart. */
const LIMIT = 'limit:';
/** Setting: learning runs that failed in a row because an agent is missing or signed out (JSON: which agent, how many). */
const SIGN_IN_FAILED = 'learn:signed-out';
/** Setting: when the user was last reminded that something waits, and the decisions that counted (JSON). */
const REMINDED = 'reminded';
/** Once a day; an hour less, as a run once a day does not end at the same minute every day. */
const REMIND_EVERY_MS = 23 * 3_600_000;
const DAY_MS = 24 * 3_600_000;
/** Setting: the rules each of the last applies sent for the first time, by apply id (JSON). */
const FIRST_SENT = 'apply:first-sent';
const FIRST_SENT_KEPT = 50;
/** Setting: what would be sent (Core.sentMark) right after an undo while rules are applied by themselves: it is not sent again by itself. */
const UNDONE = 'apply:undone';
/** config `autoApply` waits this long after the last change: time to undo an accept, and one apply for a whole batch. */
const AUTO_APPLY_AFTER_MS = 30_000;
/** Files that are never written on purpose (a link in a project, a file of the user's own): nothing for them to put right. */
const LEFT_ALONE: ReadonlySet<string> = new Set(['unknown-project', 'symlink', 'not-managed']);
/** The kinds of file rules are written into, line by line (not skills, nor what keeps our files out of git). */
const RULE_FILES: ReadonlySet<ApplyChange['kind']> = new Set(['block', 'rule-file', 'project-file']);

/** What Try reads: the newest messages, up to this many and this much text. */
const TRY_MESSAGES = 40;
const TRY_CHARS = 15_000;
/** Try's runs in Activity. */
const TRY_TASK = 'try-prompt';
/** Comparing the rules from the Apply page, in Activity. */
const COMPARE_TASK = 'compare-rules';
/** Learning batches run at once. */
const EXTRACT_CONCURRENCY = 2;
/** Batches failing in a row, with none through, before no more start: the agent or its provider is likely down. */
const STOP_AFTER_FAILURES = 3;

/** What Try found (Core.tryReading), or why it did not run. */
export type TryResult =
  | { ok: true; messages: number; dropped: number; usage: RunUsage; rules: { text: string; type: Rule['type']; scope: Scope; domain: DomainId; quotes: string[]; quoteCount: number }[] }
  | { ok: false; reason: 'running' | 'budget' | 'empty' | 'cancelled' }
  | { ok: false; reason: 'failed'; error: string; problem: RunProblem };

export interface DistillResult {
  batches: number;
  candidates: number;
  dropped: number;
  merged: number;
  conflicts: number;
  promotions: number;
  error?: string;
  dedupeError?: string;
  /** New playbooks suggested this run (distill/suggest.ts), or why the look failed. */
  suggested?: number;
  suggestError?: string;
  /** Firmer wording for rules that are not followed could not be asked for (retried next run). */
  strongerError?: string;
  /** Accepted rules found to repeat or contradict each other (distill/overlaps.ts), or why they could not be compared. */
  overlaps?: number;
  overlapsError?: string;
  /** Batches that failed this run and were skipped (tried again next run), and messages set aside after failing twice. */
  batchErrors?: string;
  quarantined?: number;
  /** Another distill was already running; nothing was done. */
  busy?: boolean;
  /** What the model calls used, in total and per model. */
  usage?: RunUsage;
  /** Combined rules written this run, and how many suggestions they stand for. */
  combined?: number;
  folded?: number;
  /** Suggestions left undecided too long that left the Inbox this run (config inboxExpiryDays). */
  expired?: number;
  /** This month's learning budget was used up: the run stopped (or never started) calling the model. */
  budgetReached?: boolean;
  /** The rules, contradictions and playbooks this run found, and the rules it found more quotes for. */
  learned?: Learned;
}

export interface CoreOptions {
  db: Db;
  store: PlaybookStore;
  config: Config;
  run?: Runner;
  clock?: () => Date;
  persistConfig?: boolean;
  /** Settings that were invalid in config.json and went back to their default (config.ts readConfig). */
  configProblem?: string[];
}


/** A run as the app shows it: what went wrong with the next step (read from its error, so older runs have it too), and what became since of what it learned (getRun). */
export type ShownRun = RunRecord & { problem?: RunProblem; now?: Record<string, LearnedNow> };
export const withProblem = <T extends { error?: string }>(r: T): T & { problem?: RunProblem } => (r.error ? { ...r, problem: problemOf(r.error) } : r);

/** What a learning run records: its model use and a summary. */
function learnedRecord(d: DistillResult): Partial<RunRecord> & { output: string } {
  return {
    agentCalled: (d.usage?.calls ?? 0) > 0,
    ...(d.usage?.calls ? { modelUsage: d.usage } : {}),
    ...(d.learned ? { learned: d.learned } : {}),
    output: `${d.budgetReached ? "stopped: this month's learning budget is used up\n" : ''}${d.expired ? `${d.expired} suggestions left undecided too long were cleared from the Inbox\n` : ''}distill: ${d.candidates} candidates, ${d.dropped} dropped, ${d.merged} merged, ${d.folded ? `${d.folded} combined into ${d.combined} rules, ` : ''}${d.conflicts} conflicts, ${d.promotions} promotions\n${d.dedupeError ? `dedupe skipped: ${d.dedupeError}\n` : ''}${d.suggested ? `${d.suggested} new playbooks suggested\n` : ''}${d.suggestError ? `playbook suggestions skipped: ${d.suggestError}\n` : ''}${d.strongerError ? `firmer wording skipped: ${d.strongerError}\n` : ''}${d.overlaps ? `${d.overlaps} overlaps between accepted rules\n` : ''}${d.overlapsError ? `comparing rules skipped: ${d.overlapsError}\n` : ''}${d.batchErrors ? `batches skipped: ${d.batchErrors}\n` : ''}${d.quarantined ? `${d.quarantined} messages set aside after failing twice\n` : ''}`,
  };
}

export class Core extends EventEmitter {
  readonly db: Db;
  readonly store: PlaybookStore;
  readonly scheduler: Scheduler;
  config: Config;
  private run: Runner;
  private clock: () => Date;
  private persist: boolean;
  private lastScan?: { at: string; result: ScanResult };
  /** Why the last scan failed, or could not store a session. */
  private lastScanError?: string;
  private configProblem: string[];
  private distilling: Promise<unknown> | null = null;
  /** Wait before a failed batch is tried again (tests shorten it). */
  private retryDelayMs = 3000;
  /** Set by shutdown: a tick waiting on macOS folder prompts must not run jobs after quit. */
  private closed = false;
  /** Aborted by shutdown: stops model runs that have no signal of their own (learning). */
  private closing = new AbortController();

  constructor(o: CoreOptions) {
    super();
    this.db = o.db;
    this.store = o.store;
    this.config = o.config;
    this.run = this.untilShutdown(o.run ?? runAgent);
    this.clock = o.clock ?? (() => new Date());
    this.persist = o.persistConfig ?? false;
    this.configProblem = o.configProblem ?? [];
    const lastTick = this.getSetting('lastTick');
    this.scheduler = new Scheduler(this.clock, {
      catchUp: o.config.catchUp,
      lastTick: lastTick ? new Date(lastTick) : undefined,
      // Saved before the due jobs run: a quit or crash mid-job must not run that job again on restart (catchUp).
      onAdvance: (at) => this.setSetting('lastTick', at.toISOString()),
      onLimit: (job, limit) => (limit ? this.setSetting(LIMIT + job, JSON.stringify(limit)) : deleteSetting(this.db, LIMIT + job)),
    });
    this.scheduler.on('notify', (n) => this.emit('event', { type: 'notify', ...n }));
    // macOS answered a folder prompt: the app reloads what it showed while project folders read as missing.
    this.offFolders = onFolderChange(() => this.emit('event', { type: 'folders', folders: folderAccess() }));
    this.registerJobs();
  }
  private getSetting(key: string): string | undefined {
    return getSetting(this.db, key);
  }
  setSetting(key: string, value: string): void {
    setSetting(this.db, key, value);
  }

  private registerJobs(): void {
    // Reading sessions is local and free: every 10 minutes, no run record.
    this.scheduler.add('scan', '*/10 * * * *', () => this.scanJob());
    // Sending to the model: as often as the developer chose (config learnEveryHours), after onboarding.
    const limit = this.saved(`${LIMIT}learn`) as Limit | null;
    this.scheduler.add('learn', learnCron(this.config.learnEveryHours), (o) => this.learn(o), limit && !Number.isNaN(Date.parse(limit.at)) ? limit : undefined);
    this.scheduler.setPaused('learn', !this.config.learn);
  }

  /** Pause and Resume (Settings, the tray). For learning that is a setting (config `learn`), so it outlives a restart. */
  switchJob(name: string, on: boolean) {
    if (name === 'learn' && this.config.learn !== on) this.putConfig({ learn: on });
    if (on) this.scheduler.resume(name);
    else this.scheduler.setPaused(name, true);
    this.emit('event', { type: 'counts' }); // an open window reads the status again
    return this.scheduler.status();
  }

  /** Run now. Learning that was started another way (setup) is running too. */
  async runJob(name: string): ReturnType<Scheduler['runNow']> {
    return name === 'learn' && this.distilling ? { ok: false, reason: 'running' } : this.scheduler.runNow(name);
  }

  /**
   * Scheduled jobs read the user's repos, so a tick waits while macOS is asking for folder access (folders.ts); the
   * jobs due meanwhile run once it has an answer. Ticks while one waits join it.
   */
  tick(): Promise<void> {
    // Only the service applies by itself, and its first tick picks up what changed while it was not running.
    if (!this.serving) {
      this.serving = true;
      this.applySoon();
    }
    this.ticking ??= (async () => {
      await foldersSettled(knownProjects(this.db));
      if (this.closed) return; // quit while macOS was asking
      this.pruneActivity();
      await this.scheduler.tick(); // persists lastTick (onAdvance) before running the due jobs
    })().finally(() => (this.ticking = undefined));
    return this.ticking;
  }
  private ticking: Promise<void> | undefined;
  private serving = false;
  private offFolders: () => void;

  /**
   * Runs without a signal of their own (learning) get the shutdown signal, so quitting kills their
   * agent's process tree instead of leaving it running; runs asked for after shutdown never start.
   */
  private untilShutdown(run: Runner): Runner {
    const interrupted = { ok: false as const, error: 'cancelled' as const, message: INTERRUPTED };
    return async (req) => {
      await pathReady; // the first runs after launch wait for the login shell's PATH (shellpath.ts)
      if (req.signal) return run(req);
      const signal = this.closing.signal;
      if (signal.aborted) return interrupted;
      const r = await run({ ...req, signal });
      return !r.ok && signal.aborted ? interrupted : r;
    };
  }

  // ---- status -------------------------------------------------------------
  /**
   * The scheduler's jobs. It keeps when each job last ran only in memory, so after a restart the last run is taken
   * from the run records instead (learning runs you started yourself do not count as the job's).
   */
  private jobsWithLastRun() {
    return this.scheduler.status().map((j) => {
      if (j.lastRunAt || j.name !== 'learn') return j;
      // Looked up once: until the scheduler runs the job itself (and knows), no other run changes the answer.
      this.lastLearnRun ??= { at: listRuns(this.db, 50, 'learn').find((r) => !r.manual)?.startedAt };
      return this.lastLearnRun.at ? { ...j, lastRunAt: this.lastLearnRun.at } : j;
    });
  }
  private lastLearnRun?: { at: string | undefined };

  async status() {
    const count = (sql: string) => Number((this.db.prepare(sql).get() as { n: number }).n);
    // The GitHub CLI (for review comments) is checked on its own and never waited for: `gh auth status` asks GitHub.
    const [agents, unapplied] = await Promise.all([this.detected(), this.unapplied()]);
    const gh = this.ghDetected();
    const c = this.candidates();
    const rules = this.store.list();
    return {
      agents: gh ? { ...agents, gh } : agents,
      lastScan: this.lastScan ?? null,
      ...(this.lastScanError ? { lastScanError: this.lastScanError } : {}),
      ...(this.configProblem.length ? { configProblem: this.configProblem } : {}),
      jobs: this.jobsWithLastRun(),
      counts: {
        evidence: count('SELECT COUNT(*) AS n FROM evidence'),
        ...this.reviewCounts(c),
        // Suggested playbooks are decisions in the Inbox too (counted apart: the CLI's `pending` stays rules only).
        playbooks: this.playbookSuggestions().length,
        rules: rules.length,
        // Decisions waiting on you, like `pending`; stale rules are not counted (folded in the Inbox, like `covered`).
        notFollowed: this.notFollowedNow(rules, c).length,
        // Accepted rules that repeat or contradict each other, on the Apply page.
        overlaps: ((o) => o.merges.length + o.clashes.length)(this.ruleOverlaps()),
        // What an apply would change: `unapplied` rules going in or coming out (the Apply page's lists), and the files.
        // Left out when unknown.
        ...unapplied,
      },
      playbooks: playbookDefs(this.db).map(({ id, title, ownTitle }) => ({ id, title, ownTitle })),
      leftOut: this.leftOutRepos(),
      onboarded: this.getSetting('onboarded') === '1',
      /** The agent learning runs through (config `agent`). */
      learner: this.config.agent,
      /** What waits is about to be applied by itself (config `autoApply`): nothing to ask the user for. */
      applySoon: !!this.applyTimer && !this.undoStands(),
      learning: this.learning(),
      spending: this.spending(),
      folders: folderAccess(),
    };
  }

  /**
   * What an apply would change now, for the reminder to apply: the rules going into agents' files or coming out of
   * them, and the files (a skill or layout change can change files without any rule). Unknown (undefined) before
   * onboarding, while macOS is asking about a project folder (the status never waits on that), or when the plan fails.
   *
   * The plan looks through every repo, so the status waits for it only after a change (changed()), when the last counts
   * are wrong. Counts that are merely old are given as they are, and a service just started leaves them out; both are
   * counted right after, and a `counts` event says when that found something different.
   */
  private async unapplied(): Promise<Unapplied | undefined> {
    if (this.getSetting('onboarded') !== '1' || !knownProjects(this.db).every(folderReady)) return undefined;
    const old = !this.planCache || Date.now() - this.planCache.at >= CACHE_TTL_MS;
    if (!old || !this.counts.mayFollow) return this.countUnapplied();
    const counts = this.counts;
    counts.soon ??= setTimeout(() => void this.recount(counts), RECOUNT_AFTER_MS).unref();
    return this.counts.last;
  }
  /**
   * The counts last found; whether a status may answer before they are counted again (once counted, or just started:
   * warmUp); and the recount about to run. Replaced by changed(): what was counted before a change is not kept.
   */
  private counts: { last?: Unapplied; mayFollow?: boolean; soon?: NodeJS.Timeout } = {};

  private async countUnapplied(): Promise<Unapplied | undefined> {
    const counts = this.counts;
    try {
      const [changes, rules] = await Promise.all([this.applyPlan(), this.applyRules()]);
      return (counts.last = { unapplied: rules.going.length + rules.removing.length, unappliedFiles: changes.filter((c) => !c.error).length });
    } catch {
      return (counts.last = undefined);
    } finally {
      counts.mayFollow = true;
    }
  }

  /** Counts again after a status that did not wait, and says so when its answer was wrong or a change made it so. */
  private async recount(counts: Core['counts']): Promise<void> {
    const changed = () => this.closed || counts !== this.counts;
    const was = counts.last;
    try {
      // What each repo is built with first, which the plan needs: reading it there would hold up every request.
      const roots = this.knownRoots();
      await refreshTraits(roots, changed);
      if (!changed()) await this.countUnapplied();
      if (!changed()) this.setSetting(TRAITS_FOUND, JSON.stringify(savedTraits(roots)));
    } catch {
      // Only what is shown: the next status tries again.
    } finally {
      counts.soon = undefined;
    }
    if (!this.closed && (changed() || JSON.stringify(was) !== JSON.stringify(counts.last))) this.emit('event', { type: 'counts' });
  }

  /** Learning progress in messages, from what is saved: survives a quit, so onboarding can pick up where it was. */
  learning() {
    return { ...learnCounts(this.db, resolveSince(this.config.scan.since, this.clock())), running: !!this.distilling };
  }

  /**
   * What learning used this calendar month (as the agents estimate it) against the monthly budget, if one is set.
   * `over`: no more learning calls this month.
   */
  spending() {
    const s = spentSince(this.db, monthStart(this.clock()).toISOString());
    const budget = this.config.monthlyBudgetUsd;
    return { ...s, ...(budget !== undefined ? { budgetUsd: budget } : {}), over: budget !== undefined && s.usd >= budget };
  }

  /** The model that reads history: config extractModel, else the one model set for everything, else READ_MODEL's cheaper one. */
  readModel(): string | undefined {
    return this.config.extractModel ?? this.config.model ?? READ_MODEL[this.config.agent];
  }

  /**
   * A runner that stops calling the model once the month's spending, with what this run used so far, reaches the
   * budget. Calls already started finish, so a run can go over by what two calls cost.
   */
  private withinBudget(run: Runner, used: () => number): { run: Runner; reached: () => boolean } {
    const budget = this.config.monthlyBudgetUsd;
    if (budget === undefined) return { run, reached: () => false };
    const before = spentSince(this.db, monthStart(this.clock()).toISOString()).usd;
    const reached = () => before + used() >= budget;
    return {
      run: async (req) => (reached() ? { ok: false, error: 'budget', message: `this month's learning budget ($${budget}) is used up` } : run(req)),
      reached,
    };
  }

  /** The runner for one run: what it used so far is saved with the run after each call, so a quit loses none of it. */
  private metered(run: RunRecord): { run: Runner; usage: () => RunUsage } {
    const m = meter(this.run);
    return {
      usage: m.usage,
      run: async (req) => {
        const res = await m.run(req);
        saveUsage(this.db, run.id, m.usage());
        return res;
      },
    };
  }

  /** What there is to learn from in the configured range. */
  estimate() {
    return estimate(this.db, resolveSince(this.config.scan.since, this.clock()));
  }

  // ---- learning -----------------------------------------------------------
  /** Reads new sessions; with `github`, the user's review comments too (the hourly learning job: that asks GitHub). */
  async scan(o: { github?: boolean } = {}): Promise<ScanResult> {
    try {
      const result = await this.scanNow(o);
      this.lastScanError = result.storeError;
      return result;
    } catch (e) {
      this.lastScanError = (e as Error).message;
      throw e;
    }
  }

  private async scanNow(o: { github?: boolean }): Promise<ScanResult> {
    // A folder can have become a repo, or got its GitHub remote, since the last scan (projects.ts keeps its answers).
    clearProjectCache();
    const since = resolveSince(this.config.scan.since, this.clock());
    // Only the agents the user learns from (the Agents page).
    const sources = allSources().filter((src) => this.config.agents[agentKey(src.agent)].learn);
    const github = o.github && this.config.github.enabled ? { since, limit: this.config.github.limit } : undefined;
    // What it forgets (the first scan after an upgrade, or the setting changed) leaves the Inbox: the app is told now.
    if (this.settleAgentWritten()) this.emit('event', { type: 'candidates' });
    const aw = this.config.agentWritten;
    const result = await scan(this.db, { sources, since, github, ...(aw.skip ? { agentWritten: aw } : {}) });
    this.changed();
    // Prompts indexed by an older build get the files their agent edited (one cheap query once there are none left).
    await backfillEditedFiles(this.db, sources);
    this.lastScan = { at: this.clock().toISOString(), result };
    this.emit('event', { type: 'scan', result });
    return result;
  }

  private async scanJob(): Promise<RunRecord> {
    const id = `scan-${this.clock().getTime()}`;
    try {
      const r = await this.scan();
      return syntheticRun(this.clock(), 'scan', `${r.newSessions} new sessions`, id);
    } catch (e) {
      const error = (e as Error).message;
      if (!this.closed) console.warn(`reading sessions failed: ${error}`);
      return { ...syntheticRun(this.clock(), 'scan', '', id), status: 'failed', error };
    }
  }

  /**
   * Work that calls the model or decides the Inbox. Quitting waits a moment for what is going on (settled), so that it
   * records how it ended.
   */
  private active = new Set<Promise<unknown>>();
  private track<T>(work: Promise<T>): Promise<T> {
    const done = () => this.active.delete(work);
    this.active.add(work);
    work.then(done, done);
    return work;
  }

  /** After shutdown(): resolves once what was going on has ended, or after `ms`. */
  async settled(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((r) => (timer = setTimeout(r, ms)));
    await Promise.race([Promise.allSettled([...this.active]), late]);
    clearTimeout(timer);
  }

  /**
   * Learns from what was read, one distill at a time whether started by the schedule, the UI or the CLI. Started from
   * setup it records a run of its own, so Activity shows what it cost; the learning job passes its `run`, one record
   * for scan and learn.
   */
  distill(o: { run?: RunRecord } = {}): Promise<DistillResult> {
    return this.track(this.distillAs(o.run));
  }

  private async distillAs(job: RunRecord | undefined): Promise<DistillResult> {
    if (this.distilling) return { batches: 0, candidates: 0, dropped: 0, merged: 0, conflicts: 0, promotions: 0, busy: true };
    const r = job ? null : startRun(this.db, 'learn', { agent: this.config.agent, manual: true });
    const p = this.distillNow((job ?? r)!);
    this.distilling = p;
    let learned = false;
    try {
      const d = await p;
      if (r) finishRun(this.db, r.id, { status: d.error ? 'failed' : 'done', error: d.error, ...learnedRecord(d) });
      learned = !d.error;
      return d;
    } catch (e) {
      if (r) finishRun(this.db, r.id, { status: 'failed', error: (e as Error).message });
      throw e;
    } finally {
      this.distilling = null;
      this.changed(); // suggestions were added and merged, quotes attached to rules
      // In "decide for me" mode the new suggestions are decided and applied right away (learning shows as done).
      if (learned) await this.autoResolve();
    }
  }

  private async distillNow(record: RunRecord): Promise<DistillResult> {
    // Scopes are resolved against the user's repos and saved: never from a folder macOS is still asking about.
    await foldersSettled(knownProjects(this.db));
    // Suggestions left undecided too long leave the Inbox before learning: what is said again is suggested afresh.
    const expired = expireCandidates(this.db, this.config.inboxExpiryDays, this.clock());
    if (expired) this.changed();
    const metered = this.metered(record);
    const guard = this.withinBudget(metered.run, () => metered.usage().costUsd ?? 0);
    const run = guard.run;
    const since = resolveSince(this.config.scan.since, this.clock());
    if (this.spending().over) {
      const out = { batches: 0, candidates: 0, dropped: 0, merged: 0, conflicts: 0, promotions: 0, budgetReached: true, ...(expired ? { expired } : {}) };
      this.emit('event', { type: 'distill', result: out });
      return out;
    }
    const before = snapshot(this.db, this.store.list(), this.clashes());
    const say = sayWith(this.config.prompts);
    const bs = batches(this.db, { since });
    // Progress counts messages, including ones learned before a quit, so a resumed run shows where it really is.
    const progress = learnCounts(this.db, since);
    let candidates = 0;
    let dropped = 0;
    let error: string | undefined;
    const batchErrors: string[] = [];
    let quarantined = 0;
    const onRuleEvidence = (id: string, ids: string[]) => this.store.addEvidence(id, ids);
    // What was learned so far, read as each batch starts: a later batch cites what an earlier one found.
    const known = (): KnownRule[] => [
      ...this.store.list().map((r) => ({ id: r.id, text: r.text, kind: 'rule' as const })),
      ...learnedPending(this.db).map((c) => ({ id: c.id, text: c.text, kind: 'suggestion' as const })),
    ];
    if (bs.length) this.emit('event', { type: 'distill-progress', ...progress });
    // Two batches at a time. A batch that fails (after extract's retry) is skipped and settled after the run
    // (settleFailures): counted, and one that failed in an earlier run too is split and what still fails set aside, so
    // it cannot block learning. An error every batch would hit (quota, auth, offline, a missing agent, a quit) stops
    // the run, and then no new batch starts; so do STOP_AFTER_FAILURES failures with none through. A run where nothing
    // got through counts no failures: the agent was down, not the messages bad.
    const failed: FailedBatch[] = [];
    let ok = 0;
    const extractOpts = { model: this.readModel(), now: this.clock(), onRuleEvidence, retryDelayMs: this.retryDelayMs, rejected: rejectedTexts(this.db), say };
    await pool(bs, EXTRACT_CONCURRENCY, async (b) => {
      if (error || (!ok && failed.length >= STOP_AFTER_FAILURES)) return;
      const r = await extract(this.db, b, this.config.agent, run, { ...extractOpts, known: known() });
      if (r.error) {
        const msg = `${r.error.error}: ${r.error.message}`;
        if (STOP_LEARNING.includes(r.error.error)) {
          error ??= msg;
          return;
        }
        batchErrors.push(msg);
        failed.push({ batch: b, error: r.error });
      } else {
        // One with nothing left to send (its project was left out meanwhile) says nothing about the agent.
        if (!r.gone) ok++;
        progress.done += b.evidence.length;
        candidates += r.candidates.length;
        dropped += r.dropped;
      }
      this.emit('event', { type: 'distill-progress', ...progress });
    });
    if (!error && failed.length) {
      const s = await settleFailures(this.db, failed, ok > 0, this.config.agent, run, { ...extractOpts, known: known() });
      error = s.runWide;
      quarantined = s.quarantined;
      candidates += s.candidates;
      dropped += s.dropped;
      progress.done += s.learned + s.quarantined;
      this.emit('event', { type: 'distill-progress', ...progress });
    }
    const mergeOpts = { onRuleEvidence, now: this.clock() };
    const m = mergeCandidates(this.db, { ...mergeOpts, rules: this.store.list() });
    // The model pass catches paraphrases the token match misses. It is skipped when extraction failed
    // (quota/auth would fail it too; the next run retries) and never fails the distill itself.
    let dedupeError: string | undefined;
    let combined = 0;
    let folded = 0;
    if (!error) {
      const d = await dedupe(this.db, this.config.agent, run, { ...mergeOpts, rules: () => this.store.list(), model: this.config.model, say });
      if (d.errors.length) dedupeError = d.errors.join('; ');
      if (d.merged + d.attached + d.suppressed) {
        // Re-run the cheap pass so conflicts and promotions see the merged evidence.
        const again = mergeCandidates(this.db, { ...mergeOpts, rules: this.store.list() });
        m.merged += again.merged;
        m.conflicts += again.conflicts;
        m.promotions += again.promotions;
      }
      m.merged += d.merged + d.attached;
      m.conflicts += d.conflicts;
      combined = d.combined;
      folded = d.related;
    }
    // What restates a rule you accepted only adds quotes: it goes into that rule now rather than waiting for you.
    m.merged += this.attachCovered();
    // Then whether a group of rules deserves a playbook of its own (best-effort, like dedupe).
    let suggested = 0;
    let suggestError: string | undefined;
    if (!error && !guard.reached()) ({ suggested, error: suggestError } = await suggestPlaybooks(this.db, this.config.agent, run, { rules: this.store.list(), model: this.config.model, now: this.clock(), say }));
    // And firmer wording for the rules the agents are not following (best-effort, once per wording).
    let strongerError: string | undefined;
    if (!error && !guard.reached()) {
      const quote = (ids: string[]) => getEvidence(this.db, ids).map((e) => e.text);
      ({ error: strongerError } = await health.suggestStronger(this.db, this.config.agent, run, this.store.list(), this.ruleHealth().notFollowed, quote, this.config.model, say));
    }
    // And whether accepted rules repeat or contradict each other (best-effort, only when one is new or changed).
    let overlapping = 0;
    let overlapsError: string | undefined;
    if (!error && !guard.reached()) ({ found: overlapping, error: overlapsError } = await compareRules(this.db, this.config.agent, run, () => this.sent(), { model: this.config.model, say }));
    // Out of budget is not a failure: the rest waits for next month (or a higher budget).
    const budgetReached = !!error?.startsWith('budget:') || guard.reached();
    if (budgetReached) error = undefined;
    const out = {
      batches: bs.length, candidates, dropped, ...m, combined, folded, error,
      ...(budgetReached ? { budgetReached } : {}), ...(expired ? { expired } : {}),
      ...(dedupeError ? { dedupeError } : {}), ...(suggested ? { suggested } : {}), ...(suggestError ? { suggestError } : {}), ...(strongerError ? { strongerError } : {}),
      ...(overlapping ? { overlaps: overlapping } : {}), ...(overlapsError ? { overlapsError } : {}),
      ...(batchErrors.length ? { batchErrors: batchErrors.join('; ') } : {}), ...(quarantined ? { quarantined } : {}),
      learned: learnedSince(before, this.db, this.store.list(), this.clashes()),
      usage: metered.usage(),
    };
    this.emit('event', { type: 'distill', result: out });
    return out;
  }

  /** Scheduled job: scan for new sessions, then distill new evidence. */
  learn(o: { scheduled?: boolean } = {}): Promise<RunRecord> {
    return this.track(
      (async () => {
        const run = await this.learnNow();
        this.noteSignIn(run);
        this.applySoon(); // also what changed outside JustLikeMe: a playbook edited by hand, a new project
        if (o.scheduled) await this.remind();
        return run;
      })(),
    );
  }

  private async learnNow(): Promise<RunRecord> {
    const r = startRun(this.db, 'learn', { agent: this.config.agent });
    try {
      const s = await this.scan({ github: true });
      if (this.getSetting('onboarded') !== '1')
        return finishRun(this.db, r.id, { status: 'done', output: `scan: ${s.newSessions} new sessions; distill skipped until setup is finished in the app (jlm ui)\n` });
      const d = await this.distill({ run: r });
      if (d.busy) return finishRun(this.db, r.id, { status: 'done', output: `scan: ${s.newSessions} new sessions\nlearning was already running\n` });
      const learned = learnedRecord(d);
      return finishRun(this.db, r.id, {
        status: d.error ? 'failed' : 'done',
        error: d.error,
        ...learned,
        output: `scan: ${s.newSessions} new sessions, ${s.reviewComments} review comments${s.agentWritten ? `, ${s.agentWritten} left out as an agent's` : ''}${s.githubError ? ` (${s.githubError})` : ''}\n${learned.output}`,
      });
    } catch (e) {
      return finishRun(this.db, r.id, { status: 'failed', error: (e as Error).message });
    }
  }

  /**
   * Says once that learning cannot run because its agent is missing or signed out: at the second run in a row that
   * failed for it. A run that got an answer, or failed for another reason, starts the count over; one that had nothing
   * to ask says nothing about the sign-in.
   */
  private noteSignIn(run: RunRecord): void {
    if (!/^(not-logged-in|not-installed):/.test(run.error ?? '')) {
      if (run.error || run.agentCalled) deleteSetting(this.db, SIGN_IN_FAILED);
      return;
    }
    const was = this.saved(SIGN_IN_FAILED) as { agent?: string; runs?: number } | null;
    const runs = was?.agent === run.agent ? (was?.runs ?? 0) + 1 : 1;
    this.setSetting(SIGN_IN_FAILED, JSON.stringify({ agent: run.agent, runs }));
    if (runs === 2) this.emit('event', { type: 'notify', kind: 'signed-out', agent: run.agent, reason: run.error });
  }

  /**
   * After a scheduled learning run: reminds the user, once a day at most, that something waits for them: a decision
   * the last reminder did not count, or a rule accepted over a day ago that no agent has yet (config `remind`). Only
   * numbers: a notification shows on a locked screen.
   */
  private async remind(): Promise<void> {
    if (!this.config.remind || this.closed || this.getSetting('onboarded') !== '1') return;
    const now = this.clock();
    const last = this.saved(REMINDED) as { at: string; decisions: string[] } | null;
    if (last && now.getTime() - Date.parse(last.at) < REMIND_EVERY_MS) return;
    const c = this.candidates();
    const asked = this.asked(c);
    const others = [...this.playbookSuggestions().map((s) => s.id), ...this.notFollowedNow(this.store.list(), c).map((f) => f.ruleId)];
    const decisions = [...asked.map((x) => x.id), ...others];
    // Not known while macOS is asking about a folder: the decisions alone count then. A rule whose file cannot be written
    // is no reason to remind: applying would not help.
    const [rules, writable] = await Promise.all([this.applyRules(), this.writableRules()]).catch(() => []);
    const accepted = this.db.prepare("SELECT MAX(updated_at) AS at FROM candidates WHERE status = 'accepted' AND (id = ? OR promotion_of = ?)");
    // A new rule waits since it was accepted: quotes it got since (which date the rule itself) do not start it over.
    const since = (r: Rule, change: string) => (change === 'new' && (accepted.get(r.id, r.id) as { at: string | null }).at) || r.updatedAt;
    const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
    const late = !this.undoStands() && !!writable?.going.some((g) => g.change !== 'more' && since(g.rule, g.change) < dayAgo);
    if (!late && decisions.every((id) => last?.decisions.includes(id))) return;
    this.setSetting(REMINDED, JSON.stringify({ at: now.toISOString(), decisions }));
    this.emit('event', { type: 'notify', kind: 'waiting', decisions: asked.length - c.conflicts.length + others.length, unapplied: rules ? rules.going.length + rules.removing.length : 0 });
  }

  // ---- the prompts (Settings → Prompts) ------------------------------------
  /** Every prompt sent to the model: its editable sections and the fixed text around them. */
  prompts(): PromptView[] {
    return describePrompts(this.config.prompts, {
      reading: (say) => readingTemplate(say, { playbooks: ['[your playbooks]'], known: ['[rules and suggestions you have]'], rejected: ['[suggestions you rejected]'], projects: ['[your project folders]'], items: ['[your messages]'] }),
      combining: (say) => combiningTemplate(say, '[playbook]', ['[your rules and suggestions]']),
      comparing: (say) => comparingTemplate(say, ['[your rules]']),
      playbooks: (say) => playbooksTemplate(say, { playbooks: ['[your playbooks]'], rejected: ['[playbooks you rejected]'], rules: ['[your rules]'] }),
      wording: (say) => health.wordingTemplate(say, ['[rules your agents did not follow, and what you said]'], ['[your other rules]']),
    });
  }

  /**
   * After an edit, the next learning run looks again with this prompt at what it has looked at before: areas with
   * suggestions waiting, playbooks that could be split, or rules not followed. Calls no model itself. Reading history has its own way (rebuildLearning). A run going on now would mark them as seen again.
   */
  lookAgain(id: string): { ok: true } | { ok: false; reason: 'running' } {
    const marks = new Map<string, (db: Db) => void>([['combining', combineAgain], ['comparing', compareAgain], ['playbooks', playbooksAgain], ['wording', health.strongerAgain]]);
    const again = marks.get(id);
    if (!again) throw new CoreError(404, `unknown prompt ${id}`);
    if (this.distilling) return { ok: false, reason: 'running' };
    again(this.db);
    return { ok: true };
  }

  /**
   * Try: what reading the newest messages with these (unsaved) instructions would find. One model call, recorded in
   * Activity for its cost; no suggestion is saved and no message marked as read. Known and rejected rules are left out of
   * the prompt, or nearly everything would only be reported as known.
   */
  tryReading(draft: unknown): Promise<TryResult> {
    return this.track(this.tryNow(draft));
  }

  private async tryNow(draft: unknown): Promise<TryResult> {
    const say = sayWith(withDraft(this.config.prompts, 'reading', draft));
    if (this.getSetting('onboarded') !== '1') throw new CoreError(409, 'finish setup first'); // nothing is sent before that
    if (this.distilling || this.trying) return { ok: false, reason: 'running' };
    if (this.spending().over) return { ok: false, reason: 'budget' };
    const trying = (this.trying = new AbortController());
    try {
      await foldersSettled(knownProjects(this.db));
      const batch = sampleBatch(this.db, { since: resolveSince(this.config.scan.since, this.clock()), max: TRY_MESSAGES, maxChars: TRY_CHARS });
      if (!batch) return { ok: false, reason: 'empty' };
      if (trying.signal.aborted) return { ok: false, reason: 'cancelled' };
      const agent = this.config.agent;
      const r = startRun(this.db, TRY_TASK, { agent, manual: true, agentCalled: true });
      const metered = this.metered(r);
      try {
        const res = await metered.run({
          agent,
          prompt: buildExtractionPrompt(batch, playbookDefs(this.db), [], [], say),
          model: this.readModel(),
          jsonSchema: CANDIDATES_SCHEMA,
          signal: AbortSignal.any([trying.signal, this.closing.signal]),
        });
        const a = readAnswer(this.db, batch, res, [], this.clock());
        const usage = metered.usage();
        const cancelled = trying.signal.aborted;
        // Cancelling is the user's choice, not a failure; what the call cost is still recorded.
        const error = cancelled ? undefined : a.error && `${a.error.error}: ${a.error.message}`;
        finishRun(this.db, r.id, { status: error ? 'failed' : 'done', error, modelUsage: usage, output: cancelled ? 'cancelled\n' : `${a.candidates.length} rules from ${batch.evidence.length} messages; nothing saved\n` });
        if (cancelled) return { ok: false, reason: 'cancelled' };
        if (a.error) return { ok: false, reason: 'failed', error: a.error.message, problem: problemOf(`${a.error.error}: ${a.error.message}`) };
        return {
          ok: true,
          messages: batch.evidence.length,
          dropped: a.dropped,
          usage,
          rules: a.candidates.map((c) => ({ text: c.text, type: c.type, scope: c.scope, domain: c.domain, quotes: getEvidence(this.db, c.evidenceIds.slice(0, 3)).map((e) => clip(ownWords(e.text), 300)), quoteCount: c.evidenceIds.length })),
        };
      } catch (e) {
        finishRun(this.db, r.id, { status: 'failed', error: (e as Error).message, modelUsage: metered.usage() });
        throw e;
      }
    } finally {
      this.trying = null;
    }
  }
  private trying: AbortController | null = null;

  cancelTry(): void {
    this.trying?.abort();
  }

  /** For the rebuild confirm: what relearning everything in the current range would read and roughly cost in calls. */
  rebuildEstimate() {
    return { since: this.config.scan.since, ...fullRunSize(this.db, resolveSince(this.config.scan.since, this.clock())) };
  }

  /**
   * Rebuild from scratch: forget the pending suggestions and relearn the history in range. Accepted rules, imported
   * suggestions and the ones you rejected are kept (a relearned restatement of either is attached or suppressed as usual). Starts
   * the learning job, which reports what it used.
   */
  async rebuildLearning(): Promise<{ ok: true; run: RunRecord } | { ok: false; reason: string }> {
    if (this.distilling) return { ok: false, reason: 'running' };
    // Nothing is forgotten unless the learning job can start now (not paused, not already running).
    const blocked = this.scheduler.blocked('learn');
    if (blocked) return { ok: false, reason: blocked };
    tx(this.db, () => {
      this.db.prepare("DELETE FROM candidates WHERE status IN ('pending', 'expired', 'dismissed') AND imported IS NULL").run();
      this.db.prepare(`UPDATE evidence SET distilled_at = NULL WHERE kind IN ${LEARNED_KINDS}`).run();
      // The merge passes remember which suggestions they already looked at, and learning which messages failed (the
      // ones set aside are unmarked above and tried again); start them fresh too.
      this.db.prepare("DELETE FROM settings WHERE key LIKE 'dedupe:%' OR key = 'merge:widened' OR key = 'learn:failures'").run();
    });
    this.changed();
    this.emit('event', { type: 'candidates' });
    return this.scheduler.runNow('learn');
  }

  /**
   * Pending candidates split into those ready for review and those waiting for more evidence (see isWaiting). A
   * conflict pair is listed only when both sides are ready; otherwise the ready side shows on its own. `quotes`: add
   * each suggestion's strongest quote (for the inbox; the counts don't need the evidence reads).
   */
  candidates({ quotes = false }: { quotes?: boolean } = {}) {
    // Status, rule health and the Inbox all ask; a decision, learning or a rule change starts over (changed()).
    const key = quotes ? 'quotes' : 'plain';
    const hit = this.candidateCache[key];
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
    const value = this.listCandidatesNow(quotes);
    this.candidateCache[key] = { at: Date.now(), value };
    return value;
  }
  private candidateCache: { plain?: { at: number; value: ReturnType<Core['listCandidatesNow']> }; quotes?: { at: number; value: ReturnType<Core['listCandidatesNow']> } } = {};

  /**
   * Forgets what is kept between requests (candidates(), applyPlan()): every change to suggestions, rules, playbooks,
   * settings or the files rules go to calls it. Hand edits to playbook files and project files show within
   * CACHE_TTL_MS.
   */
  private changed(): void {
    this.candidateCache = {};
    this.planCache = undefined;
    this.counts = {};
    this.applySoon();
  }

  /**
   * Config `autoApply`: applies what waits once nothing has changed for AUTO_APPLY_AFTER_MS. What the user undid is
   * not sent again (undoStands). A failed apply is not repeated until something changes: what waits still shows.
   */
  private applySoon(): void {
    if (this.applyingItself) return; // its own changes
    clearTimeout(this.applyTimer);
    this.applyTimer = undefined;
    if (!this.config.autoApply || !this.serving || this.closed || this.getSetting('onboarded') !== '1') return;
    this.applyTimer = setTimeout(() => void this.track(this.applyItself()), AUTO_APPLY_AFTER_MS);
    this.applyTimer.unref();
  }
  private applyTimer: NodeJS.Timeout | undefined;
  private applyingItself = false;

  private async applyItself(): Promise<void> {
    this.applyTimer = undefined;
    try {
      await foldersSettled(knownProjects(this.db)); // never while macOS is asking about a folder
      const plan = await this.applyPlan({ fresh: true });
      // Changed, switched off or quit meanwhile: the change set its own timer.
      if (this.applyTimer || !this.config.autoApply || this.closed) return;
      if (!plan.some((c) => !c.error) || this.undoStands()) return;
      this.applyingItself = true;
      await this.apply(undefined, plan);
    } catch (e) {
      if (this.closed) return;
      console.warn(`applying rules by itself failed: ${(e as Error).message}`);
      this.emit('event', { type: 'counts' }); // what waits is the user's to apply again
    } finally {
      this.applyingItself = false;
    }
  }

  /** The ids of the quotes behind a pending suggestion (the Inbox list carries only how many). */
  candidateEvidenceIds(id: string): string[] {
    const c = listCandidates(this.db, 'pending').find((x) => x.id === id);
    if (!c) throw new CoreError(404, 'no such suggestion');
    return c.evidenceIds;
  }

  private listCandidatesNow(quotes: boolean) {
    const all = listCandidates(this.db, 'pending');
    const hidden = foldedUnderCombined(all);
    // Members folded under a combined rule stay in `pending` (the inbox shows them inside it), never in `waiting`.
    const min = this.config.minQuotes;
    const pending = all.filter((c) => hidden.has(c.id) || !isWaiting(c, min));
    const waiting = all.filter((c) => !hidden.has(c.id) && isWaiting(c, min));
    const ready = new Set(pending.filter((c) => !hidden.has(c.id)).map((c) => c.id));
    // A pair is shown only when both sides are ready and neither is folded under a combined rule.
    const conflicts = conflictPairs(this.db).map(([a, b]) => [a.id, b.id]).filter((p) => p.every((id) => ready.has(id)));
    const withRules = againstRules(this.store.list());
    const withQuote = <C extends StoredCandidate>(c: C) => {
      const quote = quotes ? quoteOf(getEvidence(this.db, c.evidenceIds), c.text) : undefined;
      return quote ? { ...c, quote } : c;
    };
    return { pending: pending.map(withQuote).map(withRules), waiting: waiting.map(withQuote).map(withRules), conflicts };
  }

  /** The contradictions the Inbox asks about: between two suggestions (the newer one first), or with an accepted rule. */
  private clashes(): Clash[] {
    const { pending, waiting, conflicts } = this.listCandidatesNow(false);
    const folded = foldedUnderCombined([...pending, ...waiting]);
    const byId = new Map(pending.map((c) => [c.id, c]));
    const paired = new Set(conflicts.flat());
    return [
      ...conflicts.map(([a, b]) => ({ id: a, text: byId.get(a)!.text, againstId: b, against: byId.get(b)!.text })),
      ...pending.flatMap((c) => (c.conflictsRule && !folded.has(c.id) && !paired.has(c.id) ? [{ id: c.id, text: c.text, againstId: c.conflictsRule.id, against: c.conflictsRule.text }] : [])),
    ];
  }

  /** The accepted rule a pending suggestion contradicts, if any (see againstRules). */
  private conflictingRule(id: string): { id: string; text: string } | undefined {
    const c = listCandidates(this.db, 'pending').find((x) => x.id === id);
    return c ? againstRules(this.store.list())(c).conflictsRule : undefined;
  }

  /**
   * Suggestions that restate an accepted rule (`similar`, the Inbox's "Already covered") are attached to it: the rule
   * keeps its wording and gains their quotes, so they never wait for a decision. One in a contradiction is left for
   * the developer, as is one inside a combined rule (it goes with that rule), and one the rule does not reach as far
   * as it would (a suggestion for every project restating a rule for one: attaching would lose that wider intent). An
   * imported one has no quotes to add, so the developer sees it.
   * Returns how many were attached.
   */
  attachCovered(): number {
    const c = this.candidates();
    const folded = foldedUnderCombined([...c.pending, ...c.waiting]);
    const paired = new Set(c.conflicts.flat());
    const rules = new Map(this.store.list().map((r) => [r.id, r]));
    /** The rule applies wherever the suggestion would: everywhere, or the same place, and limited to no fewer files. */
    const reaches = (r: Rule | undefined, x: { scope: string; paths?: string[] }) =>
      !!r && (r.scope === 'global' || r.scope === x.scope) && (!r.paths?.length || JSON.stringify([...r.paths].sort()) === JSON.stringify([...(x.paths ?? [])].sort()));
    let n = 0;
    for (const x of c.pending) {
      if (folded.has(x.id) || paired.has(x.id) || x.conflictsRule || !x.similar || x.imported) continue;
      if (!reaches(rules.get(x.similar.id), x)) continue;
      try {
        this.review(x.id, { kind: 'attach', ruleId: x.similar.id });
        n++;
      } catch {
        // The rule was deleted meanwhile: the suggestion stays in the Inbox.
      }
    }
    return n;
  }

  /**
   * Counts that match the inbox: `pending` is the number of decisions waiting, so a combined rule counts once (its
   * folded members not at all) and a pair that disagrees counts once. Suggestions an accepted rule already covers are
   * not decisions waiting on you (they only add quotes to that rule): they are counted apart, as `covered`.
   */
  private reviewCounts(c = this.candidates()) {
    const hidden = foldedUnderCombined([...c.pending, ...c.waiting]);
    const asked = this.asked(c, hidden).length;
    return { pending: asked - c.conflicts.length, covered: c.pending.length - c.pending.filter((x) => hidden.has(x.id)).length - asked, waiting: c.waiting.length };
  }

  /** The suggestions the Inbox asks about: not a combined rule's members, nor what an accepted rule already covers. */
  private asked(c = this.candidates(), hidden = foldedUnderCombined([...c.pending, ...c.waiting])) {
    const inPair = new Set(c.conflicts.flat());
    return c.pending.filter((x) => !hidden.has(x.id) && (inPair.has(x.id) || !x.similar || x.conflictsRule));
  }

  review(id: string, action: ReviewAction) {
    // Decided meanwhile (in another window, by `jlm review` or "decide for me"): said, or it would look accepted here.
    if (action.kind === 'accept' || action.kind === 'edit' || action.kind === 'attach')
      if (!this.db.prepare("SELECT 1 FROM candidates WHERE id = ? AND status = 'pending'").get(id)) throw new CoreError(409, 'already decided');
    if (action.kind === 'attach') {
      const { ruleId } = action;
      const rule = this.store.list().find((r) => r.id === ruleId);
      if (!rule) throw new CoreError(400, 'unknown rule');
      const c = listCandidates(this.db, 'pending').find((x) => x.id === id)!;
      // Every quote behind it (a combined rule's members included) now backs the accepted rule.
      // Merged wording: the rule's text is rewritten first, so the new quotes back the new text.
      if (action.text && action.text !== rule.text) this.store.upsert({ ...rule, text: action.text, updatedAt: new Date().toISOString() });
      this.store.addEvidence(rule.id, c.evidenceIds.filter((e) => !rule.evidenceIds.includes(e)));
    }
    // A suggestion that contradicts an accepted rule is never accepted silently: the developer replaces that rule
    // or keeps both, knowingly. Replacing deletes the old rule (kept as rejected, so it is not suggested again).
    if (action.kind === 'accept' || action.kind === 'edit') {
      const conflict = this.conflictingRule(id);
      if (conflict && !action.resolve) throw new CoreError(409, `contradicts an accepted rule: ${conflict.text}`);
      if (conflict && action.resolve === 'replace') this.deleteRule(conflict.id);
    }
    // A project scope becomes a write target (CLAUDE.local.md): only repos the user worked in.
    if (action.kind === 'scope') action = { ...action, scope: this.normalizeScope(action.scope) };
    if (action.kind === 'domain') playbookDef(this.db, action.domain);
    let rule;
    try {
      rule = review(this.db, id, action, (r) => this.store.upsert(r));
    } finally {
      this.changed();
    }
    this.emit('event', { type: 'candidates' });
    return rule;
  }

  /** What was set aside with "Not now", newest first, for the Inbox's Skipped group. */
  dismissed() {
    return dismissedCandidates(this.db);
  }

  /** Brings a suggestion set aside with "Not now" back to the Inbox. */
  restoreCandidate(id: string): void {
    if (!restore(this.db, id)) throw new CoreError(404, 'no such skipped suggestion');
    this.changed();
    this.emit('event', { type: 'candidates' });
  }

  /** A project scope becomes a write target (CLAUDE.local.md): only repos the user worked in, named by their root. */
  private normalizeScope(scope: Scope): Scope {
    const p = parseScope(scope);
    if (p.kind === 'project') {
      const known = new Set(this.knownRoots());
      const roots = p.refs.map((r) => projectOf(r).root ?? r);
      if (!roots.length || roots.some((r) => !known.has(r))) throw new CoreError(400, 'unknown project');
      return formatScope({ kind: 'project', refs: roots }) as Scope;
    }
    return (p.kind === 'has' ? formatScope(p) : scope) as Scope;
  }

  /**
   * A rule written by the developer (`jlm add`), accepted at once: no quotes back it, so it is fully sure. A project
   * scope is checked as for any rule; the same text already in that playbook is refused rather than kept twice.
   */
  addRule(input: { domain: DomainId; type: RuleType; text: string; scope: Scope; paths?: string[] }): Rule {
    const text = input.text.trim();
    if (!text) throw new CoreError(400, 'a rule needs some text');
    playbookDef(this.db, input.domain);
    this.store.syncFromDisk(); // a rule added by hand since counts as already there
    const same = this.store.list(input.domain).find((r) => r.text.toLowerCase() === text.toLowerCase());
    if (same) throw new CoreError(409, `already a rule: ${same.text}`);
    const scope = this.normalizeScope(input.scope);
    const paths = normalizePaths(input.paths);
    const rule: Rule = {
      id: randomUUID(), domain: input.domain, type: input.type, scope: redundantScope(input.domain, scope) ? 'global' : scope, text,
      evidenceIds: [], confidence: 1, updatedAt: this.clock().toISOString(), ...(paths ? { paths } : {}),
    };
    this.store.upsert(rule);
    this.changed();
    this.emit('event', { type: 'candidates' });
    return rule;
  }

  /** Rewords a rule, changes its type or where it applies, or moves it to another playbook (its history goes with it). */
  editRule(id: string, patch: { text?: string; type?: RuleType; scope?: Scope; domain?: DomainId; paths?: string[] | null }): Rule {
    const rule = this.store.list().find((r) => r.id === id);
    if (!rule) throw new CoreError(404, 'unknown rule');
    const text = patch.text?.trim();
    if (patch.text !== undefined && !text) throw new CoreError(400, 'a rule needs some text');
    if (patch.domain !== undefined) playbookDef(this.db, patch.domain);
    const next: Rule = {
      ...rule,
      ...(text ? { text } : {}),
      ...(patch.type ? { type: patch.type } : {}),
      ...(patch.scope ? { scope: this.normalizeScope(patch.scope) } : {}),
      ...(patch.domain ? { domain: patch.domain } : {}),
      updatedAt: new Date().toISOString(),
    };
    // null (or []) clears the path limits; undefined keeps them.
    if (patch.paths !== undefined) {
      const paths = normalizePaths(patch.paths);
      if (paths) next.paths = paths;
      else delete next.paths;
    }
    // Moved into a testing playbook, a scope that only names its platform says nothing more.
    if (patch.domain && redundantScope(next.domain, next.scope)) next.scope = 'global';
    this.store.upsert(next);
    this.changed();
    // The Inbox's counts include rules not followed: one reworded here leaves them.
    this.emit('event', { type: 'candidates' });
    return next;
  }

  /**
   * Deletes one accepted rule. It is kept as a rejected suggestion, so learning does not suggest it again (a
   * restatement of a rejected suggestion is suppressed, as for any rejected one).
   */
  deleteRule(id: string): void {
    const rule = this.store.list().find((r) => r.id === id);
    if (!rule) throw new CoreError(404, 'unknown rule');
    this.forgetRules([rule]);
  }

  private forgetRules(rules: Rule[]): void {
    const ts = new Date().toISOString();
    const q = this.db.prepare(
      `INSERT OR IGNORE INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'rejected', ?, ?)`,
    );
    tx(this.db, () => {
      for (const rule of rules) {
        q.run(`deleted-${rule.id}`, rule.domain, rule.type, rule.scope, rule.text, JSON.stringify(rule.evidenceIds), rule.confidence, ts, ts);
        this.store.remove(rule.id);
      }
    });
    health.forgetRules(this.db, rules.map((r) => r.id));
    this.changed();
    this.emit('event', { type: 'candidates' });
  }

  evidence(id: string) {
    return getEvidence(this.db, [id])[0] ?? null;
  }

  // ---- playbooks & apply --------------------------------------------------
  playbooks() {
    const synced = this.store.syncFromDisk();
    if (synced.added + synced.changed + synced.removed) this.changed(); // edited by hand
    const held = health.held(this.db);
    // An accepted suggestion keeps its id as a rule: where an imported one came from shows on it.
    const imported = new Map(listCandidates(this.db, 'accepted').flatMap((c) => (c.imported ? [[c.id, c.imported] as const] : [])));
    return playbookDefs(this.db).map((p) => ({
      ...p,
      domain: p.id,
      markdown: existsSync(this.store.file(p.id)) ? readFileSync(this.store.file(p.id), 'utf8') : '',
      // A held rule is marked, so Playbooks can show it is not sent.
      rules: this.store.list(p.id).map((r) => ({ ...r, ...(held.has(r.id) ? { held: true as const } : {}), ...(imported.has(r.id) ? { imported: imported.get(r.id) } : {}) })),
    }));
  }

  hasPlaybook(id: string): boolean {
    return isPlaybook(this.db, id);
  }

  addPlaybook(input: PlaybookInput) {
    const p = addPlaybook(this.db, input, this.clock());
    this.changed();
    this.emit('event', { type: 'playbooks' });
    return p;
  }

  /** Renames a playbook (its file is rewritten under the new title) or changes what it covers and when it is used. */
  updatePlaybook(id: DomainId, patch: Partial<PlaybookInput>) {
    const p = updatePlaybook(this.db, id, patch);
    if (patch.title !== undefined) this.store.retitle(id);
    this.changed();
    this.emit('event', { type: 'playbooks' });
    return p;
  }

  /**
   * Deletes one of the user's playbooks. Its rules and suggestions move to `moveTo` first (Work style unless chosen);
   * the file is kept beside the others as `<id>.md.deleted-<time>`, so notes written in it are not lost.
   */
  deletePlaybook(id: DomainId, moveTo: DomainId = FALLBACK) {
    deletable(this.db, id);
    if (moveTo === id) throw new CoreError(400, 'choose another playbook for its rules');
    playbookDef(this.db, moveTo);
    this.store.syncFromDisk();
    const ts = this.clock().toISOString();
    this.store.move(this.store.list(id).map((r) => r.id), moveTo, ts);
    tx(this.db, () => {
      this.db.prepare('UPDATE candidates SET domain = ? WHERE domain = ?').run(moveTo, id);
      // Rules removed from the file by hand keep their history under the playbook that still exists.
      this.db.prepare('UPDATE rules_meta SET domain = ? WHERE domain = ?').run(moveTo, id);
    });
    const f = this.store.file(id);
    if (existsSync(f)) renameSync(f, `${f}.deleted-${this.clock().getTime()}`);
    dropPlaybook(this.db, id);
    this.changed();
    this.emit('event', { type: 'playbooks' });
    this.emit('event', { type: 'candidates' });
    return { movedTo: moveTo };
  }

  /** A playbook as one readable file to give away or take to another computer (playbooks/transfer.ts). */
  async exportPlaybook(id: DomainId): Promise<ExportedPlaybook> {
    await needFolders(knownProjects(this.db)); // project rules are named by their repo's GitHub name
    this.store.syncFromDisk(); // edited by hand since
    return exportPlaybook(playbookDef(this.db, id), this.store.list(id));
  }

  /** Every playbook with rules, each as its own file. */
  async exportPlaybooks(): Promise<(ExportedPlaybook & { id: DomainId })[]> {
    await needFolders(knownProjects(this.db));
    this.store.syncFromDisk();
    return playbookDefs(this.db).flatMap((p) => {
      const rules = this.store.list(p.id);
      return rules.length ? [{ id: p.id, ...exportPlaybook(p, rules) }] : [];
    });
  }

  /** Puts an exported playbook's rules in the Inbox as suggestions; none is a rule before the developer accepts it. */
  async importPlaybook(text: string, o: { fileName?: string; into?: DomainId; dryRun?: boolean } = {}): Promise<ImportResult> {
    const r = importPlaybook(this.db, text, { ...o, ...(await this.importState()) });
    this.imported([r]);
    return r;
  }

  /** Several files together (the page): `dryRun` checks each on its own, otherwise all are imported or none. */
  async importPlaybooks(files: readonly ImportFile[], dryRun: boolean): Promise<CheckedFile[]> {
    const state = await this.importState();
    if (dryRun) return checkPlaybooks(this.db, files, state);
    const r = importPlaybooks(this.db, files, state);
    this.imported(r);
    return r;
  }

  /** What an import compares a file with. */
  private async importState() {
    await needFolders(knownProjects(this.db));
    this.store.syncFromDisk();
    return {
      rules: this.store.list(),
      repos: this.repos(),
      // One waiting for more quotes is not in the Inbox yet: the same rule in a file is worth asking about.
      waiting: new Set(this.candidates().waiting.map((c) => c.id)),
      now: this.clock(),
    };
  }

  private imported(results: readonly ImportResult[]): void {
    if (!results.some((r) => r.ids.length)) return;
    this.changed();
    this.emit('event', { type: 'playbooks' });
    this.emit('event', { type: 'candidates' });
  }

  /**
   * What onboarding's "Your playbooks" step shows: the playbooks suggested from what the user said, and each playbook
   * with how much was filed in it and how many of their projects point to it (null: no project trait does).
   * `chosen`: the user already saved this step once (onboarding resumed), so the playbooks still here are ones they kept.
   */
  startingPlaybooks() {
    const traits = this.knownRoots().map((r) => traitsOf(r));
    const count = new Map<DomainId, number>();
    for (const x of [...listCandidates(this.db, 'pending'), ...this.store.list()]) count.set(x.domain, (count.get(x.domain) ?? 0) + 1);
    return {
      chosen: this.getSetting('playbooks:chosen') === '1',
      suggestions: this.playbookSuggestions(),
      playbooks: playbookDefs(this.db).map((p) => {
        const fit = PROJECT_FIT[p.id];
        return { id: p.id, title: p.title, core: p.core, builtin: p.builtin, count: count.get(p.id) ?? 0, projects: fit ? traits.filter((ts) => hasAny(ts, fit)).length : null };
      }),
    };
  }

  /** Onboarding's playbook choices were saved: a resumed onboarding must not undo them. */
  markPlaybooksChosen() {
    this.setSetting('playbooks:chosen', '1');
  }

  /** Suggested playbooks waiting for a decision, with the rules each would take (those still there). */
  playbookSuggestions() {
    const rules = new Map(this.store.list().map((r) => [r.id, r]));
    const pending = new Map(listCandidates(this.db, 'pending').map((c) => [c.id, c]));
    return suggestions(this.db)
      .filter((s) => s.status === 'pending')
      .map((s) => ({
        ...s,
        items: s.items
          .map((i) => {
            // A candidate accepted since keeps its id as a rule, so either kind is looked up in both.
            const x = rules.get(i.id) ?? pending.get(i.id);
            return x ? { ...i, text: x.text, domain: x.domain } : null;
          })
          .filter((x) => !!x),
      }))
      .filter((s) => s.items.length >= 2);
  }

  /** Accepts a suggested playbook (optionally renamed): it is created and its rules move in. Or turns it down for good. */
  decidePlaybookSuggestion(id: string, d: { kind: 'accept' | 'reject' } & Partial<PlaybookInput>) {
    const all = suggestions(this.db);
    const s = all.find((x) => x.id === id && x.status === 'pending');
    if (!s) throw new CoreError(404, 'no such suggestion');
    let playbook: PlaybookDef | null = null;
    if (d.kind === 'accept') {
      playbook = addPlaybook(this.db, { title: d.title ?? s.title, covers: d.covers ?? s.covers, when: d.when ?? s.when }, this.clock());
      const to = playbook.id;
      // Either kind: a candidate accepted since is a rule with the same id now.
      this.store.move(s.items.map((i) => i.id), to, this.clock().toISOString());
      tx(this.db, () => {
        // A combined rule takes what it was written from along.
        const q = this.db.prepare("UPDATE candidates SET domain = ? WHERE (id = ? OR related_to = ?) AND status = 'pending'");
        for (const i of s.items) q.run(to, i.id, i.id);
      });
    }
    saveSuggestions(this.db, all.map((x) => (x.id === id ? { ...x, status: d.kind === 'accept' ? 'accepted' : 'rejected', title: playbook?.title ?? x.title } : x)));
    this.changed();
    this.emit('event', { type: 'playbooks' });
    this.emit('event', { type: 'candidates' });
    return { playbook };
  }

  /**
   * Saves one section of a playbook from the section editor: its rules as text and scope, ids kept out of sight. What
   * the editor opened with tells what the user did from what changed meanwhile: `seen`, the ids then (a rule not among
   * them was added since, and is kept), and `was`, their texts by id (one that reads differently now is not written over).
   */
  putSection(domain: DomainId, type: RuleType, items: { id?: string; text: string; scope: Scope; paths?: string[] }[], o: { seen?: readonly string[]; was?: Readonly<Record<string, string>> } = {}) {
    this.store.syncFromDisk(); // hand-added rules get their ids, so the ones left out are known below
    const before = new Map(this.store.list(domain).filter((r) => r.type === type).map((r) => [r.id, r]));
    const changed = (id: string | undefined) => id !== undefined && o.was?.[id] !== undefined && before.get(id)?.text !== o.was[id];
    if (items.some((i) => changed(i.id))) throw new CoreError(409, CHANGED_MEANWHILE);
    const listed = new Set(items.map((i) => i.id));
    const added = o.seen ? [...before.values()].filter((r) => !o.seen!.includes(r.id) && !listed.has(r.id)) : [];
    const checked = [...items, ...added].map((i) => {
      // A changed scope is checked as editRule does (a project must be one they worked in); an unchanged one is kept,
      // even for a repo removed since, so saving a section never fails on a row the user did not touch.
      const was = i.id ? before.get(i.id) : undefined;
      const scope = was && was.scope === i.scope ? i.scope : this.normalizeScope(i.scope);
      return { ...i, scope: redundantScope(domain, scope) ? ('global' as Scope) : scope };
    });
    const out = this.store.setSection(domain, type, checked, this.clock());
    this.changed();
    const kept = new Set(out.map((r) => r.id));
    // A row removed in the editor is a deleted rule: learning must not suggest it again.
    const dropped = [...before.values()].filter((r) => !kept.has(r.id));
    if (dropped.length) this.forgetRules(dropped);
    return out;
  }

  /** Saves a playbook's whole file from the text editor. `was`: the text it opened with, not written over once it changed. */
  putPlaybook(domain: DomainId, markdown: string, was?: string) {
    this.store.syncFromDisk(); // as playbooks() does before it hands out the text; rules added by hand get their ids
    const f = this.store.file(domain);
    if (was !== undefined && was !== (existsSync(f) ? readFileSync(f, 'utf8') : '')) throw new CoreError(409, CHANGED_MEANWHILE);
    const before = this.store.list(domain);
    writeFileAtomic(f, markdown);
    const r = this.store.syncFromDisk();
    this.changed();
    // A rule taken out here is a deleted one, as in putSection; one whose line only lost its note is still there.
    const now = this.store.list(domain);
    const dropped = before.filter((x) => !now.some((y) => y.id === x.id || y.text === x.text));
    if (dropped.length) this.forgetRules(dropped);
    return r;
  }

  /**
   * What an apply would write now. Kept until something changes it (changed()) or for CACHE_TTL_MS, for the files
   * rules go to, which can change outside JustLikeMe; requests while it is built share it. `fresh` (before writing)
   * builds it again: a playbook edited by hand since must be what gets written.
   */
  async applyPlan(o: { fresh?: boolean } = {}): Promise<ApplyChange[]> {
    await needFolders(knownProjects(this.db));
    const hit = this.planCache;
    if (!o.fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
    const agents = Object.fromEntries(AGENT_KEYS.map((k) => [k, this.config.agents[k].rules]));
    const value = Promise.resolve(
      plan(this.store, {
        minConfidence: this.config.minConfidence,
        writeTrackedFiles: this.config.writeTrackedFiles,
        projects: this.knownRoots(),
        leftOut: ((out) => (root: string) => out(root) !== null)(leftOutMatcher(this.db)),
        agents,
        opencodeFallback: this.config.agents.opencode.claudeFallback,
        held: health.held(this.db),
      }),
    );
    const entry = { at: Date.now(), value };
    this.planCache = entry;
    // A failed plan is not kept.
    value.catch(() => this.planCache === entry && (this.planCache = undefined));
    return value;
  }
  private planCache?: { at: number; value: Promise<ApplyChange[]> };
  /** Applies the plan; with `agents`, only the files those agents read (and the skill source they share). */
  async apply(agents?: readonly AgentChoice[], planned?: ApplyChange[]) {
    const changes = planned ?? (await this.applyPlan({ fresh: true }));
    const chosen = agents ? forAgents(changes, agents, { opencodeFallback: this.config.agents.opencode.claudeFallback }) : changes;
    let r;
    try {
      r = { ...applyChanges(chosen), changed: chosen.filter((c) => !c.error).length };
    } finally {
      this.changed(); // the files are different now
    }
    // From now on, saying one of these rules again to an agent that got it means it did not follow it (health.ts).
    // An empty applyId: nothing could be written, so no agent got anything.
    if (r.applyId) {
      this.noteFirstSent(r.applyId);
      // What an undo kept back is sent now, or was asked for.
      deleteSetting(this.db, UNDONE);
      const failed = new Set(r.failed.map((f) => f.target));
      const unwritten = chosen.filter((c) => failed.has(c.target));
      for (const k of AGENT_KEYS)
        if (this.config.agents[k].rules && (!agents || agents.includes(k))) health.markApplied(this.db, this.rulesIn(k, unwritten), r.applyId, this.clock(), [sourceOf(k).agent]);
      // Written for every agent, the held rules are out of all their files now.
      if (!agents) health.unmarkApplied(this.db, [...health.held(this.db)]);
    }
    this.emit('event', { type: 'candidates' });
    return r;
  }
  /**
   * Puts our skills where something else by that name is in the way (the Apply page's Replace), as an apply of its own:
   * undoing it puts the old ones back. The rules in them count as applied already: the skipped apply marked them.
   */
  async replaceSkills(targets: readonly string[]): Promise<{ applyId: string; failed: { target: string; reason: string }[] }> {
    const changes = replacements(await this.applyPlan({ fresh: true }), targets);
    try {
      return applyChanges(changes);
    } finally {
      this.changed();
      this.emit('event', { type: 'candidates' });
    }
  }
  /** Puts an apply's files back; `skipped` are the ones it left (a later apply wrote them again, or they were edited). */
  async undoApply(applyId: string): Promise<{ skipped: string[]; held: number }> {
    // Undo writes back into project files: never while macOS is asking about their folders (folders.ts).
    await needFolders(knownProjects(this.db));
    const files = applyRecord(applyId)?.entries.length ?? 0;
    const { skipped } = undo(applyId);
    // Rules count as no longer applied only if every file went back: a newer apply that kept a target still has them.
    if (!skipped.length) health.forgetApply(this.db, applyId, this.firstSent()[applyId]);
    const held = this.config.review === 'auto' || this.config.autoApply ? this.keepUndone(applyId, skipped.length < files) : 0;
    this.changed();
    this.emit('event', { type: 'candidates' });
    return { skipped, held };
  }

  /**
   * "Decide for me" and `autoApply` apply by themselves, so an undo there would not last. The rules the apply
   * sent for the first time are held back, where the user sees them and can send them again; what else it changed (a
   * rule reworded or taken out) has no such place, so nothing is applied by itself until there is something else to send.
   * Returns how many rules are held back now.
   */
  private keepUndone(applyId: string, undone: boolean): number {
    if (!undone) return 0; // every file was left as it is
    const held = health.held(this.db);
    const rules = new Set(this.store.list().map((r) => r.id));
    const first = (this.firstSent()[applyId] ?? []).filter((id) => rules.has(id) && !held.has(id));
    for (const id of first) health.hold(this.db, id, true, this.clock());
    this.setSetting(UNDONE, this.sentMark());
    return first.length;
  }

  private firstSent(): Record<string, string[]> {
    return (this.saved(FIRST_SENT) as Record<string, string[]> | null) ?? {};
  }

  /** Before markApplied: which rules this apply put into an agent's file that no agent ever had. */
  private noteFirstSent(applyId: string): void {
    const lines = appliedLines(applyRecord(applyId)!).added;
    const first = health.notApplied(this.db, this.sent()).filter((x) => x.change === 'new' && lines.has(ruleLine(x.rule))).map((x) => x.rule.id);
    const kept = Object.entries(this.firstSent()).slice(1 - FIRST_SENT_KEPT);
    this.setSetting(FIRST_SENT, JSON.stringify(Object.fromEntries([...kept, [applyId, first]])));
  }

  /** What an apply sends, as one short mark: the rules, the playbooks they are in, and which agents get them. */
  private sentMark(): string {
    const { agents, writeTrackedFiles } = this.config;
    const rules = this.sent().map((r) => [r.id, r.domain, r.type, r.scope, r.text, r.paths ?? []]);
    const defs = playbookDefs(this.db).map((p) => [p.id, p.title, p.covers, p.when]);
    return createHash('sha1').update(JSON.stringify([rules, defs, AGENT_KEYS.map((k) => [agents[k].rules, agents[k].claudeFallback]), writeTrackedFiles])).digest('hex');
  }

  /** The last apply was undone while rules are applied by themselves, and there is nothing else to send since. */
  private undoStands(): boolean {
    const mark = this.getSetting(UNDONE);
    return mark !== undefined && mark === this.sentMark();
  }

  /**
   * The rules an agent has after an apply: all that are sent, unless a file it reads rules from could not be written
   * (`unwritten`, the changes that failed). Then only the ones in the files it does have: the others never reached it.
   */
  private rulesIn(agent: AgentKey, unwritten: ApplyChange[]): Rule[] {
    const readers = { opencodeFallback: this.config.agents.opencode.claudeFallback };
    if (!forAgents(unwritten.filter((c) => RULE_FILES.has(c.kind)), [agent], readers).length) return this.sent();
    const files = managedTargets().flatMap(({ target, kind }): ApplyChange[] => (RULE_FILES.has(kind) ? [{ target, kind, before: null, after: readOrNull(target) ?? '', agent: agentOf(target) }] : []));
    const lines = new Set(forAgents(files, [agent], readers).flatMap((c) => ruleLines(c).added));
    return this.sent().filter((x) => lines.has(ruleLine(x)));
  }

  /** The rules an apply writes: confident enough, and not held back. */
  private sent(): Rule[] {
    const held = health.held(this.db);
    return this.store.list().filter((r) => r.confidence >= this.config.minConfidence && !held.has(r.id));
  }

  /**
   * The Apply page's rules, from the plan's own files: each rule going into an agent's file (where it was not, or once
   * more, as for a new project), with where it goes; each line coming out (a held rule, an agent turned off, an old
   * wording); and the rules held back. `change` says why a rule goes out: new, reworded since it was applied, or only
   * a new place (`more`). A rule an agent lacks because its file cannot be written is listed too (`blocked`): it stays not applied
   * until the file is put right (the plan's change says what is wrong with it).
   */
  async applyRules(): Promise<ApplyRules> {
    const value = await this.writableRules();
    const stuck = (await this.applyPlan()).filter((c) => c.error && !LEFT_ALONE.has(c.error) && RULE_FILES.has(c.kind));
    if (!stuck.length) return value;
    const listed = new Set(value.going.map((g) => g.rule.id));
    const why = new Map(health.notApplied(this.db, this.sent()).map((x) => [x.rule.id, x.change]));
    const more = new Map<string, ApplyRules['going'][number]>();
    for (const k of AGENT_KEYS) {
      const mine = this.config.agents[k].rules ? stuck.filter((c) => c.agent === k) : [];
      if (!mine.length) continue;
      const has = new Set(this.rulesIn(k, mine).map((x) => x.id));
      const { home, projectRules } = agentByKey(k);
      /** Whether the file is one this rule goes into. */
      const holds = (c: ApplyChange, x: Rule) => {
        const everywhere = parseScope(x.scope).kind === 'global';
        return isInside(home(), c.target) ? everywhere || projectRules === 'in-global' : !everywhere && appliesTo(x.scope, projectOf(c.target).root ?? '');
      };
      for (const x of this.sent()) {
        if (listed.has(x.id) || has.has(x.id) || !mine.some((c) => holds(c, x))) continue;
        const g = more.get(x.id) ?? { rule: x, change: why.get(x.id) ?? 'more', agents: [], blocked: true as const };
        more.set(x.id, { ...g, agents: [...g.agents, k] });
      }
    }
    return { ...value, going: [...value.going, ...more.values()] };
  }

  /** The rules the next apply can write or take out (applyRules without the ones whose file is in the way). */
  private async writableRules(): Promise<ApplyRules> {
    // Worked out once per plan (the status asks on every refresh): whatever changes it (a rule, a hold, an apply) goes
    // through changed(), which drops the plan.
    const planned = this.applyPlan();
    const hit = this.rulesCache.get(planned);
    if (hit) return hit;
    const value = pendingRules(await planned, {
      rules: this.store.list(),
      held: health.held(this.db),
      notApplied: health.notApplied(this.db, this.sent()),
      leftOut: ((out) => (root: string) => out(root) !== null)(leftOutMatcher(this.db)),
      config: this.config,
    });
    this.rulesCache.set(planned, value);
    return value;
  }
  private rulesCache = new WeakMap<Promise<ApplyChange[]>, ApplyRules>();

  /**
   * What an earlier apply did, rule by rule, from its record (each file's content before and after): the rules it put
   * into agents' files and the ones it took out, each with the agents. A line is matched
   * to a rule by its current wording; one since reworded or deleted is given as written.
   */
  appliedRules(applyId: string): { added: AppliedLine[]; removed: AppliedLine[] } {
    const m = applyRecord(applyId);
    if (!m) throw new CoreError(404, 'unknown apply');
    const byLine = new Map(this.store.list().map((r) => [ruleLine(r), r]));
    const { added, removed } = appliedLines(m);
    const lines = (xs: Map<string, AgentChoice[]>): AppliedLine[] =>
      [...xs].map(([l, agents]) => {
        const rule = byLine.get(l);
        return { text: rule?.text ?? lineText(l), ...(rule ? { rule } : {}), agents };
      });
    return { added: lines(added), removed: lines(removed) };
  }

  /** Holds a rule back from the agents (it stays in its playbook), or sends it again: either on the next apply. */
  holdRule(id: string, on: boolean): Rule & { held?: true } {
    const rule = this.store.list().find((r) => r.id === id);
    if (!rule) throw new CoreError(404, 'unknown rule');
    health.hold(this.db, id, on, this.clock());
    this.changed();
    this.emit('event', { type: 'candidates' });
    return on ? { ...rule, held: true } : rule;
  }

  // ---- rules that repeat or contradict each other (distill/overlaps.ts) ----
  /** Among the rules agents get: a held one is not in their files. */
  ruleOverlaps(): Overlaps {
    const o = overlaps(this.db, this.sent());
    // Both checks turned off (Settings → Prompts): nothing to compare.
    const say = sayWith(this.config.prompts);
    return say('comparing.merge') || say('comparing.conflicts') ? o : { ...o, uncompared: 0 };
  }

  /**
   * Compares the rules now (the Apply page's button) instead of after the next learning run: a model call when a rule
   * is new or changed, recorded in Activity for its cost.
   */
  compareNow() {
    return this.track(this.compare());
  }

  private async compare(): Promise<{ ok: true } | { ok: false; reason: 'running' | 'budget' } | { ok: false; reason: 'failed'; error: string; problem: RunProblem }> {
    if (this.getSetting('onboarded') !== '1') throw new CoreError(409, 'finish setup first'); // nothing is sent before that
    if (this.distilling || this.comparing) return { ok: false, reason: 'running' };
    if (this.spending().over) return { ok: false, reason: 'budget' };
    this.comparing = true;
    const r = startRun(this.db, COMPARE_TASK, { agent: this.config.agent, manual: true, agentCalled: true });
    const metered = this.metered(r);
    try {
      const guard = this.withinBudget(metered.run, () => metered.usage().costUsd ?? 0);
      const { error } = await compareRules(this.db, this.config.agent, guard.run, () => this.sent(), { model: this.config.model, say: sayWith(this.config.prompts), asked: true });
      finishRun(this.db, r.id, { status: error ? 'failed' : 'done', error, modelUsage: metered.usage(), output: ((o) => `${o.merges.length} to merge, ${o.clashes.length} contradictions\n`)(this.ruleOverlaps()) });
      return error ? { ok: false, reason: 'failed', error, problem: problemOf(error) } : { ok: true };
    } catch (e) {
      finishRun(this.db, r.id, { status: 'failed', error: (e as Error).message, modelUsage: metered.usage() });
      throw e;
    } finally {
      this.comparing = false;
      this.emit('event', { type: 'candidates' });
    }
  }
  private comparing = false;

  private overlapOf(id: string) {
    const o = this.ruleOverlaps();
    const x = o.merges.find((m) => m.id === id) ?? o.clashes.find((c) => c.id === id);
    if (!x) throw new CoreError(404, 'these rules have changed since they were compared');
    return x;
  }

  /**
   * Replaces rules that repeat each other with one, worded `text`: the one with the most quotes is reworded and takes
   * the others' quotes, and the others go. Unlike deleting, nothing is remembered as rejected: what was said about any
   * of them counts for the merged rule from now on.
   */
  mergeRules(overlapId: string, text: string): Rule {
    const x = this.overlapOf(overlapId);
    if ('why' in x) throw new CoreError(400, 'rules that contradict cannot be merged');
    if (!text.trim()) throw new CoreError(400, 'a rule needs some text');
    const [lead, ...rest] = [...x.rules].sort((a, b) => b.evidenceIds.length - a.evidenceIds.length || b.confidence - a.confidence) as [Rule, ...Rule[]];
    const merged: Rule = {
      ...lead,
      text: text.trim(),
      type: x.type,
      scope: mergedScope(x.rules)!,
      confidence: Math.max(...x.rules.map((r) => r.confidence)),
      updatedAt: this.clock().toISOString(),
    };
    // The merged rule is written before the others go: stopped in between, nothing said is lost.
    this.store.upsert(merged);
    this.store.addEvidence(lead.id, rest.flatMap((r) => r.evidenceIds));
    tx(this.db, () => {
      for (const r of rest) {
        this.store.remove(r.id);
        // Suggestions compared with a rule that is gone are about the merged one now.
        this.db.prepare("UPDATE candidates SET similar_to = ? WHERE similar_to = ? AND status = 'pending'").run(lead.id, r.id);
        this.db.prepare("UPDATE candidates SET conflicts_with = ? WHERE conflicts_with = ? AND status = 'pending'").run(lead.id, r.id);
      }
      // "Use it everywhere?" restates a rule in its old words: accepting one would undo the merge.
      const promo = this.db.prepare("DELETE FROM candidates WHERE promotion_of = ? AND status = 'pending'");
      for (const r of x.rules) promo.run(r.id);
      settleMerge(this.db, x, merged);
    });
    health.forgetRules(this.db, rest.map((r) => r.id));
    this.changed();
    this.emit('event', { type: 'candidates' });
    return this.store.list().find((r) => r.id === lead.id)!;
  }

  /** The developer keeps these rules as they are: not offered again. */
  keepRulesApart(overlapId: string): void {
    keepApart(this.db, this.overlapOf(overlapId));
    this.emit('event', { type: 'candidates' });
  }

  // ---- rule health (health.ts) --------------------------------------------
  /** Applied rules the user keeps saying again, and scoped rules that went stale. */
  ruleHealth(): { notFollowed: health.NotFollowed[]; stale: health.Stale[] } {
    const rules = this.store.list();
    return { notFollowed: this.notFollowedNow(rules), stale: health.stale(this.db, rules, this.repos(), this.clock()) };
  }

  /**
   * Applied rules said again (health.notFollowed), for rule health and the status count alike. A suggestion restating
   * a rule counts however few quotes it has: the waiting ones too, so the quote bar (config minQuotes) never changes
   * which rules show as not followed. A held rule is not in the agents' files, so saying it again says nothing about them.
   */
  private notFollowedNow(rules: Rule[], c = this.candidates()): health.NotFollowed[] {
    const held = health.held(this.db);
    return health.notFollowed(this.db, held.size ? rules.filter((r) => !held.has(r.id)) : rules, coveredBy([...c.pending, ...c.waiting]), this.ruleAgents());
  }

  /** The session sources of the agents the user gives rules to: only their sessions say whether rules are followed. */
  private ruleAgents(): AgentId[] {
    return AGENT_KEYS.filter((k) => this.config.agents[k].rules).map((k) => sourceOf(k).agent);
  }

  /**
   * Agent detection runs every agent's CLI, which takes a while: what was found is given at once and, once older than
   * DETECTION_TTL_MS, asked again in the background; an `agents` event says when that found something different.
   * Only the first ask ever (a restarted service starts from what it found last time, warmUp) and `fresh` (after a
   * fix) wait for it.
   */
  private detected(fresh = false): Promise<AgentStatuses> {
    return this.revalidate(this.agentDetection, async () => {
      const found = await detectLocalAgents();
      if (!this.closed) this.setSetting(AGENTS_FOUND, JSON.stringify(found));
      return found;
    }, fresh);
  }
  /** The GitHub CLI, the same way; status never waits for it (it is left out until known). */
  private ghDetected(): AgentStatus | undefined {
    void this.revalidate(this.ghDetection, detectGh, false).catch(() => undefined);
    return this.ghDetection.value;
  }
  private agentDetection: Detection<AgentStatuses> = {};
  private ghDetection: Detection<AgentStatus> = {};

  private revalidate<T>(d: Detection<T>, run: () => Promise<T>, fresh: boolean): Promise<T> {
    const start = () =>
      (d.running ??= run()
        .then((value) => {
          const was = d.value;
          d.value = value;
          d.at = Date.now();
          // The first answer counts too: status leaves gh out until it is known.
          if (JSON.stringify(was) !== JSON.stringify(value)) this.emit('event', { type: 'agents' });
          return value;
        })
        .finally(() => (d.running = undefined)));
    // Asked afresh after a change: a check already running may have started before it.
    if (fresh && d.running) return d.running.catch(() => undefined).then(start);
    if (fresh || d.value === undefined) return start();
    if (Date.now() - (d.at ?? 0) > DETECTION_TTL_MS) void start().catch(() => undefined);
    return Promise.resolve(d.value);
  }

  /** The agents found by the last run of the service, or undefined when it did not know every agent of today. */
  private agentsFoundBefore(): AgentStatuses | undefined {
    const found = this.saved(AGENTS_FOUND) as Partial<AgentStatuses> | null;
    return found && AGENT_KEYS.every((k) => typeof found[k]?.installed === 'boolean') ? (found as AgentStatuses) : undefined;
  }
  /** A setting kept as JSON, or null when there is none or it cannot be read. */
  private saved(key: string): unknown {
    try {
      return JSON.parse(this.getSetting(key) ?? 'null');
    } catch {
      return null;
    }
  }

  /**
   * Started with the daemon, so the app's first status (its splash waits for it) answers at once: the agents are the
   * ones found last time until the check started here is done, and what an apply would change follows (unapplied()).
   * What each repo is built with starts from last time too, for the Inbox's first load.
   */
  warmUp(): void {
    this.agentDetection.value ??= this.agentsFoundBefore();
    restoreTraits(this.saved(TRAITS_FOUND));
    this.counts.mayFollow = true;
    void this.detected().catch(() => undefined);
    this.ghDetected();
  }

  /** Not followed, but the user wants to give it more time: counting starts again now. */
  keepWatching(id: string): void {
    this.ruleOf(id);
    health.keepWatching(this.db, id, this.clock());
    this.changed();
    this.emit('event', { type: 'candidates' });
  }
  /** Looks stale, but the user keeps it: not offered for removal again for a while. */
  keepRule(id: string): void {
    this.ruleOf(id);
    health.keepRule(this.db, id, this.clock());
    this.changed();
    this.emit('event', { type: 'candidates' });
  }
  /**
   * The Agents page: each agent JustLikeMe knows, whether it is installed, what was read from it, the user's two
   * switches, what it gets (its files, from one plan: the same apply would write) and what is wrong with a fix for each.
   */
  async agents(planned?: ApplyChange[], fresh = false) {
    // Detection from the last minute is reused (the status poll keeps it warm); after a fix it is asked afresh.
    const [detected, changes] = await Promise.all([this.detected(fresh), planned ?? this.applyPlan()]);
    const rows = this.db.prepare('SELECT agent, COUNT(*) AS n, MAX(started_at) AS last FROM sessions GROUP BY agent').all() as { agent: string; n: number; last: string | null }[];
    const written = managedTargets();
    const readers = { opencodeFallback: this.config.agents.opencode.claudeFallback };
    // Agents on that keep Claude Code's CLAUDE.md or skills written even with Claude Code's own switch off.
    const keptBy = AGENTS.filter((a) => a.key !== 'claude' && this.config.agents[a.key].rules && a.installed())
      .filter((a) => { const r = readsClaudeNow(a, readers); return r.global || r.skills; })
      .map((a) => a.name);
    // Agents on that read another agent's global file (rulesFrom: Antigravity, Gemini CLI's GEMINI.md) keep its block written.
    const borrowers = (key: AgentKey) => AGENTS.filter((b) => b.rulesFrom === key && this.config.agents[b.key].rules && b.installed()).map((b) => b.name);
    return AGENTS.map((d) => {
      const key = d.key;
      const source = sourceOf(key);
      const read = rows.find((r) => r.agent === source.agent);
      const status = detected[key];
      const prefs = this.config.agents[key];
      const targets = targetsFor(key, changes, readers);
      const errors = forAgents(changes, [key], readers).filter((c) => c.error && c.agent !== 'shared').map((c) => ({ target: c.target, error: c.error! }));
      // JustLikeMe's own skill source and .gitignore lines go with every agent: they say nothing about when this one got rules.
      const last = written
        .map((m) => ({ ...m, before: null, after: '', agent: agentOf(m.target) }))
        .filter((m) => m.agent !== 'shared' && forAgents([m], [key], readers).length)
        .map((m) => m.at).sort().at(-1) ?? null;
      const problems = agentProblems({
        d,
        installed: status.installed,
        rulesOn: prefs.rules,
        isLearner: this.config.agent === key,
        loggedIn: status.loggedIn,
        signInHint: status.hint,
        noCli: !!status.noCli,
        undecidedFallback: key === 'opencode' && !prefs.claudeFallback && !existsSync(join(d.home(), 'AGENTS.md')),
        ownSkills: ownSkillCopies(d),
        targets: prefs.rules ? targets : [],
        errors: prefs.rules ? errors : [],
      });
      return {
        key,
        name: d.name,
        ...status,
        runsLearning: d.runsLearning,
        sessions: read?.n ?? 0,
        lastSessionAt: read?.last ?? null,
        lastAppliedAt: last,
        readsFrom: join(source.home(), source.sessionsDir),
        targets,
        problems,
        ...(key === 'claude' ? { keptBy } : borrowers(key).length ? { keptBy: borrowers(key) } : {}),
        ...(key === 'opencode' ? { opencodeMode: opencodeMode(prefs.claudeFallback) } : {}),
        ...prefs,
      };
    });
  }

  /** Files a rule's path patterns match where its scope reaches, and patterns suggested from its quotes' edited files. */
  async pathMatches(scope: Scope, paths: readonly string[], evidenceIds: readonly string[]) {
    const rows = evidenceIds.length
      ? (this.db.prepare(`SELECT files FROM evidence WHERE files IS NOT NULL AND id IN (${evidenceIds.map(() => '?').join(',')})`).all(...evidenceIds) as { files: string }[])
      : [];
    const files = rows.flatMap((r) => JSON.parse(r.files) as string[]);
    const matches = paths.length ? await matchPaths({ scope, paths, roots: this.knownRoots() }) : { files: 0, projects: [] };
    return { ...matches, suggestions: suggestPaths(files).filter((p) => !paths.includes(p)) };
  }

  /** One agent's entry (after a fix). */
  private async agent(key: AgentKey) {
    return (await this.agents(undefined, true)).find((a) => a.key === key)!;
  }

  /** Carries out a fix the agent page offers for one of its problems (agents/problems.ts). */
  async fixAgent(key: AgentKey, problem: ProblemId, fix: string) {
    // Detection from the last minute is enough to check the fix is offered; the entry returned after it is fresh.
    const current = (await this.agents()).find((a) => a.key === key)!.problems.find((p) => p.id === problem);
    if (!current || !current.fixes.includes(fix)) throw new CoreError(409, `${problem} has no fix "${fix}" for ${key} now`);
    if (problem === 'opencode-fallback') this.putConfig({ agents: { opencode: { claudeFallback: fix } } });
    else if (problem === 'skills-twice') {
      const changes = skillUnlinks(join(agentByKey(key).home(), 'skills'));
      if (changes.length) applyChanges(changes);
    } else if (problem === 'changes-waiting') await this.apply([key]);
    this.changed();
    this.emit('event', { type: 'agents' });
    return this.agent(key);
  }

  /** The exact text a file of this agent's will have after the next apply (and has now). */
  async agentPreview(key: AgentKey, target: string): Promise<{ before: string | null; after: string }> {
    const changes = await this.applyPlan();
    const readers = { opencodeFallback: this.config.agents.opencode.claudeFallback };
    const c = forAgents(changes, [key], readers).find((x) => x.target === target && !SKILL_KINDS.has(x.kind));
    if (c) return { before: c.before, after: c.error ? (c.before ?? '') : c.after };
    const known = targetsFor(key, changes, readers).some((t) => t.path === target && t.kind !== 'skills');
    if (!known) throw new CoreError(404, 'not a file of this agent');
    const now = existsSync(target) ? readFileSync(target, 'utf8') : '';
    return { before: now, after: now };
  }

  /** Every file of this agent's that the next apply changes, by path, with its text now and after (one plan for all). */
  async agentPreviews(key: AgentKey): Promise<Record<string, { before: string | null; after: string }>> {
    const changes = await this.applyPlan();
    const readers = { opencodeFallback: this.config.agents.opencode.claudeFallback };
    const out: Record<string, { before: string | null; after: string }> = {};
    for (const c of forAgents(changes, [key], readers)) {
      // As listed on the Agents page (targetsFor): not skills, JustLikeMe's own shared files or .gitignore lines.
      if (SKILL_KINDS.has(c.kind) || c.agent === 'shared' || c.kind === 'gitignore' || c.target in out) continue;
      out[c.target] = { before: c.before, after: c.error ? (c.before ?? '') : c.after };
    }
    return out;
  }

  private ruleOf(id: string): Rule {
    const rule = this.store.list().find((r) => r.id === id);
    if (!rule) throw new CoreError(404, 'unknown rule');
    return rule;
  }
  applies() {
    return listApplies();
  }

  // ---- runs ---------------------------------------------------------------
  /** Newest runs first; `task` filters exactly, or by prefix when it ends with `*`. */
  runs(limit = 50, task?: string, filter: RunFilter = {}): ShownRun[] {
    return listRuns(this.db, limit, task, filter).map(withProblem);
  }
  /** What ran in the last `days` days, for Activity's summary and task filter. */
  runSummary(days = 7) {
    return runSummary(this.db, new Date(this.clock().getTime() - days * 86400000).toISOString());
  }
  /** A run, with what became since of what it learned (`now`, by id). */
  getRun(id: string): ShownRun | undefined {
    const r = getRun(this.db, id);
    if (!r?.learned) return r && withProblem(r);
    return { ...withProblem(r), now: learnedNow(r.learned, this.db, this.store.list(), new Set(this.candidates().waiting.map((c) => c.id))) };
  }
  // ---- config, sessions ---------------------------------------------------
  /**
   * Config agentWritten as last applied differs (changed in Settings, a build from before it, or one that finds agents'
   * posts differently: AGENT_WRITTEN_DETECT): what an agent wrote is forgotten now, and every session and pull request
   * is read again, so what no longer counts as an agent's comes back. Returns whether it did anything.
   */
  private settleAgentWritten(): boolean {
    const want = JSON.stringify({ ...this.config.agentWritten, detect: AGENT_WRITTEN_DETECT });
    if (this.getSetting('agentWrittenApplied') === want) return false;
    // Posts are found again as sessions are read again, by the current detection; the comments they match go then.
    this.db.prepare('DELETE FROM agent_posts').run();
    if (this.config.agentWritten.skip) forgetAgentWritten(this.db, this.config.agentWritten);
    rereadAll(this.db);
    this.setSetting('agentWrittenApplied', want);
    return true;
  }
  putConfig(patch: unknown): Config {
    const next = mergeConfig(this.config, patch);
    const nowAuto = next.review === 'auto' && this.config.review !== 'auto';
    const keepFor = next.activityRetentionDays !== this.config.activityRetentionDays;
    const bar = next.minQuotes !== this.config.minQuotes;
    const aw = JSON.stringify(next.agentWritten) !== JSON.stringify(this.config.agentWritten);
    // What an apply writes changed (which agents get rules, the confidence bar): the status's `unapplied` follows.
    const planOf = (c: Config) => JSON.stringify([c.agents, c.minConfidence, c.writeTrackedFiles]);
    const plan = planOf(next) !== planOf(this.config);
    const learn = next.learn !== this.config.learn;
    const itself = next.autoApply !== this.config.autoApply;
    this.config = next;
    // Set by the user now: it is no longer one that went back to its default.
    const set = Object.keys((patch ?? {}) as object);
    this.configProblem = this.configProblem.filter((name) => !set.includes(name.split('.')[0]!));
    // A shorter time to keep Activity applies now, not at tomorrow's clean-up.
    if (keepFor) this.pruneActivity(true);
    if (aw && this.settleAgentWritten()) this.emit('event', { type: 'candidates' });
    this.changed();
    // A new quote bar moves suggestions between the Inbox and "waiting": the Inbox and its count follow at once.
    if (bar || plan) this.emit('event', { type: 'candidates' });
    // Switched to "decide for me": the Inbox is decided now, not at the next learning run.
    if (nowAuto) void this.autoResolve().catch(() => undefined);
    if (this.persist) saveConfig(next);
    this.scheduler.setOptions({ catchUp: next.catchUp });
    this.registerJobs();
    if (learn || itself) this.emit('event', { type: 'counts' });
    return next;
  }

  /**
   * Deletes Activity older than config activityRetentionDays (pruneRuns): once a day from the tick, or at once
   * (`now`) when that setting changes. Never fails a tick. Returns how many runs went.
   */
  pruneActivity(now = false): number {
    const at = this.clock();
    // The local day, like the month the spending is counted for (monthStart).
    const today = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
    if (!now && this.getSetting('activity:pruned') === today) return 0;
    try {
      const n = pruneRuns(this.db, this.config.activityRetentionDays, this.clock());
      this.setSetting('activity:pruned', today);
      return n;
    } catch {
      return 0;
    }
  }

  /** The sessions read so far, newest first, narrowed by search and filters, a page at a time (see sessions.ts). */
  sessions(query: SessionQuery = {}): SessionPage {
    // Sessions before the learning window with nothing saved have nothing to show.
    return listSessions(this.db, { since: resolveSince(this.config.scan.since, this.clock()), ...query });
  }
  /** One session opened: its name (Claude Code's, when it has one) and everything the user said in it, in order. */
  session(id: string) {
    const s = this.db.prepare('SELECT id, agent, project, started_at AS startedAt, ended_at AS endedAt, title FROM sessions WHERE id = ?').get(id) as
      | { id: string; agent: string; project: string; startedAt: string; endedAt: string; title: string | null }
      | undefined;
    if (!s) throw new CoreError(404, 'not found');
    const prompts = this.db.prepare('SELECT id, ts, text, context FROM evidence WHERE session_id = ? ORDER BY ts').all(id) as { id: string; ts: string; text: string; context: string | null }[];
    return { ...s, prompts };
  }
  exclude(kind: 'project' | 'session', value: string, on: boolean) {
    if (on) {
      addExclusion(this.db, kind, value);
      pruneCandidates(this.db);
      forgetLearned(this.db, new Set([...listCandidates(this.db), ...this.store.list(), ...suggestions(this.db)].map((r) => r.id)));
    } else removeExclusion(this.db, kind, value);
    this.changed();
  }
  markOnboarded() {
    this.setSetting('onboarded', '1');
    void this.autoResolve().catch(() => undefined); // "decide for me" was already on: what setup learned waited for this
  }

  /**
   * "Decide for me" (config `review: 'auto'`), for someone who does not want to review: accepts every suggestion
   * ready for review (promotions first), merges the ones an accepted rule already covers into it, creates the
   * suggested playbooks, takes the firmer wording for rules that are not followed, then applies. Left for the user:
   * contradictions (judgment calls; flipping a rule silently can do harm), imported rules (not the user's own words) and stale rules (removing is theirs to do).
   * Recorded as an `auto-review` run listing what it did (one that ran by itself and did nothing is not); every rule can
   * be deleted and every apply undone, which lasts (keepUndone).
   * `now`: once, from the Inbox's "Decide for me" button, whatever the setting.
   */
  autoResolve(o: { now?: boolean } = {}): Promise<RunRecord | null> {
    if (this.closed || (!o.now && this.config.review !== 'auto') || this.getSetting('onboarded') !== '1') return Promise.resolve(null);
    // One pass at a time: a request while one runs gets that pass's outcome, and the pass looks once more before it
    // applies, so suggestions learned meanwhile are decided too.
    if (this.resolving) this.resolveAgain = true;
    if (o.now) this.resolveAsked = true;
    this.resolving ??= this.track(this.resolveNow().finally(() => ((this.resolving = null), (this.resolveAsked = false))));
    return this.resolving;
  }
  /** The user asked for the pass going on: it applies even what they undid before, and is always recorded. */
  private resolveAsked = false;
  private resolving: Promise<RunRecord> | null = null;
  private resolveAgain = false;
  /** While a pass decides, the per-decision "candidates" events are held back; one goes out at the end. */
  private quietCandidates = false;

  override emit(name: string | symbol, ...args: unknown[]): boolean {
    if (this.quietCandidates && name === 'event' && (args[0] as { type?: string } | undefined)?.type === 'candidates') return false;
    return super.emit(name, ...args);
  }

  private async resolveNow(): Promise<RunRecord> {
    await new Promise((r) => setImmediate(r)); // never inside the request or job that asked for it
    let r: RunRecord | undefined;
    /** Recorded from the first thing it does. */
    const record = () => (r ??= startRun(this.db, 'auto-review', { manual: true }));
    if (this.resolveAsked) record();
    const done = { accepted: 0, merged: 0, playbooks: 0, reworded: 0, skipped: 0 };
    /** One decision; one that fails (a rule deleted meanwhile, say) is skipped and counted, not the end of the pass. */
    const attempt = <T>(f: () => T): { value: T } | undefined => {
      record();
      try {
        return { value: f() };
      } catch {
        done.skipped++;
        return undefined;
      }
    };
    this.quietCandidates = true;
    try {
      const tried = new Set<string>();
      const held = new Set<string>();
      /** What the developer typed in these quotes, pasted blocks left out. */
      const said = (ids: string[]) => getEvidence(this.db, ids).map((e) => ownWords(e.text));
      const statusOf = this.db.prepare('SELECT status FROM candidates WHERE id = ?');
      do {
        this.resolveAgain = false;
        // The Inbox is read once per pass, not once per decision. A decision changes little else, and that is
        // checked as each one's turn comes: it may have been settled meanwhile (a combined rule accepted, the user
        // deciding), and a rule accepted earlier in this pass may now cover it or contradict it (as againstRules).
        const c = this.candidates();
        const folded = foldedUnderCombined([...c.pending, ...c.waiting]);
        const paired = new Set(c.conflicts.flat());
        const queue = c.pending
          .filter((x) => !tried.has(x.id) && !folded.has(x.id) && !paired.has(x.id) && !x.conflictsRule && !x.imported)
          .sort((a, b) => Number(!!b.promotionOf) - Number(!!a.promotionOf));
        const acceptedNow: Rule[] = [];
        for (const next of queue) {
          await new Promise((r) => setImmediate(r)); // let requests through on a long Inbox
          tried.add(next.id);
          if ((statusOf.get(next.id) as { status: string } | undefined)?.status !== 'pending') continue;
          if (acceptedNow.some((r) => contradicts(r.text, next.text))) continue; // a contradiction is the user's call
          const covering =
            next.similar ??
            acceptedNow
              .filter((r) => negated(r.text) === negated(next.text))
              .map((r) => ({ r, s: similar(r.text, next.text) }))
              .filter((x) => x.s >= SIMILAR_WORDS)
              .sort((a, b) => b.s - a.s)[0]?.r;
          if (covering) {
            if (attempt(() => this.review(next.id, { kind: 'attach', ruleId: covering.id }))) done.merged++;
            continue;
          }
          // A link, a command, a setting, a credential path or words aimed at the model, or a rule its quotes do not
          // carry (it came from the reply or paste around them): the developer reads it first.
          if (needsReview(next.text, next.type) || notTheirWords(next.text, said(next.evidenceIds))) {
            held.add(next.id);
            continue;
          }
          const rule = attempt(() => this.review(next.id, { kind: 'accept' }))?.value;
          if (rule) {
            done.accepted++;
            acceptedNow.push(rule);
          }
        }
        for (const s of this.playbookSuggestions()) {
          // A playbook's title, what it covers and when it applies go into the agents' files too: the same checks.
          if ([s.title, s.covers, s.when].some((t) => needsReview(t, 'rule'))) {
            held.add(s.id);
            continue;
          }
          if (attempt(() => this.decidePlaybookSuggestion(s.id, { kind: 'accept' }))) done.playbooks++;
        }
        const rules = new Map(this.store.list().map((x) => [x.id, x]));
        for (const f of this.ruleHealth().notFollowed) {
          const rule = rules.get(f.ruleId);
          if (!f.stronger || !rule) continue;
          // The firmer wording is model output too: the same checks as a new rule.
          if (needsReview(f.stronger, rule.type) || notTheirWords(f.stronger, said(rule.evidenceIds))) {
            held.add(f.ruleId);
            continue;
          }
          if (attempt(() => this.editRule(f.ruleId, { text: f.stronger }))) done.reworded++;
        }
      } while (this.resolveAgain);
      const left = this.candidates();
      const contradictions = left.conflicts.length + left.pending.filter((x) => x.conflictsRule).length;
      const plan = await this.applyPlan({ fresh: true });
      const waiting = plan.some((x) => !x.error);
      const undone = waiting && !this.resolveAsked && this.undoStands();
      if (waiting && !undone) record();
      const applied = waiting && !undone ? await this.apply(undefined, plan) : undefined;
      const output = [
        `${done.accepted} accepted, ${done.merged} merged into rules you have, ${done.playbooks} playbooks created, ${done.reworded} reworded`,
        contradictions ? `${contradictions} contradictions left for you` : '',
        held.size ? `${held.size} left for you to read first (links, commands, settings, credential paths, or wording not from your own messages)` : '',
        done.skipped ? `${done.skipped} skipped` : '',
        applied?.applyId ? `applied to your agents (${applied.applyId})` : applied ? `nothing could be written (${applied.failed.map((f) => `${f.target}: ${f.reason}`).join('; ')})` : undone ? 'not applied: you undid the last apply' : 'nothing new to apply',
      ].filter(Boolean).join('\n');
      if (this.resolveAsked) record();
      return r ? finishRun(this.db, r.id, { status: 'done', output: `${output}\n` }) : syntheticRun(this.clock(), 'auto-review', `${output}\n`);
    } catch (e) {
      return finishRun(this.db, record().id, { status: 'failed', error: (e as Error).message });
    } finally {
      this.quietCandidates = false;
      this.emit('event', { type: 'candidates' });
    }
  }

  /** The git repos agent sessions ran in that still exist, by root (projects.ts). */
  knownRoots(): string[] {
    const roots = new Set<string>();
    const out = leftOutMatcher(this.db);
    for (const p of knownProjects(this.db)) {
      const root = isAbsolute(p) ? projectOf(p).root : undefined;
      if (root && isDir(root) && !out(root)) roots.add(root);
    }
    return [...roots];
  }

  /** The repos left out (Sessions): nothing is learned from them and nothing written into them (see plan). */
  leftOutRepos(): string[] {
    return [...leftOutRoots(this.db)];
  }

  /** The repos a rule can be scoped to, with what they are built with (traits.ts), busiest first. */
  repos(): { root: string; name: string; github?: string; traits: string[]; sessions: number; lastAt: string }[] {
    const counts = new Map<string, { n: number; last: string }>();
    const rows = this.db.prepare('SELECT project, COUNT(*) AS n, MAX(started_at) AS last FROM sessions GROUP BY project').all() as { project: string; n: number; last: string | null }[];
    for (const r of rows) {
      const root = isAbsolute(r.project) ? projectOf(r.project).root : undefined;
      if (!root) continue;
      const cur = counts.get(root) ?? { n: 0, last: '' };
      counts.set(root, { n: cur.n + r.n, last: (r.last ?? '') > cur.last ? r.last! : cur.last });
    }
    return this.knownRoots()
      .map((root) => ({ root, name: basename(root), ...(projectOf(root).github ? { github: projectOf(root).github } : {}), traits: knownTraitsOf(root), sessions: counts.get(root)?.n ?? 0, lastAt: counts.get(root)?.last ?? '' }))
      .sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name));
  }

  /** Before the daemon closes the database: aborts every model run and stops scheduled ticks (then settled). */
  shutdown(): void {
    this.closed = true;
    clearTimeout(this.applyTimer);
    this.offFolders();
    this.closing.abort();
  }
}

/** An editor would write over what changed since it opened (another window, `jlm review`, "decide for me"). */
const CHANGED_MEANWHILE = 'This playbook changed since you opened it, so nothing was saved. Copy your text, then open it again.';

/** Bumped when agentwritten.ts finds agents' GitHub posts differently, so posts found before are found again. */
const AGENT_WRITTEN_DETECT = 3;

/** What an apply would change (Core.unapplied). */
type Unapplied = { unapplied: number; unappliedFiles: number };

/** One kind of detection (Core.revalidate): the last result, when it was found, and the check running now. */
interface Detection<T> {
  value?: T;
  at?: number;
  running?: Promise<T>;
}

/** Accepted rules and the quotes of pending suggestions that restate them (the Inbox's "already covered"). */
function coveredBy(pending: { similar?: { id: string }; evidenceIds: string[] }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of pending) if (c.similar) out.set(c.similar.id, [...(out.get(c.similar.id) ?? []), ...c.evidenceIds]);
  return out;
}

/**
 * Pending candidates folded under a pending combined rule: reviewed through it, so not counted on their own. Give it every pending suggestion, the
 * waiting ones too: a combined rule with too few quotes waits (isWaiting), while its members are listed in `pending`
 * (listCandidatesNow), and must not be counted, decided or shown as rules of their own.
 */
function foldedUnderCombined(pending: StoredCandidate[]): Set<string> {
  const combined = new Set(pending.filter((c) => c.combines).map((c) => c.id));
  return new Set(pending.filter((c) => c.relatedTo && combined.has(c.relatedTo)).map((c) => c.id));
}

/** Word overlap at or above this with an accepted rule is shown as "looks like" even without the model's say. */
const SIMILAR_WORDS = 0.4;

type RuleRef = { id: string; domain: Rule['domain']; type: Rule['type']; text: string };
const ref = (r: Rule): RuleRef => ({ id: r.id, domain: r.domain, type: r.type, text: r.text });

/** Longest quote shown on a review card; the rest is in the quotes drawer. */
const QUOTE_CHARS = 220;
/**
 * The one quote shown on a review card, so the developer sees why without opening anything: the one closest in words
 * to the rule (a bare "yes, do that" explains nothing on its own), the shorter on a tie, cut to QUOTE_CHARS.
 */
function quoteOf(evidence: { text: string }[], rule: string): string | undefined {
  const said = evidence
    .map((e) => e.text.replace(/\[(?:Image|Pasted text) #\d+[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim())
    .filter((x) => x.length >= 15);
  const best = said.map((x) => ({ x, s: similar(x, rule) })).sort((a, b) => b.s - a.s || a.x.length - b.x.length)[0]?.x;
  return best && best.length > QUOTE_CHARS ? `${best.slice(0, QUOTE_CHARS - 1).trimEnd()}…` : best;
}

/**
 * Each suggestion against the accepted rules:
 * - `conflictsRule`: the accepted rule it contradicts: the one it was marked against (conflicts_with names an accepted
 *   rule: the dedupe model said so, or the other side of a pair that disagreed was accepted), else one saying the
 *   opposite in mostly the same words (contradicts).
 * - `similar`: the accepted rule it looks like a restatement of: the one the dedupe model named (similar_to), else the
 *   closest by words above SIMILAR_WORDS; never the rule it contradicts, and never one pointing the other way ("never
 *   install on the phone" is not like "install on the phone right away", however many words they share).
 * Rules the developer said differ (not_similar) are never offered for either.
 */
function againstRules(rules: Rule[]) {
  const byId = new Map(rules.map((r) => [r.id, r]));
  return <C extends StoredCandidate>(c: C): Omit<C, 'notSimilar' | 'similarTo'> & { similar?: RuleRef; conflictsRule?: RuleRef } => {
    const not = new Set(c.notSimilar ?? []);
    const conflict = (c.conflictsWith && !not.has(c.conflictsWith) ? byId.get(c.conflictsWith) : undefined) ?? rules.find((r) => !not.has(r.id) && contradicts(r.text, c.text));
    const sameWay = (r: Rule) => negated(r.text) === negated(c.text);
    let rule = c.similarTo && !not.has(c.similarTo) && c.similarTo !== conflict?.id ? byId.get(c.similarTo) : undefined;
    if (rule && !sameWay(rule)) rule = undefined;
    if (!rule) {
      let best = SIMILAR_WORDS;
      for (const r of rules) {
        if (not.has(r.id) || r.id === conflict?.id || !sameWay(r)) continue;
        const s = similar(r.text, c.text);
        if (s >= best) [best, rule] = [s, r];
      }
    }
    const { notSimilar: _n, similarTo: _s, ...rest } = c;
    return { ...rest, ...(rule ? { similar: ref(rule) } : {}), ...(conflict ? { conflictsRule: ref(conflict) } : {}) };
  };
}
