import { EventEmitter } from 'node:events';
import { CronExpressionParser } from 'cron-parser';
import type { RunRecord } from './runs.js';

const GAP_MS = 2 * 60_000;
/** How long a job waits after its agent's usage limit: it runs again at its first scheduled time after this. */
const LIMIT_WAIT_MS = 5 * 3_600_000;

/** A run hit the agent's usage limit, at `at`. Kept until a run gets through, so a second hit in a row says nothing new. */
export interface Limit {
  reason: string;
  at: string;
  /** The user asked to go on before the wait was over. */
  over?: true;
}

/** What a job does. `scheduled`: its time came, rather than someone asking for it. */
type Work = (o: { scheduled: boolean }) => Promise<RunRecord>;

interface Job {
  name: string;
  cron: string;
  fn: Work;
  /** Turned off by the user. */
  paused: boolean;
  limit?: Limit;
  running: boolean;
  lastRunAt?: string;
}

type Notification = { kind: 'paused'; job: string; reason: string; until?: string } | { kind: 'run'; job: string; run: RunRecord };

export interface JobStatus {
  name: string;
  cron: string;
  paused: boolean;
  pauseReason?: string;
  /** When a pause for a usage limit ends by itself; one of the user's own has none. */
  pausedUntil?: string;
  running: boolean;
  lastRunAt?: string;
  next?: string;
}

/** The daemon's log: nothing else says so when a job throws. */
const warn = (what: string, e: unknown) => console.warn(`${what} failed: ${(e as Error).message}`);

export class Scheduler extends EventEmitter {
  private jobs = new Map<string, Job>();
  private lastTick: Date;

  constructor(
    private clock: () => Date,
    private opts: {
      catchUp: boolean;
      lastTick?: Date;
      /** Called with the new lastTick before a tick runs its due jobs (to persist it: a quit mid-job must not rerun it). */
      onAdvance?: (at: Date) => void;
      /** Called when a job's usage limit starts, changes or is over (to persist it: `add` takes it back). */
      onLimit?: (job: string, limit: Limit | undefined) => void;
    },
  ) {
    super();
    this.lastTick = opts.lastTick ?? clock();
  }

  setOptions(opts: Partial<{ catchUp: boolean }>): void {
    Object.assign(this.opts, opts);
  }

  /** Adds a job (`limit`: as saved by onLimit), or changes when one runs: what it is doing right now goes on. */
  add(name: string, cron: string, fn: Work, limit?: Limit): void {
    CronExpressionParser.parse(cron); // validate
    const j = this.jobs.get(name);
    if (j) Object.assign(j, { cron, fn });
    else this.jobs.set(name, { name, cron, fn, paused: false, limit, running: false });
  }

  /** The user turns a job off or on. */
  setPaused(name: string, paused: boolean): void {
    const j = this.jobs.get(name);
    if (j) j.paused = paused;
  }

  /** The user wants the job to go on: it is on, and no longer waits for a usage limit. */
  resume(name: string): void {
    this.setPaused(name, false);
    const j = this.jobs.get(name);
    if (j?.limit) this.setLimit(j, { ...j.limit, over: true });
  }

  private setLimit(j: Job, limit: Limit | undefined): void {
    j.limit = limit;
    this.opts.onLimit?.(j.name, limit);
  }

  /** The scheduled time a pause for a usage limit ends at, or undefined when the job is not waiting for one. */
  private limitedUntil(j: Job): Date | undefined {
    if (!j.limit || j.limit.over) return undefined;
    const waited = Date.parse(j.limit.at) + LIMIT_WAIT_MS;
    const until = CronExpressionParser.parse(j.cron, { currentDate: new Date(waited - 1) }).next().toDate();
    return until > this.clock() ? until : undefined;
  }

  status(): JobStatus[] {
    const now = this.clock();
    return [...this.jobs.values()].map((j) => {
      const until = j.paused ? undefined : this.limitedUntil(j);
      return {
        name: j.name,
        cron: j.cron,
        paused: j.paused || !!until,
        pauseReason: j.paused ? 'paused by user' : until && j.limit?.reason,
        ...(until ? { pausedUntil: until.toISOString() } : {}),
        running: j.running,
        lastRunAt: j.lastRunAt,
        next: (until ?? CronExpressionParser.parse(j.cron, { currentDate: now }).next().toDate()).toISOString(),
      };
    });
  }

  private async execute(j: Job, scheduled: boolean): Promise<RunRecord> {
    const now = this.clock();
    j.running = true;
    try {
      const run = await j.fn({ scheduled });
      j.lastRunAt = now.toISOString();
      this.emit('notify', { kind: 'run', job: j.name, run } satisfies Notification);
      if (run.error?.startsWith('quota')) this.hitLimit(j, run.error);
      else if (j.limit && run.agentCalled && !run.error) this.setLimit(j, undefined);
      return run;
    } finally {
      j.running = false;
    }
  }

  private hitLimit(j: Job, reason: string): void {
    const again = !!j.limit;
    this.setLimit(j, { reason, at: this.clock().toISOString() });
    // Told once: not when it tried again and the limit still stands, nor when the user turned the job off meanwhile.
    if (again || j.paused) return;
    this.emit('notify', { kind: 'paused', job: j.name, reason, until: this.limitedUntil(j)?.toISOString() } satisfies Notification);
  }

  /** Why the job does not run by itself right now, or undefined when it would. */
  blocked(name: string): 'unknown' | 'paused' | 'running' | undefined {
    const j = this.jobs.get(name);
    if (!j) return 'unknown';
    if (j.paused || this.limitedUntil(j)) return 'paused';
    if (j.running) return 'running';
    return undefined;
  }

  /** Manual trigger from the UI/CLI. One waiting for a usage limit is tried all the same: the limit may be over. */
  async runNow(name: string): Promise<{ ok: true; run: RunRecord } | { ok: false; reason: 'unknown' | 'paused' | 'running' }> {
    const j = this.jobs.get(name);
    if (!j || j.paused || j.running) return { ok: false, reason: !j ? 'unknown' : j.paused ? 'paused' : 'running' };
    return { ok: true, run: await this.execute(j, false) };
  }

  async tick(): Promise<void> {
    const now = this.clock();
    const last = this.lastTick;
    this.lastTick = now;
    try {
      this.opts.onAdvance?.(now);
    } catch (e) {
      warn('saving when jobs last ran', e);
    }
    const slept = now.getTime() - last.getTime() > GAP_MS;
    for (const j of this.jobs.values()) {
      const prev = CronExpressionParser.parse(j.cron, { currentDate: new Date(now.getTime() + 1) }).prev().toDate();
      if (prev <= last) continue; // nothing scheduled since the last tick
      if (slept && !this.opts.catchUp && now.getTime() - prev.getTime() > GAP_MS) continue;
      if (this.blocked(j.name)) continue;
      try {
        await this.execute(j, true);
      } catch (e) {
        warn(`job ${j.name}`, e);
      }
    }
  }
}
