/** What the CLI uses of core (the desktop sidecar has its own entry, sidecar.ts). */
export type * from './types.js';
export { getSetting, openDb } from './db.js';
export { Core } from './core.js';
export { alive, startDaemon, readDaemonInfo, runningDaemon, type DaemonInfo } from './daemon.js';
export { latestVersion, newer } from './latest.js';
export type { AppUpdateState } from './appupdate.js';
export { installQuitHandlers } from './quit.js';
export { LANGUAGES, LEARN_EVERY, MAX_SINCE_DAYS, THEMES, loadConfig } from './config.js';
export { detectAgents } from './runner/detect.js';
export { LEARNERS, type Learner } from './runner/run.js';
export { PlaybookStore } from './playbooks/store.js';
export type { ExportedPlaybook, ImportResult, SkipWhy } from './playbooks/transfer.js';
export { listApplies, type ApplyChange } from './apply/apply.js';
export { AGENTS } from './agents/descriptors.js';
export { uninstall, type UninstallResult } from './apply/uninstall.js';
export type { RunRecord } from './runs.js';
export { jlmHome } from './paths.js';
export { appliesTo } from './playbooks/scope.js';
