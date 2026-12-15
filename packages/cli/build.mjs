import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/jlm.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  define: { JLM_VERSION: JSON.stringify(JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')).version) },
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); { const ew = process.emitWarning; process.emitWarning = function (w, ...a) { if (String(w?.message ?? w).includes('SQLite')) return; return ew.call(process, w, ...a); }; }" },
  logLevel: 'warning',
});

// Ship the web UI with the CLI so `jlm ui` works from npm.
import { cpSync, existsSync, rmSync } from 'node:fs';
const ui = new URL('../ui/dist/', import.meta.url);
const dest = new URL('./dist/ui/', import.meta.url);
rmSync(dest, { recursive: true, force: true });
if (existsSync(new URL('index.html', ui))) cpSync(ui, dest, { recursive: true });
else console.warn('warning: packages/ui/dist not built; `jlm ui` will have no interface');

// npm shows the package's README and ships its LICENSE only from the package folder; both live at the repository root.
// The notices cover the npm packages bundled into jlm.mjs and the web UI, and sit with the UI so Settings can show them.
import { copyFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const repo = new URL('../../', import.meta.url);
copyFileSync(new URL('LICENSE', repo), new URL('LICENSE', import.meta.url));
// Images by full URL on npm: it rewrites a relative <img src>, but not a <picture> <source srcset>.
const RAW = 'https://raw.githubusercontent.com/zestworks-io/justlikeme/main/';
const readme = readFileSync(new URL('README.md', repo), 'utf8').replace(/(src|srcset)="(?!https?:)([^"]+\.(?:png|jpe?g|gif|svg|webp))"/g, `$1="${RAW}$2"`);
writeFileSync(new URL('README.md', import.meta.url), readme);
execFileSync(process.execPath, [fileURLToPath(new URL('scripts/notices.mjs', repo)), fileURLToPath(new URL('dist/ui/THIRD_PARTY_NOTICES.txt', import.meta.url))], { stdio: 'inherit' });
