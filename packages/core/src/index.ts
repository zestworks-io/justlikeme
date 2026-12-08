/** What the CLI uses of core (the desktop sidecar has its own entry, sidecar.ts). */
export type * from './types.js';
export { openDb } from './db.js';
export { Core } from './core.js';
export { startDaemon, readDaemonInfo, runningDaemon } from './daemon.js';
export { installQuitHandlers } from './quit.js';
export { loadConfig } from './config.js';
export { detectAgents } from './runner/detect.js';
export { LEARNERS, type Learner } from './runner/run.js';
export { PlaybookStore } from './playbooks/store.js';
export type { ApplyChange } from './apply/apply.js';
export { uninstall, type UninstallResult } from './apply/uninstall.js';
export type { RunRecord } from './runs.js';
export { jlmHome } from './paths.js';
