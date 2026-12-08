/**
 * Adds up what a batch of model calls used (a learning run makes one per batch of history plus merge passes), per
 * model, so a run can say "14 calls · 182k tokens · ≈$0.41" and break that down by model.
 */
import type { Runner } from './ask.js';
import type { ModelTokens, RunRequest } from './run.js';

interface ModelUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Estimated by the agent (Claude Code); absent when it gives none (Codex). */
  costUsd?: number;
}
export interface RunUsage extends ModelUsage {
  byModel: Record<string, ModelUsage>;
}

const empty = (): ModelUsage => ({ calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });

function add(into: ModelUsage, t: ModelTokens): void {
  into.inputTokens += t.inputTokens ?? 0;
  into.outputTokens += t.outputTokens ?? 0;
  into.cacheReadTokens += t.cacheReadTokens ?? 0;
  into.cacheWriteTokens += t.cacheWriteTokens ?? 0;
  if (t.costUsd !== undefined) into.costUsd = (into.costUsd ?? 0) + t.costUsd;
}

/** The name a call is filed under when the agent does not say which model answered. */
const requested = (req: RunRequest) => req.model || `${req.agent} default`;

/** Wraps a runner; `usage()` is the total so far. A failed call counts as a call with no tokens. */
export function meter(run: Runner): { run: Runner; usage: () => RunUsage } {
  const total: RunUsage = { ...empty(), byModel: {} };
  const model = (name: string) => (total.byModel[name] ??= empty());
  return {
    run: async (req) => {
      const r = await run(req);
      total.calls++;
      if (!r.ok) {
        model(requested(req)).calls++;
        return r;
      }
      const by = r.usage.byModel && Object.keys(r.usage.byModel).length ? r.usage.byModel : { [requested(req)]: r.usage };
      for (const [name, t] of Object.entries(by)) {
        const m = model(name);
        m.calls++;
        add(m, t);
        add(total, { ...t, costUsd: undefined });
      }
      // The call's total cost (when given) is the cost; per-model costs only break it down.
      const cost = r.usage.costUsd ?? Object.values(by).reduce<number | undefined>((s, t) => (t.costUsd === undefined ? s : (s ?? 0) + t.costUsd), undefined);
      if (cost !== undefined) total.costUsd = (total.costUsd ?? 0) + cost;
      return r;
    },
    usage: () => structuredClone(total),
  };
}
