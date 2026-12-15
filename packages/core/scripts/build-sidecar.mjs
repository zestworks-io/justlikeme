// Builds the core daemon into a single executable (Node SEA) named for Tauri's externalBin:
//   apps/desktop/src-tauri/binaries/jlm-core-<target-triple>[.exe]
//
// The executable is a copy of a Node binary with the app injected, so that Node must be self-contained. On every
// platform it is the official nodejs.org build of the version in /.node-version (the one CI runs), downloaded once
// into the user's cache folder and checked against the release's SHASUMS256.txt: a package manager's Node
// (Homebrew's) loads its libraries from /opt/homebrew, so the app would not start on a Mac without them, nor at all
// once signed (library validation); and a CI runner's preinstalled Node would make each platform's sidecar a
// different version. JLM_SEA_NODE overrides it.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** The official Node the sidecar is built from (Node 22 LTS; the SEA blob is made by this same binary). */
const NODE_VERSION = `v${readFileSync(resolve(here, '../../../.node-version'), 'utf8').trim().replace(/^v/, '')}`;

const core = resolve(here, '..');
const out = resolve(core, '../../apps/desktop/src-tauri/binaries');
const work = join(core, 'dist-sidecar');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(out, { recursive: true });

// Tauri 2 names the target it builds for TAURI_ENV_TARGET_TRIPLE (a --target cross build); the host otherwise.
const triple = process.env.TAURI_ENV_TARGET_TRIPLE || process.env.TAURI_TARGET_TRIPLE || execFileSync('rustc', ['-vV']).toString().match(/host: (\S+)/)[1];
const exe = triple.includes('windows') ? '.exe' : '';
const target = join(out, `jlm-core-${triple}${exe}`);

/** The self-contained Node to build from (see the top of this file). */
async function seaNode() {
  if (process.env.JLM_SEA_NODE) return process.env.JLM_SEA_NODE;
  const arch = triple.startsWith('aarch64') ? 'arm64' : 'x64';
  const os = triple.includes('apple-darwin') ? 'darwin' : triple.includes('windows') ? 'win' : triple.includes('linux') ? 'linux' : undefined;
  if (!os) throw new Error(`sidecar: no official Node build for ${triple}; set JLM_SEA_NODE`);
  const name = `node-${NODE_VERSION}-${os}-${arch}`;
  const cache =
    process.platform === 'darwin' ? join(homedir(), 'Library/Caches/justlikeme-build')
      : process.platform === 'win32' ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local'), 'justlikeme-build')
        : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'justlikeme-build');
  // Windows publishes node.exe on its own (win-x64/node.exe); the others are taken out of the release tarball.
  const file = os === 'win' ? `win-${arch}/node.exe` : `${name}.tar.gz`;
  const bin = join(cache, name, os === 'win' ? 'node.exe' : 'bin/node');
  if (existsSync(bin)) return bin;
  const base = `https://nodejs.org/dist/${NODE_VERSION}`;
  const get = async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  console.log(`sidecar: downloading ${base}/${file}`);
  const [sums, download] = await Promise.all([get(`${base}/SHASUMS256.txt`), get(`${base}/${file}`)]);
  const want = sums.toString().split('\n').find((l) => l.trim().endsWith(`  ${file}`))?.split(' ')[0];
  const got = createHash('sha256').update(download).digest('hex');
  if (!want || want !== got) throw new Error(`${file}: checksum ${got} does not match SHASUMS256.txt (${want ?? 'missing'})`);
  // Unpacked in a fresh folder of its own, then moved into place, so a failed run never leaves a half-unpacked Node.
  const tmp = join(cache, `.${name}-${process.pid}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(tmp, name), { recursive: true });
  if (os === 'win') writeFileSync(join(tmp, name, 'node.exe'), download);
  else {
    writeFileSync(join(tmp, 'node.tar.gz'), download);
    execFileSync('tar', ['-xzf', join(tmp, 'node.tar.gz'), '-C', tmp, `${name}/bin/node`]);
  }
  rmSync(join(cache, name), { recursive: true, force: true });
  renameSync(join(tmp, name), join(cache, name));
  rmSync(tmp, { recursive: true, force: true });
  return bin;
}
const node = await seaNode();

await build({
  entryPoints: [join(core, 'src/sidecar.ts')],
  outfile: join(work, 'sidecar.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  logLevel: 'warning',
  define: { JLM_VERSION: JSON.stringify(JSON.parse(readFileSync(join(core, 'package.json'), 'utf8')).version) },
  banner: { js: "{ const ew = process.emitWarning; process.emitWarning = function (w, ...a) { if (String(w?.message ?? w).includes('SQLite')) return; return ew.call(process, w, ...a); }; }" },
});

// execArgvExtension "none": the signed executable ignores NODE_OPTIONS (and --node-options), so it cannot be made to run
// other code (`NODE_OPTIONS=--require evil.js`), the way Electron's RunAsNode fuse is turned off.
writeFileSync(join(work, 'sea-config.json'), JSON.stringify({ main: join(work, 'sidecar.cjs'), output: join(work, 'sea.blob'), disableExperimentalSEAWarning: true, useCodeCache: false, execArgvExtension: 'none' }));
execFileSync(node, ['--experimental-sea-config', join(work, 'sea-config.json')], { stdio: 'inherit' });
copyFileSync(node, target);
chmodSync(target, 0o755);
if (process.platform === 'darwin') execFileSync('codesign', ['--remove-signature', target]);
execFileSync('npx', ['--yes', 'postject@1.0.0-alpha.6', target, 'NODE_SEA_BLOB', join(work, 'sea.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : [])], { stdio: 'inherit', shell: process.platform === 'win32' });
if (process.platform === 'darwin') execFileSync('codesign', ['--sign', '-', target]);
console.log(`sidecar: ${target} (from ${node})`);

// The license notices for what the app ships (this Node, the npm packages, the Rust crates), served with the web UI.
execFileSync(process.execPath, [resolve(core, '../../scripts/notices.mjs'), resolve(core, '../ui/dist/THIRD_PARTY_NOTICES.txt'), '--node', '--rust', triple], { stdio: 'inherit' });
