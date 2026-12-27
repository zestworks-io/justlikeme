/**
 * Eval for comparing accepted rules (distill/overlaps.ts) and for firmer wording that must not contradict them
 * (health.ts), on your own rules:
 *
 *   npx tsx scripts/eval-overlaps.ts            # compares twice (is it stable?), and rewords the rules reworded before
 *
 * Reads a copy of ~/.justlikeme (never the live files). Four to five model calls through your own Claude Code, made
 * at the same time.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const live = process.env.JLM_HOME ?? join(process.env.HOME!, '.justlikeme');
const home = mkdtempSync(join(tmpdir(), 'jlm-eval-'));
process.env.JLM_HOME = home;
const { getSetting, openDb } = await import('../src/db.js');
const { getEvidence } = await import('../src/evidence.js');
const { compareRules, overlaps } = await import('../src/distill/overlaps.js');
const { suggestStronger } = await import('../src/health.js');
const { PlaybookStore } = await import('../src/playbooks/store.js');
const { runAgent } = await import('../src/runner/run.js');

const copy = (name: string) => {
  const dir = join(home, name);
  mkdirSync(dir);
  for (const ext of ['', '-wal']) if (existsSync(join(live, `jlm.db${ext}`))) copyFileSync(join(live, `jlm.db${ext}`), join(dir, `jlm.db${ext}`));
  cpSync(join(live, 'playbooks'), join(dir, 'playbooks'), { recursive: true });
  const db = openDb(join(dir, 'jlm.db'));
  return { db, store: new PlaybookStore(db, join(dir, 'playbooks')) };
};

const compare = async (name: string) => {
  const { db, store } = copy(name);
  const t = Date.now();
  const r = await compareRules(db, 'claude', runAgent, () => store.list());
  return { ...r, seconds: Math.round((Date.now() - t) / 1000), rules: store.list().length, ...overlaps(db, store.list()) };
};

/** The rules already reworded, in the wording they had before, asked for firmer wording again. */
const reword = async () => {
  const { db, store } = copy('reword');
  const before = JSON.parse(getSetting(db, 'rules:stronger') ?? '{}') as Record<string, { forText: string; text: string }>;
  const old = store.list().map((r) => (before[r.id]?.text === r.text ? { ...r, text: before[r.id]!.forText } : r));
  const flagged = old.filter((r) => before[r.id]?.forText === r.text).map((r) => ({ ruleId: r.id, evidenceIds: r.evidenceIds.slice(-3) }));
  const res = await suggestStronger(db, 'claude', runAgent, old, flagged as never, (ids) => getEvidence(db, ids).map((e) => e.text));
  const now = JSON.parse(getSetting(db, 'rules:stronger:v2') ?? '{}') as typeof before;
  return { ...res, rows: flagged.map((f) => ({ was: before[f.ruleId]!.forText, unchecked: before[f.ruleId]!.text, checked: now[f.ruleId]?.text })) };
};

const [a, b, w] = await Promise.all([compare('a'), compare('b'), reword()]);
for (const r of [a, b]) {
  console.log(`\n== ${r.rules} rules, ${r.seconds} s${r.error ? `, ${r.error}` : ''}: ${r.merges.length} merges, ${r.clashes.length} contradictions`);
  for (const m of r.merges) console.log(`\nMERGE [${m.type}, ${m.scope}] ${m.text}\n${m.rules.map((x) => `   - ${x.id.slice(0, 8)} [${x.domain}] ${x.text}`).join('\n')}`);
  for (const c of r.clashes) console.log(`\nCONTRADICTION ${c.why}\n${c.rules.map((x) => `   - ${x.id.slice(0, 8)} [${x.type}] ${x.text}`).join('\n')}`);
}
console.log(`\n== firmer wording: ${w.suggested} offered${w.error ? `, ${w.error}` : ''}`);
for (const r of w.rows) console.log(`\nWAS       ${r.was}\nUNCHECKED ${r.unchecked}\nCHECKED   ${r.checked || '(none offered)'}`);
process.exit(0);
