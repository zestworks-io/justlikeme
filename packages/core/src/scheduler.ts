import { EventEmitter } from 'node:events';
import { CronExpressionParser } from 'cron-parser';
import type { RunRecord } from './runs.js';

const GAP_MS = 2 * 60_000;

interface Job {
  name: string;
  cron: string;
  fn: () => Promise<RunRecord>;
  paused: boolean;
  pauseReason?: string;
  running: boolean;
  lastRunAt?: string;
}

type Notification = { kind: 'paused'; job: string; reason: string } | { kind: 'run'; job: string; run: RunRecord };

export class Scheduler extends EventEmitter {
  private jobs = new Map<string, Job>();
  private lastTick: Date;
  private timer?: NodeJS.Timeout;

  constructor(
    private clock: () => Date,
    private opts: {
      catchUp: boolean;
      lastTick?: Date;
      /** Called with the new lastTick before a tick runs its due jobs (to persist it: a quit mid-job must not rerun it). */
      onAdvance?: (at: Date) => void;
    },
  ) {
    super();
    this.lastTick = opts.lastTick ?? clock();
  }

  setOptions(opts: Partial<{ catchUp: boolean }>): void {
    Object.assign(this.opts, opts);
  }

  add(name: string, cron: string, fn: () => Promise<RunRecord>): void {
    CronExpressionParser.parse(cron); // validate
    const prev = this.jobs.get(name);
    this.jobs.set(name, { name, cron, fn, paused: prev?.paused ?? false, pauseReason: prev?.pauseReason, running: false, lastRunAt: prev?.lastRunAt });
  }

  remove(name: string): void {
    this.jobs.delete(name);
  }

  pause(name: string, reason: string): void {
    const j = this.jobs.get(name);
    if (!j) return;
    j.paused = true;
    j.pauseReason = reason;
    this.emit('notify', { kind: 'paused', job: name, reason } satisfies Notification);
  }

  /** Resumes a job; emits 'resumed'. */
  resume(name: string): void {
    const j = this.jobs.get(name);
    if (j) {
      j.paused = false;
      j.pauseReason = undefined;
    }
    this.emit('resumed', name);
  }

  status(): { name: string; cron: string; paused: boolean; pauseReason?: string; running: boolean; lastRunAt?: string; next?: string }[] {
    const now = this.clock();
    return [...this.jobs.values()].map((j) => ({
      name: j.name,
      cron: j.cron,
      paused: j.paused,
      pauseReason: j.pauseReason,
      running: j.running,
      lastRunAt: j.lastRunAt,
      next: CronExpressionParser.parse(j.cron, { currentDate: now }).next().toDate().toISOString(),
    }));
  }

  get lastTickAt(): Date {
    return this.lastTick;
  }

  private async execute(j: Job): Promise<RunRecord> {
    const now = this.clock();
    j.running = true;
    try {
      const run = await j.fn();
      j.lastRunAt = now.toISOString();
      this.emit('notify', { kind: 'run', job: j.name, run } satisfies Notification);
      if (run.error?.startsWith('quota')) this.pause(j.name, run.error);
      return run;
    } finally {
      j.running = false;
    }
  }

  /** Why runNow would refuse the job right now, or undefined when it would run it. */
  blocked(name: string): 'unknown' | 'paused' | 'running' | undefined {
    const j = this.jobs.get(name);
    if (!j) return 'unknown';
    if (j.paused) return 'paused';
    if (j.running) return 'running';
    return undefined;
  }

  /** Manual trigger from the UI/CLI. */
  async runNow(name: string): Promise<{ ok: true; run: RunRecord } | { ok: false; reason: 'unknown' | 'paused' | 'running' }> {
    const reason = this.blocked(name);
    if (reason) return { ok: false, reason };
    return { ok: true, run: await this.execute(this.jobs.get(name)!) };
  }

  async tick(): Promise<void> {
    const now = this.clock();
    const last = this.lastTick;
    this.lastTick = now;
    try {
      this.opts.onAdvance?.(now);
    } catch (e) {
      this.emit('error-run', { job: 'tick', error: (e as Error).message });
    }
    const slept = now.getTime() - last.getTime() > GAP_MS;
    for (const j of this.jobs.values()) {
      const prev = CronExpressionParser.parse(j.cron, { currentDate: new Date(now.getTime() + 1) }).prev().toDate();
      if (prev <= last) continue; // nothing scheduled since the last tick
      if (slept && !this.opts.catchUp && now.getTime() - prev.getTime() > GAP_MS) continue;
      if (j.paused || j.running) continue;
      try {
        await this.execute(j);
      } catch (e) {
        this.emit('error-run', { job: j.name, error: (e as Error).message });
      }
    }
  }

  start(intervalMs = 60_000): void {
    this.stop();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
