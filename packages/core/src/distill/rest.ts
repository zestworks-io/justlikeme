/**
 * Passes over what was learned (combining, comparing, playbooks, wording) look again at whatever they have not looked
 * at yet, so one whose answer never parses would be paid for again on every run. After GIVE_UP_AFTER failures over the
 * same things a pass rests: it asks again once there is something else to look at, or a day later.
 */
import { createHash } from 'node:crypto';
import { deleteSetting, getSetting, setSetting, type Db } from '../db.js';
import type { RunError } from '../runner/run.js';
import { STOP_LEARNING } from './extract.js';

const GIVE_UP_AFTER = 2;
const REST_MS = 86_400_000;

/** Where a pass's failures are kept, next to the setting that holds what it has looked at. */
const keyOf = (pass: string) => `${pass}:failed`;
const digest = (of: readonly string[]) => createHash('sha1').update(JSON.stringify([...of].sort())).digest('hex');

/** `of`: what the pass would look at now (the agent and model count too: another one may well manage). */
export function resting(db: Db, pass: string, of: readonly string[], now: Date): boolean {
  const f = JSON.parse(getSetting(db, keyOf(pass)) ?? 'null') as { n: number; at: string; of: string } | null;
  return !!f && f.n >= GIVE_UP_AFTER && f.of === digest(of) && now.getTime() - Date.parse(f.at) < REST_MS;
}

/** Counts a failure. An error every call would hit (a limit, no sign-in, offline) says nothing about the pass. */
export function failedPass(db: Db, pass: string, of: readonly string[], now: Date, error: RunError): void {
  if (STOP_LEARNING.includes(error)) return;
  const was = JSON.parse(getSetting(db, keyOf(pass)) ?? 'null') as { n: number; of: string } | null;
  const d = digest(of);
  setSetting(db, keyOf(pass), JSON.stringify({ n: (was?.of === d ? was.n : 0) + 1, at: now.toISOString(), of: d }));
}

/** The pass got through, or is to look at everything again: its failures are forgotten. */
export const clearPass = (db: Db, pass: string): void => deleteSetting(db, keyOf(pass));
