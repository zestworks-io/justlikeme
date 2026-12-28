import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ExportedPlaybook, ImportResult, SkipWhy } from '@justlikeme/core';
import { TYPES, bold, dim, green, plural, scopeWords, yellow } from './format.js';
import { findPlaybook } from './rules.js';
import type { Service } from './service.js';

/** `file` null: it has no rule that can be exported, so nothing was saved. */
export type SavedFile = Omit<ExportedPlaybook, 'markdown' | 'fileName'> & { playbook: string; file: string | null };

/** `jlm export`: one file per playbook. Nothing is written when any of the files is there already. */
export async function exportFiles(svc: Service, names: readonly string[], o: { out: string; force: boolean }): Promise<SavedFile[]> {
  const books = await svc.playbooks();
  const chosen = names.length ? [...new Set(names.map((n) => findPlaybook(books, n)))] : books.filter((b) => b.rules.length);
  if (!chosen.length) throw new Error('no rules to export yet');
  const files: (SavedFile & { markdown: string })[] = [];
  for (const b of chosen) {
    const { fileName, ...e } = await svc.exportPlaybook(b.id);
    files.push({ ...e, playbook: b.title, file: e.count ? join(o.out, fileName) : null });
  }
  const there = files.flatMap((f) => (f.file && existsSync(f.file) ? [f.file] : []));
  if (there.length && !o.force) throw new Error(`${there.join(', ')} already there: add --force to replace, or --out for another folder`);
  if (files.some((f) => f.file)) mkdirSync(o.out, { recursive: true });
  return files.map(({ markdown, ...f }) => {
    if (f.file) writeFileSync(f.file, markdown);
    return f;
  });
}

export function describeExport(files: readonly SavedFile[]): string {
  return files
    .map((f) =>
      [
        f.file ? `${green('✓')} ${bold(f.file)}  ${plural(f.count, 'rule')}` : `${dim('–')} ${bold(f.playbook)}  no rules to export, nothing saved`,
        ...f.left.map((r) => `  ${dim(`left out, ${r.project} has no GitHub name:`)} ${r.text}`),
        ...f.check.map((r) => `  ${yellow(r.why === 'redacted' ? 'something private was removed:' : 'names a folder on this computer:')} ${r.text}`),
      ].join('\n'),
    )
    .join('\n');
}

export type FileImport = ImportResult & { file: string };

/** `jlm import`: every file is read and checked before any is imported, so a wrong one changes nothing. */
export async function importFiles(svc: Service, files: readonly string[], o: { into?: string; dryRun: boolean }): Promise<FileImport[]> {
  const into = o.into === undefined ? undefined : findPlaybook(await svc.playbooks(), o.into).id;
  const read = files.map((file) => {
    if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`no such file: ${file}`);
    return { file, text: readFileSync(file, 'utf8') };
  });
  const run = async (dryRun: boolean) => {
    const out: FileImport[] = [];
    for (const { file, text } of read) {
      try {
        out.push({ file, ...(await svc.importPlaybook(text, { fileName: basename(file), into, dryRun })) });
      } catch (e) {
        throw new Error(`${file}: ${(e as Error).message}`, { cause: e });
      }
    }
    return out;
  };
  const checked = await run(true);
  return o.dryRun ? checked : run(false);
}

const WHY: Record<SkipWhy, string> = {
  have: 'you have it',
  suggested: 'already in your Inbox or set aside',
  rejected: 'you turned it down before',
  file: 'in another of these files',
  project: 'not on this computer',
  unreadable: 'unreadable, too long or with hidden text',
};

export function describeImport(results: readonly FileImport[], dryRun: boolean): string {
  const out = results.map((r) =>
    [
      `${bold(r.file)}  ${plural(r.add.length, 'new suggestion')}${r.add.length ? ` in ${r.into?.title ?? `a new playbook, ${r.title}`}` : ''}`,
      ...r.add.map((x) => `  ${green('+')} ${x.text} ${dim(`(${TYPES[x.type] ?? x.type}, ${scopeWords(x.scope).toLowerCase()})`)}`),
      ...r.skipped.map((x) => `  ${dim(`– ${x.text} (${x.project ? `${x.project} is ` : ''}${WHY[x.why]})`)}`),
    ].join('\n'),
  );
  if (results.some((r) => r.add.length)) out.push(dryRun ? 'Nothing was added: run it without --dry-run to put them in your Inbox.' : 'They wait in your Inbox: jlm review');
  return out.join('\n\n');
}
