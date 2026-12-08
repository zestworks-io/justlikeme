/**
 * Suites that create git repos, clones and worktrees: their tests take ~1 s alone but can pass 5 s when every package
 * tests in parallel. Only these get the long timeout (vitest's 5 s default stays for everything else).
 */
export const GIT_SUITE = { timeout: 30_000 };

/** Suites that start and kill real processes (and run `ps`): the same story, under load. */
export const PROCESS_SUITE = { timeout: 30_000 };
