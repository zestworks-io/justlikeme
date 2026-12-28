/**
 * Export and import: a playbook as one Markdown file a person can read before importing it. Only the rules travel (text,
 * type, scope, path limits), never quotes, ids or notes. A project is named by its GitHub `owner/repo`, which finds the
 * importer's own checkout. Imported rules become suggestions in the Inbox: nothing is a rule before it is accepted.
 */
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { tx, type Db } from '../db.js';
import { listCandidates } from '../distill/extract.js';
import { CoreError } from '../errors.js';
import { projectOf } from '../projects.js';
import { redact } from '../redact.js';
import type { DomainId, Rule, RuleType, Scope } from '../types.js';
import { frontmatter, parsePlaybook, renderPlaybook, RULE_MAX, type ParsedRule } from './format.js';
import { addPlaybook, playbookDef, playbookDefs, type PlaybookDef } from './registry.js';
import { formatScope, parseScope, redundantScope, validScope } from './scope.js';

/** The frontmatter line that marks an exported file, with the format's version. */
const MARK = 'jlm-playbook';
const VERSION = '1';

export interface ExportedPlaybook {
  fileName: string;
  markdown: string;
  /** How many rules are in the file. */
  count: number;
  /** Rules left out: the project they are for has no GitHub name another computer could know it by. */
  left: { text: string; project: string }[];
  /** Rules to look at before giving the file away: something private was taken out, or a folder of this computer is named. */
  check: { text: string; why: 'redacted' | 'folder' }[];
}

/** A folder on this computer: the home folder, or an absolute path into anyone's. */
const LOCAL_PATH = /(?:^|[\s"'`(=])(?:~[/\\]|\/(?:Users|home)\/|[A-Za-z]:\\)/;
/** Secrets, emails and phone numbers out, and the home folder (it names the user) as `~`. */
const cleaned = (s: string) => redact(s.replaceAll(`${homedir()}/`, '~/')).text;

export function exportPlaybook(p: PlaybookDef, rules: readonly Rule[]): ExportedPlaybook {
  const out: ParsedRule[] = [];
  const left: ExportedPlaybook['left'] = [];
  const check: ExportedPlaybook['check'] = [];
  for (const r of rules) {
    const s = parseScope(r.scope);
    let scope: string = r.scope;
    if (s.kind === 'project') {
      const names = s.refs.flatMap((ref) => projectOf(ref).github ?? []);
      if (!names.length) {
        left.push({ text: r.text, project: s.refs.map((ref) => basename(ref)).join(', ') });
        continue;
      }
      scope = formatScope({ kind: 'project', refs: names });
    }
    const text = cleaned(r.text);
    if (/\[REDACTED:/.test(text) && text !== r.text) check.push({ text, why: 'redacted' });
    else if (LOCAL_PATH.test(text)) check.push({ text, why: 'folder' });
    out.push({ ...r, id: '', scope: scope as Scope, text });
  }
  const about = (key: string, v: string) => (v ? [`${key}: ${cleaned(v)}`] : []);
  const fileName = `${p.id}.md`;
  const markdown = renderPlaybook(p.id, cleaned(p.title), out, '', {
    exported: [`${MARK}: ${VERSION}`, ...about('covers', p.covers), ...about('when', p.when)],
    preamble: `Exported from JustLikeMe. To import it: Playbooks → Import playbook, or \`jlm import ${fileName}\`.`,
  });
  return { fileName, markdown, count: out.length, left, check };
}

/**
 * Why a rule in the file is not suggested: it is a rule already (`have`), in the Inbox or set aside there (`suggested`),
 * turned down or deleted before (`rejected`), new in a file imported with this one (`file`), for a project not on this
 * computer (`project`), or `unreadable`: its scope or paths make no sense, it is too long, or it hides text from whoever
 * reads it.
 */
export type SkipWhy = 'have' | 'suggested' | 'rejected' | 'file' | 'project' | 'unreadable';

export interface ImportResult {
  /** The playbook as the file names and describes it. */
  title: string;
  covers: string;
  when: string;
  /** Where its rules go; null (dry run only): a new playbook would be made. */
  into: { id: DomainId; title: string } | null;
  add: { type: RuleType; scope: Scope; paths?: string[]; text: string }[];
  skipped: { text: string; why: SkipWhy; project?: string }[];
  /** The suggestions made, in the order of `add` (none in a dry run). */
  ids: string[];
}

export interface ImportOptions {
  /** The file's name, shown on its suggestions. */
  fileName?: string;
  /** The playbook its rules go in, instead of the one like it here (or a new one). */
  into?: DomainId;
  dryRun?: boolean;
  /** The accepted rules. */
  rules: readonly Rule[];
  /** The repos on this computer, busiest first. */
  repos: readonly { root: string; github?: string }[];
  /** Suggestions waiting for more quotes: not in the Inbox, so they hold nothing back. */
  waiting: ReadonlySet<string>;
  /** The new rules of the files imported before this one, together with it (importPlaybooks). */
  others?: Set<string>;
  now: Date;
}

/** A file to import, with others or alone. */
export interface ImportFile {
  text: string;
  fileName: string;
  into?: DomainId;
}
/** What a file would add, or why it can't be imported. */
export type CheckedFile = ImportResult | { error: string };

/**
 * Text a reader of the file would not see: HTML comments, characters shown as nothing (Unicode's Default_Ignorable:
 * joiners, selectors, fillers, direction marks, tags) and control characters, which can hide text in a terminal.
 */
const HIDDEN = /<!--|\p{Default_Ignorable_Code_Point}|[^\P{Cc}\t\n]/u;
/**
 * Where such a character belongs to what is seen: in an emoji (its selector, a joined family, a keycap, the three flags
 * made of tags), one joiner inside a word of a script written with them (Persian, Hindi…), and one direction mark
 * beside right-to-left text.
 */
const JOINING = String.raw`[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}]`;
const RTL = String.raw`[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]`;
const PART_OF_TEXT = new RegExp(
  [
    String.raw`\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}`,
    String.raw`(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]`,
    String.raw`(?<=[0-9#*])\uFE0F(?=\u20E3)`,
    String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})`,
    String.raw`(?:(?<=${JOINING})[\u200C\u200D]|[\u200C\u200D](?=${JOINING}))(?!\p{Default_Ignorable_Code_Point})`,
    String.raw`(?<=${RTL}[^\p{L}\p{Default_Ignorable_Code_Point}]{0,3})[\u200E\u200F\u061C](?!\p{Default_Ignorable_Code_Point})`,
    String.raw`(?<!\p{Default_Ignorable_Code_Point})[\u200E\u200F\u061C](?=[^\p{L}\p{Default_Ignorable_Code_Point}]{0,3}${RTL})`,
  ].join('|'),
  'gu',
);
const hidesText = (s: string) => HIDDEN.test(s) && HIDDEN.test(s.replace(PART_OF_TEXT, ' '));
const same = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

export function importPlaybook(db: Db, md: string, o: ImportOptions): ImportResult {
  const head = frontmatter(md);
  if (!head[MARK] || !head.title) throw new CoreError(400, 'not a playbook exported from JustLikeMe');
  if (head[MARK] !== VERSION) throw new CoreError(400, 'this file was exported by a newer version of JustLikeMe: upgrade, then import it again');
  // Its name and descriptions reach the agents too, once a rule in a new playbook is accepted.
  if ([head.title, head.covers ?? '', head.when ?? ''].some(hidesText)) throw new CoreError(400, 'this file hides text in its name or description');
  const file = parsePlaybook(md);
  const unclear = new Set(file.unclear);

  const has = new Map<string, SkipWhy>();
  for (const c of listCandidates(db)) {
    if (c.status === 'rejected') has.set(same(c.text), 'rejected');
    else if (c.status === 'dismissed' || (c.status === 'pending' && !o.waiting.has(c.id))) has.set(same(c.text), 'suggested');
  }
  for (const r of o.rules) has.set(same(r.text), 'have');
  const roots = new Map<string, string>();
  for (const r of o.repos) if (r.github && !roots.has(r.github)) roots.set(r.github, r.root);

  const add: ImportResult['add'] = [];
  const skipped: ImportResult['skipped'] = [];
  for (const { text, type, scope: raw, paths } of file.rules) {
    const known = o.others?.has(same(text)) ? 'file' : has.get(same(text));
    if (known) {
      skipped.push({ text, why: known });
      continue;
    }
    if (unclear.has(text) || !validScope(raw) || text.length > RULE_MAX || hidesText(text)) {
      skipped.push({ text: text.slice(0, RULE_MAX), why: 'unreadable' });
      continue;
    }
    let scope = raw;
    const s = parseScope(raw);
    if (s.kind === 'project') {
      const here = s.refs.flatMap((ref) => roots.get(ref.toLowerCase()) ?? []);
      if (!here.length) {
        skipped.push({ text, why: 'project', project: s.refs.join(', ') });
        continue;
      }
      scope = formatScope({ kind: 'project', refs: here }) as Scope;
    }
    has.set(same(text), 'suggested'); // the same rule twice in one file
    add.push({ type, scope, ...(paths ? { paths } : {}), text });
  }

  for (const r of add) o.others?.add(same(r.text));

  const books = playbookDefs(db);
  const title = head.title.toLowerCase();
  const target = o.into !== undefined ? playbookDef(db, o.into) : (books.find((p) => p.id === head.domain) ?? books.find((p) => p.title.toLowerCase() === title));
  const about = { title: head.title, covers: head.covers ?? '', when: head.when ?? '' };
  if (o.dryRun || !add.length) return { ...about, into: target ? { id: target.id, title: target.title } : null, add, skipped, ids: [] };

  return tx(db, () => {
    const into = target ?? addPlaybook(db, about, o.now);
    const fileName = basename((o.fileName ?? '').replaceAll('\\', '/')).slice(0, 100) || `${into.id}.md`;
    const ts = o.now.toISOString();
    const ins = db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at, paths, imported)
       VALUES (?, ?, ?, ?, ?, '[]', 1, 'pending', ?, ?, ?, ?)`,
    );
    const ids = add.map((r) => {
      const id = randomUUID();
      ins.run(id, into.id, r.type, redundantScope(into.id, r.scope) ? 'global' : r.scope, r.text, ts, ts, r.paths ? JSON.stringify(r.paths) : null, fileName);
      return id;
    });
    return { ...about, into: { id: into.id, title: into.title }, add, skipped, ids };
  });
}

type Together = Omit<ImportOptions, 'fileName' | 'into' | 'dryRun' | 'others'>;

/** What each file would add if they were imported together. One that is not an exported playbook says so and stops no other. */
export function checkPlaybooks(db: Db, files: readonly ImportFile[], o: Together): CheckedFile[] {
  const others = new Set<string>();
  return files.map(({ text, ...f }) => {
    try {
      return importPlaybook(db, text, { ...o, ...f, others, dryRun: true });
    } catch (e) {
      if (e instanceof CoreError) return { error: e.message };
      throw e;
    }
  });
}

/** Imports files together: all of them, or none when one can't be. */
export function importPlaybooks(db: Db, files: readonly ImportFile[], o: Together): ImportResult[] {
  const others = new Set<string>();
  return tx(db, () =>
    files.map(({ text, ...f }) => {
      try {
        return importPlaybook(db, text, { ...o, ...f, others });
      } catch (e) {
        throw e instanceof CoreError ? new CoreError(e.status, `${f.fileName}: ${e.message}`) : e;
      }
    }),
  );
}
