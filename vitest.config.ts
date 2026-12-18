import { defineConfig } from 'vitest/config';

// Vitest run from the repo root runs each package as its own project, with that package's config: core's gives every
// test file a home of its own (packages/core/test/setup-home.ts), so no test writes into the real agents' files.
export default defineConfig({ test: { projects: ['packages/*'] } });
