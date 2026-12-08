/**
 * Eval for what learning sends to the model: the old input (every message with the first 600 characters of the
 * agent's message before it) against the current one (batch.ts: context only for short or reacting replies, the
 * end of the agent's message, repeats sent once).
 *
 *   npx tsx scripts/eval-distill.ts                 # sizes only, over all your learnable messages (no model calls)
 *   npx tsx scripts/eval-distill.ts --run 150       # also extract from the same 150 messages: old twice, new once,
 *                                                   # then one judge call matches the three rule sets
 *
 * Reads a copy of ~/.justlikeme/jlm.db (never the live one) and the session files for the agent's full messages.
 * Model calls go through your own Claude Code, like learning does.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { batches, clip, CONTEXT_SEND, type ContextPolicy, type EvidenceBatch } from '../src/distill/batch.js';
import { extract, listCandidates } from '../src/distill/extract.js';
import { buildExtractionPrompt } from '../src/distill/prompt.js';
import { playbookDefs } from '../src/playbooks/registry.js';
import { tail } from '../src/indexer.js';
import { ownWords, splitPasted } from '../src/pasted.js';
import { jlmHome } from '../src/paths.js';
import { redact } from '../src/redact.js';
import { parseJson } from '../src/runner/ask.js';
import { runAgent, type RunRequest, type RunResult } from '../src/runner/run.js';
import { allSources } from '../src/sources/index.js';
import type { Evidence } from '../src/types.js';

const args = process.argv.slice(2);
const runN = args.includes('--run') ? Number(args[args.indexOf('--run') + 1] ?? 150) : 0;
// --ctx 400 --all-short: the context policy to try for the new input (default: the one batch.ts ships).
const policy = { chars: args.includes('--ctx') ? Number(args[args.indexOf('--ctx') + 1]) : CONTEXT_SEND, allShort: args.includes('--all-short') };
// --variants 400,600 --repeat 2: several context sizes (each with --all-short if given), each run that many times.
const variants = args.includes('--variants') ? args[args.indexOf('--variants') + 1]!.split(',').map(Number) : [policy.chars];
const repeat = args.includes('--repeat') ? Number(args[args.indexOf('--repeat') + 1]) : 1;
// --reuse-old: take the two old runs from the last eval (same sample), so a variant costs one run and the judge.
const reuseOld = args.includes('--reuse-old');
const cacheFile = join(tmpdir(), `jlm-eval-old-${runN}.json`);
const since = '2000-01-01';

/** Rough tokens: CJK characters count one each, everything else four characters a token. */
const tokens = (s: string) => {
  const cjk = (s.match(/[　-鿿＀-￯]/g) ?? []).length;
  return Math.round(cjk + (s.length - cjk) / 4);
};

// ---- a private copy of the database, with the agent's full message before each user message ----------------
const dir = mkdtempSync(join(tmpdir(), 'jlm-eval-'));
const live = join(jlmHome(), 'jlm.db');
for (const ext of ['', '-wal', '-shm']) if (existsSync(live + ext)) copyFileSync(live + ext, join(dir, 'jlm.db' + ext));
const db = openDb(join(dir, 'jlm.db'));
db.prepare('UPDATE evidence SET distilled_at = NULL').run();
db.prepare('DELETE FROM candidates').run();

type Row = Evidence & { context: string | null; session_id: string | null };
const rows = db.prepare(`SELECT * FROM evidence WHERE kind IN ('prompt','review-comment','edit') ORDER BY ts, id`).all() as unknown as Row[];

// Each session file is read by the source of the agent that wrote it (sessions.agent), not guessed from its path.
const sessions = new Map((db.prepare('SELECT id, agent, file FROM sessions').all() as { id: string; agent: string; file: string }[]).map((s) => [s.id, s]));
const full = new Map<string, string>();
const byFile = new Map<string, { agent: string; rows: Row[] }>();
for (const r of rows) {
  const s = r.session_id ? sessions.get(r.session_id) : undefined;
  // A source with sessions inside a database names them `<db>#<id>`: the database must exist.
  if (r.kind !== 'prompt' || !s || !existsSync(s.file.split('#')[0]!)) continue;
  const at = byFile.get(s.file) ?? { agent: s.agent, rows: [] };
  at.rows.push(r);
  byFile.set(s.file, at);
}
for (const [file, { agent, rows: rs }] of byFile) {
  const source = allSources().find((s) => s.agent === agent);
  if (!source) continue;
  try {
    const s = await source.parse(file);
    let last = '';
    const want = new Set(rs.map((r) => r.id));
    for (const m of s.messages) {
      if (m.role === 'assistant') last = m.text;
      else if (want.has(m.id) && last) full.set(m.id, redact(last).text);
    }
  } catch {
    /* a session file that no longer parses keeps its stored context */
  }
}

// ---- the old input: every message, the first 600 characters of the agent's message, no de-duplication --------
function oldBatches(ids?: Set<string>): EvidenceBatch[] {
  const out: EvidenceBatch[] = [];
  let cur: EvidenceBatch = { evidence: [], context: {} };
  let size = 0;
  for (const r of rows) {
    if (ids && !ids.has(r.id)) continue;
    const own = ownWords(r.text);
    if (own.trim().length < 4) continue;
    const text = clip(own);
    const ctx = (full.get(r.id) ?? r.context ?? '').slice(0, 600);
    const item = text.length + ctx.length;
    if (size + item > 60_000 && cur.evidence.length) {
      out.push(cur);
      (cur = { evidence: [], context: {} }), (size = 0);
    }
    cur.evidence.push({ id: r.id, kind: r.kind, text, project: r.project, ts: r.ts, ref: r.ref });
    if (ctx) cur.context[r.id] = ctx;
    if (own !== r.text) (cur.pasted ??= {})[r.id] = splitPasted(r.text).pasted.join('\n…\n').slice(0, 300);
    size += item;
  }
  if (cur.evidence.length) out.push(cur);
  return out;
}

// ---- the new input: what batches() sends, with contexts stored the new way (the end of the agent's message) ---
const store = db.prepare('UPDATE evidence SET context = ? WHERE id = ?');
for (const r of rows) {
  const f = full.get(r.id);
  if (f) store.run(tail(f, 1200), r.id);
}
function newBatches(ids?: Set<string>, pol: ContextPolicy = policy): EvidenceBatch[] {
  if (!ids) return batches(db, { since, context: pol });
  db.prepare('UPDATE evidence SET distilled_at = ?').run('x');
  const un = db.prepare('UPDATE evidence SET distilled_at = NULL WHERE id = ?');
  for (const id of ids) un.run(id);
  const out = batches(db, { since, context: pol });
  db.prepare('UPDATE evidence SET distilled_at = NULL').run();
  return out;
}

const promptsOf = (bs: EvidenceBatch[]) => bs.map((b) => buildExtractionPrompt(b, playbookDefs(db)));
const measure = (bs: EvidenceBatch[]) => {
  const ps = promptsOf(bs);
  return { batches: bs.length, messages: bs.reduce((n, b) => n + b.evidence.length, 0), chars: ps.reduce((n, p) => n + p.length, 0), tokens: ps.reduce((n, p) => n + tokens(p), 0) };
};

const o = measure(oldBatches());
const n = measure(newBatches());
console.log(`\nInput for learning everything (${full.size} of ${rows.length} messages matched to their session file):`);
console.log(`  old  ${o.batches} model calls, ${o.chars.toLocaleString()} chars, ~${o.tokens.toLocaleString()} tokens`);
console.log(`  new  ${n.batches} model calls, ${n.chars.toLocaleString()} chars, ~${n.tokens.toLocaleString()} tokens  (${Math.round((100 * (o.tokens - n.tokens)) / o.tokens)}% fewer tokens; context ${policy.chars} chars ${policy.allShort ? 'with every message under 200 chars' : 'with short or reacting messages'})`);

if (!runN) process.exit(0);

// ---- quality: the same sample, old twice (the model's own noise) and new once, then a judge ------------------
const learnable = rows.filter((r) => ownWords(r.text).trim().length >= 4);
// Every k-th message, so the sample spans the whole history.
const step = Math.max(1, Math.floor(learnable.length / runN));
const sample = new Set(learnable.filter((_, i) => i % step === 0).slice(0, runN).map((r) => r.id));
const ob = oldBatches(sample);
console.log(`\nSample: ${sample.size} messages. Old input ~${measure(ob).tokens.toLocaleString()} tokens.`);

let cost = 0;
const run = async (req: RunRequest): Promise<RunResult> => {
  const r = await runAgent(req);
  if (r.ok) cost += r.usage.costUsd ?? 0;
  return r;
};

async function rulesFrom(bs: EvidenceBatch[], label: string): Promise<string[]> {
  db.prepare('DELETE FROM candidates').run();
  for (const b of bs) {
    const r = await extract(db, b, 'claude', run);
    if (r.error) throw new Error(`${label}: ${r.error.message}`);
  }
  return listCandidates(db, 'pending').map((c) => `[${c.domain}/${c.type}/${c.scope.startsWith('project:') ? 'project' : c.scope}] ${c.text}`);
}

let A1: string[];
let A2: string[];
if (reuseOld && existsSync(cacheFile)) [A1, A2] = JSON.parse(readFileSync(cacheFile, 'utf8'));
else {
  A1 = await rulesFrom(ob, 'old #1');
  A2 = await rulesFrom(ob, 'old #2');
  writeFileSync(cacheFile, JSON.stringify([A1, A2]));
}
type Lost = { rule: string; needsContext: boolean; useful: boolean };
type Verdict = { pairs: { A1_A2: number; A1_B: number; A2_B: number }; onlyOld: Lost[]; onlyNew: { rule: string; useful: boolean }[] };

/** One judge call: how many rules each run shares with the others, and what only one side found. */
async function judgeRun(B: string[]): Promise<Verdict> {
  const judge = await run({
    agent: 'claude',
    jsonSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['pairs', 'onlyOld', 'onlyNew'],
      properties: {
        pairs: { type: 'object', additionalProperties: false, required: ['A1_A2', 'A1_B', 'A2_B'], properties: { A1_A2: { type: 'integer' }, A1_B: { type: 'integer' }, A2_B: { type: 'integer' } } },
        onlyOld: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['rule', 'needsContext', 'useful'], properties: { rule: { type: 'string' }, needsContext: { type: 'boolean' }, useful: { type: 'boolean' } } } },
        onlyNew: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['rule', 'useful'], properties: { rule: { type: 'string' }, useful: { type: 'boolean' } } } },
      },
    },
    prompt: [
      "Three runs extracted a developer's working rules from the same messages. A1 and A2 used the same input; B used a smaller input (less of the agent's preceding message).",
      'Two rules match when they state the same standard, even in other words.',
      '1. pairs: for each pair, how many rules of the first list have a match in the second (A1_A2: of A1 in A2; A1_B: of A1 in B; A2_B: of A2 in B).',
      "2. onlyOld: rules in A1 or A2 with no match in B (list each meaning once). needsContext: would finding it need the agent's message the developer replied to? useful: is it a durable, specific standard worth following (not a one-off task or a vague truism)?",
      '3. onlyNew: rules in B with no match in A1 or A2, with useful as above.',
      '',
      `A1:\n${A1.map((r, i) => `${i + 1}. ${r}`).join('\n')}`,
      `\nA2:\n${A2.map((r, i) => `${i + 1}. ${r}`).join('\n')}`,
      `\nB:\n${B.map((r, i) => `${i + 1}. ${r}`).join('\n')}`,
      '\nReturn only JSON.',
    ].join('\n'),
  });
  if (!judge.ok) throw new Error(`judge: ${judge.message}`);
  return parseJson(judge.text) as Verdict;
}

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '–');
const summary: string[] = [];
const oldTokens = measure(ob).tokens;
for (const chars of variants) {
  const pol = { chars, allShort: policy.allShort };
  const nb = newBatches(sample, pol);
  const saved = Math.round((100 * (oldTokens - measure(nb).tokens)) / oldTokens);
  for (let k = 1; k <= repeat; k++) {
    const B = await rulesFrom(nb, `new ${chars} #${k}`);
    const j = await judgeRun(B);
    const ctx = j.onlyOld.filter((x) => x.needsContext).length;
    summary.push(
      `context ${String(chars).padStart(4)} run ${k}: ${saved}% fewer tokens, ${String(B.length).padStart(2)} rules, ` +
        `old#1→new ${pct(j.pairs.A1_B, A1.length)}, old#2→new ${pct(j.pairs.A2_B, A2.length)}, ` +
        `only in old ${j.onlyOld.length} (needed context ${ctx}), only in new ${j.onlyNew.length}  [judge saw old#1→old#2 ${pct(j.pairs.A1_A2, A1.length)}]`,
    );
    console.log(`\n== context ${chars}, run ${k}: ${B.length} rules`);
    for (const x of j.onlyOld) console.log(`  lost ${x.useful ? '✓' : '·'}${x.needsContext ? ' ctx' : '    '} ${x.rule}`);
    for (const x of j.onlyNew) console.log(`  new  ${x.useful ? '✓' : '·'}     ${x.rule}`);
  }
}
console.log(`\nSample ${sample.size} messages; the two old runs found ${A1.length} and ${A2.length} rules.`);
for (const line of summary) console.log(line);
console.log(`\nModel cost of this eval: $${cost.toFixed(2)}`);
