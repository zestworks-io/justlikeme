import { rich } from '../rich';
import { DiffView } from './DiffView';
import { plural, tildify } from '../format';
import { t } from '../i18n';
import { baseName, type ApplyAgent } from '../types';

/** One file an apply would change (GET /api/apply/plan). */
export interface Change {
  target: string;
  kind: string;
  before: string | null;
  after: string;
  error?: string;
  /** Which agent reads the file; 'shared' is JustLikeMe's own skill source. */
  agent?: ApplyAgent | 'shared';
}

/** What kind of change an apply makes to a file, in words; unknown kinds are shown as they are. */
function kindLabel(kind: string): string {
  switch (kind) {
    case 'block':
      return t('Rules section');
    case 'file':
      return t('Skill file');
    case 'skill-link':
      return t('Skill link');
    case 'skill-copy':
      return t('Skill copy');
    case 'skill-unlink':
      return t('Removes a skill');
    case 'gitignore':
      return t('Ignore entry');
    case 'project-file':
      return t('Cursor rule file');
    default:
      return kind;
  }
}

/** A skill in the way that JustLikeMe did not make: the user can have it replaced (POST /api/apply/replace). */
export const replaceable = (c: Pick<Change, 'kind' | 'error'>): boolean => c.kind === 'skill-link' && c.error === 'not-managed';

/** Why an apply skipped a file, in words. */
export function skipReason(c: Pick<Change, 'target' | 'kind'> & { error: string }): string {
  const { error } = c;
  if (replaceable(c)) return t('another skill has this name, maybe from an earlier install. Replacing it can be undone.');
  if (error === 'not-managed') return t('a file with this name exists and was not made by JustLikeMe');
  if (error === 'unknown-project') return t('JustLikeMe has seen no session in this project, or its folder is gone');
  if (error === 'unreadable-manifest') return t('the record of an earlier apply cannot be read');
  if (error === 'symlink') return t('it is a symlink or points outside the project, so JustLikeMe will not write to it');
  return t('its JustLikeMe section is damaged; fix or remove the markers');
}

/** A file's name; every skill's file is called SKILL.md, so it is named with its folder. */
const fileLabel = (path: string): string => /[^\\/]+[\\/]SKILL\.md$/.exec(path)?.[0] ?? baseName(path);

/** Lines added and removed between two texts, counted by line content. */
function lineDelta(before: string | null, after: string): { add: number; del: number } {
  const count = (s: string) => s.split('\n').reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
  const a = count(before ?? '');
  const b = count(after);
  let add = 0;
  let del = 0;
  for (const [l, n] of b) add += Math.max(0, n - (a.get(l) ?? 0));
  for (const [l, n] of a) del += Math.max(0, n - (b.get(l) ?? 0));
  return { add, del };
}

/** From this many, rows of one kind fold into a single row that opens to them. */
const FOLD_AT = 3;

/** The files an apply would change, each one opening to its diff; many skill links, or skipped skills, fold into one row. */
export function ChangeList({ changes, busy, onReplace }: { changes: Change[]; busy: boolean; onReplace: (targets: string[]) => void }) {
  const isLink = (c: Change) => !c.error && c.kind.startsWith('skill-') && c.kind !== 'skill-unlink';
  const links = changes.filter(isLink);
  const skipped = changes.filter(replaceable);
  const folds = [
    { rows: links, title: t('{links} to your playbooks', { links: plural(links.length, 'skill link') }), note: null },
    { rows: skipped, title: t('{skills} skipped', { skills: plural(skipped.length, 'skill') }), note: t('Another skill has this name, maybe from an earlier install. Replacing it can be undone.') },
  ].filter((f) => f.rows.length >= FOLD_AT);
  const folded = new Set(folds.flatMap((f) => f.rows));
  const row = (c: Change, inFold = false) => {
    const link = c.kind.startsWith('skill-') && c.kind !== 'skill-unlink';
    const d = link || c.error ? null : lineDelta(c.before, c.after);
    const name = fileLabel(c.target);
    const head = (
      <>
        <span className="change-path" title={c.target}>
          <strong className="mono">{name}</strong> <span className="faint mono">{tildify(c.target.slice(0, c.target.length - name.length))}</span>
        </span>
        <span className="faint change-kind">{c.before === null && !link && !c.error ? t('New file') : kindLabel(c.kind)}</span>
        {d ? (
          <span className="change-delta" aria-label={t('{add} lines added, {del} removed', { add: d.add, del: d.del })}>
            {d.add ? <span className="add">+{d.add}</span> : null} {d.del ? <span className="del">−{d.del}</span> : null}
          </span>
        ) : null}
      </>
    );
    if (c.error)
      return (
        <div key={c.target} className="change-row">
          {head}
          {replaceable(c) ? <button type="button" className="ghost sm" disabled={busy} aria-label={t('Replace {name}', { name: tildify(c.target) })} onClick={() => onReplace([c.target])}>{t('Replace')}</button> : null}
          {inFold ? null : <span className="error change-note">{t('Skipped: {reason}', { reason: skipReason({ ...c, error: c.error }) })}</span>}
        </div>
      );
    if (link)
      return (
        <div key={c.target} className="change-row">
          {head}
          <span className="muted change-note">{rich(t('Links to {path}'), { path: <code>{tildify(c.after)}</code> })}</span>
        </div>
      );
    return (
      <details key={c.target} className="change">
        <summary className="change-row">{head}</summary>
        <DiffView before={c.before} after={c.after} />
      </details>
    );
  };
  return (
    <div className="list change-list">
      {changes.filter((c) => !folded.has(c)).map((c) => row(c))}
      {folds.map((f) => (
        <details key={f.title} className="change change-fold">
          <summary className="change-row"><span className="change-path">{f.title}</span>{f.note ? <span className="muted change-note">{f.note}</span> : null}</summary>
          <div className="change-fold-rows">{f.rows.map((c) => row(c, true))}</div>
        </details>
      ))}
    </div>
  );
}
