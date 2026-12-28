import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tx, type Db } from '../db.js';
import { ensureJlmHome, jlmHome } from '../paths.js';
import { type DomainId, type Rule, type Scope } from '../types.js';
import { playbookDefs, playbookIds, type PlaybookDef } from './registry.js';
import { parsePlaybook, renderPlaybook, type ParsedPlaybook } from './format.js';
import { normalizePaths } from './scope.js';
import { score } from '../distill/score.js';

interface MetaRow {
  id: string;
  domain: DomainId;
  evidence_ids: string;
  confidence: number;
  updated_at: string;
  orphan: number;
  text: string;
  type: Rule['type'];
  scope: Rule['scope'];
  paths: string | null;
}

/** A rule's path limits as stored in rules_meta (normalized JSON, or null for none). */
const pathsJson = (paths: readonly string[] | undefined): string | null => {
  const p = normalizePaths(paths);
  return p ? JSON.stringify(p) : null;
};

export class PlaybookStore {
  readonly dir: string;
  constructor(private db: Db, dir: string = join(jlmHome(), 'playbooks')) {
    this.dir = dir;
    if (resolve(dirname(dir)) === resolve(jlmHome())) ensureJlmHome();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  file(domain: DomainId): string {
    return join(this.dir, `${domain}.md`);
  }

  /** Parsed files by path, kept while the file's time and size stay the same: list() runs on every status and inbox load. */
  private parsed = new Map<string, { mtimeMs: number; size: number; p: ParsedPlaybook }>();

  private parse(f: string): ParsedPlaybook | null {
    let st;
    try {
      st = statSync(f);
    } catch {
      this.parsed.delete(f);
      return null;
    }
    const hit = this.parsed.get(f);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return structuredClone(hit.p);
    const p = parsePlaybook(readFileSync(f, 'utf8'));
    this.parsed.set(f, { mtimeMs: st.mtimeMs, size: st.size, p });
    return structuredClone(p);
  }

  private read(domain: DomainId): ParsedPlaybook {
    const f = this.file(domain);
    const p = this.parse(f);
    if (!p) return { domain, rules: [], passthrough: '', preamble: '', notes: {} };
    // A file written by hand without frontmatter: a first heading with the playbook's title is the generated one.
    const [first, ...rest] = (p.preamble ?? '').split('\n');
    const preamble = !p.title && first.trim() === `# ${this.title(domain)}` ? rest.join('\n').trim() : p.preamble;
    return { ...p, domain, preamble, rules: p.rules.map((r) => ({ ...r, domain })) };
  }

  private write(domain: DomainId, pb: Pick<ParsedPlaybook, 'rules' | 'passthrough' | 'preamble' | 'notes'>): void {
    const f = this.file(domain);
    // Defense in depth: if the current file does not survive a parse/render round trip, keep a backup first.
    if (existsSync(f)) {
      const original = readFileSync(f, 'utf8');
      const p = parsePlaybook(original);
      const withIds = p.rules.map((r, k) => ({ ...r, id: r.id || `pending-${k}` }));
      const round = renderPlaybook(domain, p.title ?? this.title(domain), withIds, p.passthrough, p);
      const strip = (l: string) => l.replace(/<!-- jlm(?::\S*)? scope=.+? -->/, '').replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim();
      const kept = new Set(round.replace(/\r\n?/g, '\n').split('\n').map(strip));
      const lost = original.replace(/\r\n?/g, '\n').split('\n').map(strip).filter((l) => l && l !== '---' && !/^(domain|title|updatedAt):/.test(l) && !kept.has(l));
      if (lost.length) copyFileSync(f, `${f}.bak-${Date.now()}`);
    }
    const tmp = f + '.tmp';
    writeFileSync(tmp, renderPlaybook(domain, this.title(domain), pb.rules, pb.passthrough, pb));
    renameSync(tmp, f);
    // Written within the same clock tick at the same size would look unchanged: forget it.
    this.parsed.delete(f);
  }

  /** The user's playbooks (registry.ts). */
  playbooks(): PlaybookDef[] {
    return playbookDefs(this.db);
  }

  private title(domain: DomainId): string {
    return playbookDefs(this.db).find((p) => p.id === domain)?.title ?? domain;
  }

  private meta(id: string): MetaRow | undefined {
    return this.db.prepare('SELECT * FROM rules_meta WHERE id = ?').get(id) as MetaRow | undefined;
  }

  private putMeta(r: Pick<Rule, 'id' | 'domain' | 'type' | 'scope' | 'text' | 'evidenceIds' | 'confidence' | 'paths'>, ts: string): void {
    this.db
      .prepare(
        `INSERT INTO rules_meta (id, domain, evidence_ids, confidence, updated_at, orphan, text, type, scope, paths) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET domain = excluded.domain, evidence_ids = excluded.evidence_ids, confidence = excluded.confidence,
           updated_at = excluded.updated_at, orphan = 0, text = excluded.text, type = excluded.type, scope = excluded.scope, paths = excluded.paths`,
      )
      .run(r.id, r.domain, JSON.stringify(r.evidenceIds), r.confidence, ts, r.text, r.type, r.scope, pathsJson(r.paths));
  }

  /** Every rule's row in one query: list() and syncFromDisk() run on hot paths (inbox, status), one query per rule was not cheap. */
  private metas(): Map<string, MetaRow> {
    return new Map((this.db.prepare('SELECT * FROM rules_meta').all() as unknown as MetaRow[]).map((m) => [m.id, m]));
  }

  list(domain?: DomainId): Rule[] {
    const domains = domain ? [domain] : playbookIds(this.db);
    const metas = this.metas();
    const out: Rule[] = [];
    for (const d of domains) {
      for (const r of this.read(d).rules) {
        const m = r.id ? metas.get(r.id) : undefined;
        out.push({
          ...r,
          evidenceIds: m ? JSON.parse(m.evidence_ids) : [],
          confidence: m ? m.confidence : 1,
          updatedAt: m?.updated_at ?? '',
        });
      }
    }
    return out;
  }

  upsert(rule: Rule): void {
    this.syncFromDisk(); // give hand-added rules real ids before rewriting the file
    const pb = this.read(rule.domain);
    const idx = pb.rules.findIndex((r) => r.id === rule.id);
    const paths = normalizePaths(rule.paths);
    const parsed = { id: rule.id, domain: rule.domain, type: rule.type, scope: rule.scope, text: rule.text, updatedAt: rule.updatedAt, ...(paths ? { paths } : {}) };
    if (idx >= 0) pb.rules[idx] = parsed;
    else pb.rules.push(parsed);
    // A rule id lives in exactly one domain file. The new file is written first: a crash in between leaves the rule
    // in two files (syncFromDisk gives the copy a new id), never in none.
    const prev = this.meta(rule.id);
    this.write(rule.domain, pb);
    if (prev && prev.domain !== rule.domain) {
      const old = this.read(prev.domain);
      this.write(prev.domain, { ...old, rules: old.rules.filter((r) => r.id !== rule.id) });
    }
    this.putMeta(rule, rule.updatedAt || new Date().toISOString());
  }

  remove(id: string): void {
    const m = this.meta(id);
    const domains = m ? [m.domain] : playbookIds(this.db);
    for (const d of domains) {
      const pb = this.read(d);
      if (pb.rules.some((r) => r.id === id)) this.write(d, { ...pb, rules: pb.rules.filter((r) => r.id !== id) });
    }
    this.db.prepare('DELETE FROM rules_meta WHERE id = ?').run(id);
  }

  addEvidence(id: string, evidenceIds: string[]): void {
    const m = this.meta(id);
    if (!m) return;
    const ids = [...new Set([...JSON.parse(m.evidence_ids), ...evidenceIds])] as string[];
    const now = new Date();
    // Scored again with the new quotes; more quotes never lower it (an accepted rule keeps its floor, review.ts).
    const ev = ids.length ? (this.db.prepare(`SELECT text, project, ts FROM evidence WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as { text: string; project: string; ts: string }[]) : [];
    const confidence = Math.max(m.confidence, score(ev, now));
    this.db.prepare('UPDATE rules_meta SET evidence_ids = ?, confidence = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(ids), confidence, now.toISOString(), id);
  }

  /** Reads user edits back from the Markdown files. */
  syncFromDisk(): { added: number; changed: number; removed: number } {
    let added = 0;
    let changed = 0;
    let removed = 0;
    const ts = new Date().toISOString();
    tx(this.db, () => {
      const metas = this.metas();
      for (const d of playbookIds(this.db)) {
        const pb = this.read(d);
        let rewrite = false;
        const seen = new Set<string>();
        for (const r of pb.rules) {
          const m = r.id ? metas.get(r.id) : undefined;
          if (!r.id || !m || seen.has(r.id)) {
            if (!r.id || seen.has(r.id)) {
              r.id = randomUUID();
              rewrite = true;
            }
            this.putMeta({ ...r, evidenceIds: m ? JSON.parse(m.evidence_ids) : [], confidence: m ? m.confidence : 1 }, ts);
            added++;
          } else if (m.text !== r.text || m.type !== r.type || m.scope !== r.scope || (m.paths ?? null) !== pathsJson(r.paths) || m.domain !== d || m.orphan) {
            this.putMeta({ ...r, evidenceIds: JSON.parse(m.evidence_ids), confidence: m.confidence }, ts);
            changed++;
          }
          seen.add(r.id);
        }
        const gone = (this.db.prepare('SELECT id FROM rules_meta WHERE domain = ? AND orphan = 0').all(d) as { id: string }[]).filter((x) => !seen.has(x.id));
        for (const g of gone) {
          this.db.prepare('UPDATE rules_meta SET orphan = 1, updated_at = ? WHERE id = ?').run(ts, g.id);
          removed++;
        }
        if (rewrite) this.write(d, pb);
      }
    });
    return { added, changed, removed };
  }

  /** Writes a playbook's file again, under its current title (after a rename). */
  retitle(domain: DomainId): void {
    if (!existsSync(this.file(domain))) return;
    this.syncFromDisk(); // hand-added rules get their ids before the file is rewritten
    this.write(domain, this.read(domain));
  }

  /**
   * Moves rules into another playbook with one rewrite per file; notes and unknown sections stay where they were.
   * The target is written first: a crash in between leaves a rule in two files, never in none.
   */
  move(ids: readonly string[], to: DomainId, ts = new Date().toISOString()): number {
    this.syncFromDisk();
    const want = new Set(ids);
    const from = new Set<DomainId>();
    for (const id of want) {
      const m = this.meta(id);
      if (m && !m.orphan && m.domain !== to) from.add(m.domain);
    }
    const sources = [...from].map((d) => ({ d, pb: this.read(d) })).filter(({ pb }) => pb.rules.some((r) => want.has(r.id)));
    if (!sources.length) return 0;
    const target = this.read(to);
    let moved = 0;
    tx(this.db, () => {
      for (const { pb } of sources) {
        for (const r of pb.rules.filter((x) => want.has(x.id))) {
          target.rules.push({ ...r, domain: to, updatedAt: ts });
          this.db.prepare('UPDATE rules_meta SET domain = ?, updated_at = ? WHERE id = ?').run(to, ts, r.id);
          moved++;
        }
      }
      this.write(to, target);
      for (const { d, pb } of sources) this.write(d, { ...pb, rules: pb.rules.filter((r) => !want.has(r.id)) });
    });
    return moved;
  }

  /**
   * Replaces the rules of one section (one rule type) with `items`, in that order: what the section editor saves. An
   * item with the id of a rule in that section keeps its history (quotes, confidence); any other item is a new rule.
   * Rules left out are dropped. The section's notes, the other sections and the rest of the file stay as they are.
   */
  setSection(domain: DomainId, type: Rule['type'], items: readonly { id?: string; text: string; scope: Scope; paths?: string[] }[], now = new Date()): Rule[] {
    this.syncFromDisk(); // hand-added rules get their ids first
    const pb = this.read(domain);
    const current = new Map(pb.rules.filter((r) => r.type === type).map((r) => [r.id, r]));
    const ts = now.toISOString();
    const kept = new Set<string>();
    const next = items.map((i) => {
      // An id sent twice (a row duplicated in the editor) keeps its history once; the copy is a new rule.
      const id = i.id && current.has(i.id) && !kept.has(i.id) ? i.id : randomUUID();
      kept.add(id);
      const paths = normalizePaths(i.paths);
      return { id, domain, type, scope: i.scope, text: i.text, updatedAt: ts, ...(paths ? { paths } : {}) };
    });
    const metas = this.metas();
    tx(this.db, () => {
      for (const r of next) {
        const m = metas.get(r.id);
        const was = current.get(r.id);
        // A rule saved unchanged keeps when it last changed.
        const same = m && was && was.text === r.text && was.scope === r.scope && pathsJson(was.paths) === pathsJson(r.paths);
        this.putMeta({ ...r, evidenceIds: m ? JSON.parse(m.evidence_ids) : [], confidence: m ? m.confidence : 1 }, same ? m.updated_at : ts);
      }
      for (const id of current.keys()) if (!kept.has(id)) this.db.prepare('UPDATE rules_meta SET orphan = 1, updated_at = ? WHERE id = ?').run(ts, id);
      this.write(domain, { ...pb, rules: [...pb.rules.filter((r) => r.type !== type), ...next] });
    });
    return this.list(domain).filter((r) => r.type === type);
  }

  /** Short content hash of a domain file, recorded with each run. */
  version(domain: DomainId): string {
    const f = this.file(domain);
    if (!existsSync(f)) return 'none';
    return createHash('sha1').update(readFileSync(f)).digest('hex').slice(0, 12);
  }
}
