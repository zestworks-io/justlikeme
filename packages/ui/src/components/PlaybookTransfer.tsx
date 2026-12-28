import { useEffect, useId, useState } from 'react';
import { api } from '../api';
import { plural } from '../format';
import { useAction } from '../hooks/useAction';
import { t } from '../i18n';
import { playbookList, playbookTitle, scopeLabel, TYPE_LABEL, type CheckedFile, type DomainId, type ExportedPlaybook, type ImportResult, type Rule, type SkipWhy } from '../types';
import { zip } from '../zip';
import { Select } from './Select';
import { ConfirmBox, InlineError, Skeleton } from './ui';

function download(name: string, content: Blob): void {
  const url = URL.createObjectURL(content);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves text as a file where the user chooses: the desktop app's save dialog (false when cancelled), or a browser download. */
async function saveFile(name: string, text: string): Promise<boolean> {
  if (window.__JLM__?.saveFile) return window.__JLM__.saveFile(name, text);
  download(name, new Blob([text], { type: 'text/markdown' }));
  return true;
}

/**
 * What an export would save, from `path`. The rules can be edited below while its box is open: it is made again when
 * `from` (the rules shown) changes, and is not `ready` until it is. `current` reads it once more to save it, and refuses
 * when it is no longer what the box shows (edited in another window, or by hand).
 */
function useExport<T>(path: string, from: unknown) {
  const [made, setMade] = useState<{ value: T; from: unknown } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setLoadError(null);
    api.get<T>(path).then((value) => live && setMade({ value, from }), (e) => live && setLoadError((e as Error).message));
    return () => {
      live = false;
    };
  }, [path, from]);
  const current = async (): Promise<T> => {
    const value = await api.get<T>(path);
    if (JSON.stringify(value) !== JSON.stringify(made?.value)) {
      setMade({ value, from });
      throw new Error(t('Your rules changed just now. Check the box again, then save.'));
    }
    return value;
  };
  return { value: made?.value, ready: !!made && made.from === from, loadError, current };
}

type Noted = Pick<ExportedPlaybook, 'left' | 'check'> & { id: DomainId };

/** The rules left out of the files and the ones to check first; `named`: under the name of each playbook. */
function ExportNotes({ files, named }: { files: readonly Noted[]; named?: boolean }) {
  const notes = [
    { intro: t('Left out: their project has no GitHub name another computer could know it by.'), of: (f: Noted) => f.left.map((r) => ({ text: r.text, note: r.project })) },
    { intro: t('Check these before you give the file away:'), of: (f: Noted) => f.check.map((r) => ({ text: r.text, note: r.why === 'redacted' ? t('something private was removed') : t('names a folder on this computer') })) },
  ];
  return notes.map(({ intro, of }) => {
    const groups = files.map((f) => ({ id: f.id, rules: of(f) })).filter((g) => g.rules.length);
    return groups.length ? (
      <div key={intro} className="transfer-note">
        <p>{intro}</p>
        {groups.map((g) => (
          <div key={g.id}>
            {named ? <p className="transfer-book">{playbookTitle(g.id)}</p> : null}
            <ul>{g.rules.map((r, i) => <li key={i}>{r.text} <span className="faint">· {r.note}</span></li>)}</ul>
          </div>
        ))}
      </div>
    ) : null;
  });
}

/** A playbook as a file to give away: what is in it and what was left out, before it is saved. */
export function ExportPlaybook({ id, rules, onClose }: { id: DomainId; rules: readonly Rule[]; onClose: () => void }) {
  const { value: file, ready, loadError, current } = useExport<ExportedPlaybook>(`/api/playbooks/${encodeURIComponent(id)}/export`, rules);
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    const f = await current();
    if (await saveFile(f.fileName, f.markdown)) onClose();
  });
  return (
    <ConfirmBox
      label={t('Export playbook')}
      error={error ?? loadError}
      actions={<>
        <button type="button" disabled={busy || !file?.count || !ready} onClick={() => void save()}>{t('Save file')}</button>
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>{t('Cancel')}</button>
      </>}
    >
      <p><strong>{t('Export {name}', { name: playbookTitle(id) })}</strong></p>
      {file ? (
        <>
          <p className="muted">{file.count ? t('{rules} in a text file anyone can read, without your quotes. Whoever imports it decides on each rule.', { rules: plural(file.count, 'rule') }) : t('No rule here can be exported.')}</p>
          <ExportNotes files={[{ id, ...file }]} />
          {file.count ? <details className="pasted"><summary>{t('See the file')}</summary><pre>{file.markdown}</pre></details> : null}
        </>
      ) : loadError ? null : <Skeleton rows={1} />}
    </ConfirmBox>
  );
}

/**
 * Every playbook with rules, each as its own file: in a folder the user chooses (the desktop app), or one .zip (a
 * browser). `from`: the playbooks shown, so an edit makes the files again.
 */
export function ExportAll({ from, onClose }: { from: unknown; onClose: () => void }) {
  const { value: all, ready, loadError, current } = useExport<(ExportedPlaybook & { id: DomainId })[]>('/api/playbooks/export', from);
  /** Files already in the folder chosen: asked about before any is replaced. */
  const [there, setThere] = useState<{ folder: string; files: string[] } | null>(null);
  const { busy, error, run } = useAction();
  const files = all?.filter((f) => f.count) ?? [];
  const pickFolder = window.__JLM__?.saveFiles;
  const save = (replace?: string[]) => run(async () => {
    const out = (await current()).filter((f) => f.count).map((f) => ({ name: f.fileName, text: f.markdown }));
    if (!pickFolder) {
      download('justlikeme-playbooks.zip', zip(out));
      return onClose();
    }
    const r = await pickFolder(out, replace);
    if (r.status === 'saved') onClose();
    else if (r.status === 'exists') setThere(r);
  });
  const off = busy || !files.length || !ready;
  return (
    <ConfirmBox
      label={t('Export all playbooks')}
      error={error ?? loadError}
      actions={<>
        {there ? (
          <>
            <button type="button" className="danger" disabled={off} onClick={() => void save(there.files)}>{t('Replace {name}', { name: plural(there.files.length, 'file') })}</button>
            <button type="button" className="ghost" disabled={off} onClick={() => void save()}>{t('Choose another folder')}</button>
          </>
        ) : <button type="button" disabled={off} onClick={() => void save()}>{pickFolder ? t('Save files…') : t('Save as .zip')}</button>}
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>{t('Cancel')}</button>
      </>}
    >
      <p><strong>{t('Export all playbooks')}</strong></p>
      {all ? (
        <>
          <p className="muted">{files.length ? t('{rules} in {files}, one per playbook, that anyone can read, without your quotes. Whoever imports them decides on each rule.', { rules: plural(files.reduce((n, f) => n + f.count, 0), 'rule'), files: plural(files.length, 'file') }) : t('No rule here can be exported.')}</p>
          <ExportNotes files={all} named />
          {files.length ? <div className="transfer-files">{files.map((f) => <details key={f.id} className="pasted"><summary>{f.fileName} <span className="faint">· {playbookTitle(f.id)} · {plural(f.count, 'rule')}</span></summary><pre>{f.markdown}</pre></details>)}</div> : null}
          {there ? <p className="transfer-there" role="status">{t('Nothing was saved yet. Already in {folder}: {files}', { folder: there.folder, files: there.files.join(', ') })}</p> : null}
        </>
      ) : loadError ? null : <Skeleton rows={3} />}
    </ConfirmBox>
  );
}

function whySkipped(why: SkipWhy, project?: string): string {
  return {
    have: t('You have it'),
    suggested: t('Already in your Inbox or skipped'),
    rejected: t('You turned it down before'),
    file: t('In another of these files'),
    project: t('{project} is not on this computer', { project: project ?? '' }),
    unreadable: t('Unreadable, too long or with hidden text'),
  }[why];
}

/** What one file would add: the playbook its rules go in, the rules, and the ones skipped with why. */
function FoundRules({ found, into, onInto }: { found: ImportResult; into: DomainId | ''; onInto: (d: DomainId | '') => void }) {
  const id = useId();
  return (
    <>
      {found.add.length ? (
        <>
          <div className="field transfer-into">
            <label htmlFor={id}>{t('Add to')}</label>
            <Select
              id={id}
              value={into}
              onChange={onInto}
              options={[...(found.into ? [] : [['', t('New playbook: {name}', { name: found.title })] as const]), ...playbookList().map((p) => [p.id, playbookTitle(p.id)] as const)]}
            />
          </div>
          {/* A new playbook's descriptions reach the agents with its rules, so they are read here first. */}
          {!into && (found.covers || found.when) ? (
            <dl className="pb-about">
              {found.covers ? <><dt>{t('What belongs here')}</dt><dd>{found.covers}</dd></> : null}
              {found.when ? <><dt>{t('Agents use it when')}</dt><dd>{found.when}</dd></> : null}
            </dl>
          ) : null}
          <ul className="rules list">
            {found.add.map((r, i) => (
              <li key={i} className={`rule-row${r.type === 'redline' ? ' is-redline' : ''}`}>
                <span className="rule-text">{r.text}</span>
                <span className="rule-meta"><span className={`tag tag-${r.type}`}>{TYPE_LABEL[r.type]}</span><span>{scopeLabel(r.scope)}</span>{r.paths?.length ? <code>{r.paths.join(', ')}</code> : null}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {found.skipped.length ? (
        <details className="pasted" open={!found.add.length}>
          <summary>{t('{rules} skipped', { rules: plural(found.skipped.length, 'rule') })}</summary>
          <ul className="transfer-skipped">{found.skipped.map((r, i) => <li key={i}>{r.text} <span className="faint">· {whySkipped(r.why, r.project)}</span></li>)}</ul>
        </details>
      ) : null}
    </>
  );
}

/** A chosen file as read and checked; `into`: the playbook its rules go in, '' for a new one. */
interface Chosen {
  name: string;
  text: string;
  found?: ImportResult;
  error?: string;
  into: DomainId | '';
}

async function check(files: readonly File[]): Promise<Chosen[]> {
  const read = await Promise.all(files.map(async (f) => {
    try {
      const text = await f.text();
      // One that can't be an exported playbook is sent empty, so a big one doesn't make the request too large for the rest.
      return { name: f.name, text: text.includes('jlm-playbook:') ? text : '' };
    } catch (e) {
      return { name: f.name, text: '', error: (e as Error).message };
    }
  }));
  const found = await api.post<CheckedFile[]>('/api/playbooks/import', { files: read.map((f) => ({ text: f.text, fileName: f.name })), dryRun: true });
  return read.map((f, i) => {
    const r = found[i];
    return 'error' in r ? { error: r.error, ...f, into: '' } : { ...f, found: r, into: r.into?.id ?? '' };
  });
}

/**
 * Files someone exported: for each, which rules would be suggested, where they go and what is skipped. One that can't be
 * imported says so and stops no other. Nothing is added before the button.
 */
export function ImportPlaybooks({ files, onImported, onCancel }: { files: readonly File[]; onImported: (ids: string[]) => void; onCancel: () => void }) {
  const [chosen, setChosen] = useState<Chosen[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => {
    let live = true;
    setChosen(null);
    setLoadError(null);
    check(files).then((c) => live && setChosen(c), (e) => live && setLoadError((e as Error).message));
    return () => {
      live = false;
    };
  }, [files]);
  const adding = chosen?.filter((f) => f.found?.add.length) ?? [];
  const n = adding.reduce((sum, f) => sum + f.found!.add.length, 0);
  const add = () => run(async () => {
    const r = await api.post<ImportResult[]>('/api/playbooks/import', { files: adding.map((f) => ({ text: f.text, fileName: f.name, ...(f.into ? { into: f.into } : {}) })) });
    onImported(r.flatMap((x) => x.ids));
  });
  const rules = (f: Chosen, i: number) => (f.found ? <FoundRules found={f.found} into={f.into} onInto={(into) => setChosen(chosen!.map((x, k) => (k === i ? { ...x, into } : x)))} /> : null);
  const one = files.length === 1 ? files[0].name : null;
  const only = one !== null ? chosen?.[0] : undefined;
  const failed = loadError ?? only?.error;
  return (
    <>
      <h2>{one === null ? t('Import {name}', { name: plural(files.length, 'file') }) : only?.found ? t('Import {name}', { name: only.found.title }) : t('Import playbook')}</h2>
      {failed ? <InlineError>{one === null ? failed : `${one}: ${failed}`}</InlineError> : (
        <p className="muted">
          {one === null
            ? chosen && !n ? t('Nothing new for you in these files.') : t('Nothing becomes a rule until you accept it in the Inbox.')
            : chosen && !n ? t('Nothing new for you in {file}.', { file: one }) : t('From {file}. Nothing becomes a rule until you accept it in the Inbox.', { file: one })}
        </p>
      )}
      {chosen ? (one !== null ? rules(chosen[0], 0) : chosen.map((f, i) => (
        <section key={i} className="transfer-file" aria-label={f.name}>
          <h3>{f.name}</h3>
          {f.error ? <InlineError>{f.error}</InlineError> : rules(f, i)}
        </section>
      ))) : loadError ? null : <Skeleton rows={3} />}
      {chosen || loadError ? (
        <div className="actions">
          {n ? <button type="button" disabled={busy} onClick={() => void add()}>{t('Add {n} to Inbox', { n })}</button> : null}
          <button type="button" className="ghost" disabled={busy} onClick={onCancel}>{n ? t('Cancel') : t('Close')}</button>
        </div>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
    </>
  );
}
