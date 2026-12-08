import { rich } from '../rich';
import { DiffView } from './DiffView';
import { tildify } from '../format';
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

/** Why an apply skipped a file, in words. */
function skipReason(error: string): string {
  if (error === 'not-managed') return t('a folder with this name exists and was not made by JustLikeMe');
  if (error === 'symlink') return t('it is a symlink or points outside the project, so JustLikeMe will not write to it');
  return t('its JustLikeMe section is damaged; fix or remove the markers');
}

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

/** The files an apply would change, each one opening to its diff. */
export function ChangeList({ changes }: { changes: Change[] }) {
  return (
    <div className="list change-list">
      {changes.map((c) => {
        const link = c.kind.startsWith('skill-') && c.kind !== 'skill-unlink';
        const d = link || c.error ? null : lineDelta(c.before, c.after);
        const head = (
          <>
            <span className="change-path" title={c.target}>
              <strong className="mono">{baseName(c.target)}</strong> <span className="faint mono">{tildify(c.target.slice(0, c.target.length - baseName(c.target).length))}</span>
            </span>
            <span className="faint change-kind">{c.before === null && !link ? t('New file') : kindLabel(c.kind)}</span>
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
              <span className="error change-note">{t('Skipped: {reason}', { reason: skipReason(c.error) })}</span>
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
      })}
    </div>
  );
}
