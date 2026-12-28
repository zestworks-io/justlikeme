/**
 * What went wrong with a run and what to do about it, in one place for the CLI and the app. A run keeps its error as
 * "<kind>: <message>"; the app cannot import core, so the API sends this next to it (Core.runs, getRun).
 */
import type { RunError } from './run.js';

/** What to do, in plain words that hold in the app and in a terminal. A quit needs no advice. */
export const NEXT_STEP: Record<Exclude<RunError, 'cancelled'>, string> = {
  'not-installed': 'Install your agent, or choose another one in Settings → Learning.',
  'not-logged-in': 'Sign in to your agent in a terminal, then try again.',
  quota: 'Your agent is out of usage. Try again after it resets, or add credits.',
  unavailable: 'Your agent could not be reached. Check your connection, then try again.',
  budget: "This month's learning budget is used up. Raise it in Settings → Learning, or wait for next month.",
  timeout: 'Your agent took too long to answer. Try again later.',
  'bad-output': 'Your agent gave an answer that could not be read. Try again later.',
  failed: 'Your agent stopped with an error. Try again later.',
};

export interface RunProblem {
  /** Missing when the error is not one the runner knows (JustLikeMe was closed, the disk is full). */
  kind?: RunError;
  /** What the agent or JustLikeMe said, without the kind. */
  message: string;
  next?: string;
}

/** Reads a run's error. */
export function problemOf(error: string): RunProblem {
  const m = /^([a-z-]+): ([\s\S]*)$/.exec(error);
  const kind = m?.[1];
  if (kind === 'cancelled') return { kind, message: m![2]! };
  if (!kind || !Object.hasOwn(NEXT_STEP, kind)) return { message: error };
  return { kind: kind as keyof typeof NEXT_STEP, message: m![2]!, next: NEXT_STEP[kind as keyof typeof NEXT_STEP] };
}
