// Writes the license notices (THIRD_PARTY_NOTICES.txt) for the third-party code a build ships (MIT, BSD, OFL and the like ask for their notice
// to travel with every copy):
//
//   node scripts/notices.mjs <out>                       # the npm packages bundled into the CLI and the web UI
//   node scripts/notices.mjs <out> --node --rust <triple> # the desktop app: also the Node it is built from, and the
//                                                        # Rust crates compiled for <triple>
//
// Each package is listed with its license and the text of its license file; identical texts are printed once.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const out = args[0];
if (!out || out.startsWith('--')) throw new Error('usage: notices.mjs <out> [--node] [--rust <triple>]');
const withNode = args.includes('--node');
const rustTriple = args.includes('--rust') ? args[args.indexOf('--rust') + 1] : undefined;

const LICENSE_FILE = /^(licen[cs]e|copying|notice)/i;
/** The package's license files, joined (several when it is dual-licensed: LICENSE-MIT and LICENSE-APACHE). */
function licenseText(dir) {
  if (!existsSync(dir)) return '';
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8').trim())
    .join('\n\n');
}

/** { name, version, license, text } for every production npm dependency in the workspace. */
function npmPackages() {
  // -r: every workspace package's dependencies (pnpm 12 lists only the root's without it). Each entry has
  // versions[] and paths[] (one per installed version).
  // The pnpm running this build (a pnpm script, or the tauri build it starts) rather than whichever is first on PATH:
  // an older global one cannot read this lockfile.
  // npm_execpath is a script for node (pnpm.cjs) or, for a standalone pnpm, the program itself.
  const exec = process.env.npm_execpath;
  const pnpm = exec && /pnpm/i.test(exec) ? (/\.[cm]?js$/.test(exec) ? [process.execPath, [exec]] : [exec, []]) : ['pnpm', []];
  const json = execFileSync(pnpm[0], [...pnpm[1], '-r', 'licenses', 'list', '--prod', '--json'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' && !pnpm[0].endsWith('.exe') && pnpm[0] !== process.execPath, maxBuffer: 64 << 20 });
  const pkgs = Object.values(JSON.parse(json)).flat().flatMap((p) =>
    (p.versions ?? [p.version]).map((version, i) => ({ name: p.name, version, license: p.license, text: licenseText((p.paths ?? [p.path])[i]) })),
  );
  // An empty list means the command's output changed shape, not that there is nothing to credit.
  if (!pkgs.length) throw new Error('notices: pnpm licenses listed no packages');
  return pkgs;
}

/** The crates compiled into the desktop app for this target (path dependencies, the app itself, left out). */
function rustCrates(triple) {
  const json = execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', triple], { cwd: join(root, 'apps/desktop/src-tauri'), encoding: 'utf8', maxBuffer: 256 << 20 });
  const meta = JSON.parse(json);
  const used = new Set(meta.resolve.nodes.map((n) => n.id));
  return meta.packages
    .filter((p) => p.source && used.has(p.id))
    .map((p) => ({ name: p.name, version: p.version, license: p.license ?? 'see its repository', text: licenseText(dirname(p.manifest_path)) || standardText(p) }));
}

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const BSD3 = `Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following
   disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote
   products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

/**
 * A crate published without a license file: the standard text of the license it declares (MIT where it may be chosen,
 * else BSD-3-Clause), under a copyright line naming its authors; any other license is named with where its source is.
 */
function standardText(p) {
  const ids = String(p.license ?? '').split(/\s+(?:OR|AND|WITH)\s+|\/|[()]/).map((x) => x.trim()).filter(Boolean);
  const who = p.authors?.length ? p.authors.map((a) => a.replace(/\s*<[^>]*>/, '')).join(', ') : `the ${p.name} authors`;
  const where = p.repository ? `\nSource: ${p.repository}` : '';
  if (ids.includes('MIT')) return `MIT License\n\nCopyright (c) ${who}\n\n${MIT}${where}`;
  if (ids.includes('BSD-3-Clause')) return `BSD 3-Clause License\n\nCopyright (c) ${who}\n\n${BSD3}${where}`;
  return `Licensed under ${p.license ?? 'its own terms'}.${where}`;
}

/** Node.js's own LICENSE (it covers the libraries built into Node too), for the version the sidecar is built from. */
async function nodeLicense() {
  const v = readFileSync(join(root, '.node-version'), 'utf8').trim().replace(/^v/, '');
  const url = `https://raw.githubusercontent.com/nodejs/node/v${v}/LICENSE`;
  // A busy runner can be refused once or twice (429, 5xx): tried three times before the build fails.
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2000 * attempt));
    try {
      const r = await fetch(url);
      if (r.ok) return { name: 'Node.js', version: v, license: 'MIT and others, below', text: (await r.text()).trim() };
      last = `HTTP ${r.status}`;
    } catch (e) {
      last = e.message;
    }
  }
  throw new Error(`${url}: ${last}`);
}

function section(title, pkgs) {
  pkgs.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  // Identical license texts (most Apache-2.0 copies, say, which differ only in line breaks) are printed once, after
  // the packages that share them.
  const byText = new Map();
  for (const p of pkgs) {
    const text = p.text || `(no license file; licensed ${p.license})`;
    const k = text.replace(/\s+/g, ' ');
    const g = byText.get(k) ?? { text, group: [] };
    g.group.push(p);
    byText.set(k, g);
  }
  let s = `${title}\n${'='.repeat(title.length)}\n\n`;
  for (const { text, group } of byText.values()) {
    s += group.map((p) => `  ${p.name} ${p.version} (${p.license})`).join('\n');
    s += `\n\n${text}\n\n${'-'.repeat(72)}\n\n`;
  }
  return s;
}

// Plain text, so it reads the same in the app's viewer, a text editor and a browser.
let doc = 'Third-party notices\n\nJustLikeMe (MIT licensed) includes the following third-party software. Each list of packages is followed by the license text they share.\n\n';
if (withNode) doc += section('Node.js (the desktop app\'s background service runs on it)', [await nodeLicense()]);
doc += section('npm packages', npmPackages());
if (rustTriple) doc += section(`Rust crates (${rustTriple})`, rustCrates(rustTriple));
mkdirSync(dirname(resolve(out)), { recursive: true });
writeFileSync(out, doc);
console.log(`notices: ${out} (${Math.round(doc.length / 1024)} KB)`);
