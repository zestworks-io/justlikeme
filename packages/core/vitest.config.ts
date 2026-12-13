import { defineConfig } from 'vitest/config';

// Tests keep vitest's 5 s default; git-heavy suites opt into a longer one (test/helpers/timeouts.ts GIT_SUITE).
// Hooks that build repos and clones get 30 s, since they run before any per-test timeout applies.
// Each test file gets a home of its own (test/setup-home.ts), so no test writes into the real agents' files.
export default defineConfig({ test: { hookTimeout: 30_000, setupFiles: ['test/setup-home.ts'] } });
