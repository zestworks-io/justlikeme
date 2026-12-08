import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { rich } from '../rich';
import { api } from '../api';
import { ChangeList, type Change } from '../components/ChangeList';
import { useAction } from '../hooks/useAction';
import { ScopePicker } from '../components/ScopePicker';
import { PlaybookPicker } from '../components/PlaybookPicker';
import { EvidenceDrawer } from '../components/EvidenceDrawer';
import { DeletePlaybook, PlaybookForm } from '../components/PlaybookForm';
import { SectionEditor } from '../components/SectionEditor';
import { Empty, Icon, InlineError, Meter, PageHead, Skeleton } from '../components/ui';
import { plural, tildify, when } from '../format';
import { list, t } from '../i18n';
import { playbookTitle, TYPE_LABEL, noteProjectScopes, type DomainId, type Rule, type RuleHealth, type RuleType } from '../types';

interface Playbook {
  domain: DomainId;
  title: string;
  covers: string;
  when: string;
  core: boolean;
  markdown: string;
  rules: Rule[];
}
const ORDER: RuleType[] = ['redline', 'rule', 'procedure', 'environment'];

/** Rules the Inbox asks about (rule health), by id: shown as a pill on their row. */
const HealthFlags = createContext<RuleHealth>({ notFollowed: [], stale: [] });

/** "Not followed" or "Stale" on a rule's row, with why, when the rule is flagged; the decision is in the Inbox. */
function HealthPill({ id }: { id: string }) {
  const h = useContext(HealthFlags);
  const nf = h.notFollowed.find((x) => x.ruleId === id);
  const pill = (label: string, why: string, cls = '') => (
    <span className={`pill${cls}`} title={why}>{label}<span className="sr-only">: {why}</span></span>
  );
  if (nf) return pill(t('Not followed'), t('You said this again in {sessions} since it reached your agents. Decide what to do in the Inbox.', { sessions: plural(nf.sessions, 'session') }), ' amber');
  if (h.stale.some((x) => x.ruleId === id)) return pill(t('Stale'), t("No work where it applies in 90 days, and you haven't said it. Remove or keep it in the Inbox."));
  return null;
}

/** A group heading for rules of one type: "Red lines", "Procedure"… */
function groupLabel(type: RuleType, n: number): string {
  if (n <= 1 || type === 'procedure') return TYPE_LABEL[type];
  if (type === 'redline') return t('Red lines');
  if (type === 'rule') return t('Rules');
  return t('Setups');
}

function ApplyPanel({ onClose }: { onClose: () => void }) {
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [result, setResult] = useState<{ applyId: string; failed: { target: string; reason: string }[] } | null>(null);
  const [history, setHistory] = useState<{ applyId: string; at: string; entries: number; undoneAt?: string }[]>([]);
  /** The apply whose Undo was pressed: it asks first, as applying shows its changes first. */
  const [askUndo, setAskUndo] = useState<string | null>(null);
  /** Files the last undo left as they were: a later apply wrote them again, or they were edited since. */
  const [undoSkipped, setUndoSkipped] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadHistory = () => api.get<typeof history>('/api/applies').then(setHistory, () => {});
  useEffect(() => {
    api.get<Change[]>('/api/apply/plan').then(setChanges, (e) => setError(e.message));
    void loadHistory();
  }, []);
  const ok = changes?.filter((c) => !c.error) ?? [];
  const apply = async () => {
    setBusy(true);
    try {
      setResult(await api.post('/api/apply'));
      void loadHistory();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel apply-panel" aria-label={t('Apply to agents')}>
      <header className="drawer-head">
        <div>
          <h2>{t('Apply to your agents')}</h2>
          <p className="muted drawer-sub">{t('Accepted rules go into a marked section of these files. Your own text around it is never changed.')}</p>
        </div>
        <div className="actions">
          {changes && ok.length > 0 && !result ? <button disabled={busy} onClick={() => void apply()}>{busy ? t('Applying…') : t('Apply {changes}', { changes: plural(ok.length, 'change') })}</button> : null}
          <button className="ghost" onClick={onClose}>{result ? t('Done') : t('Close')}</button>
        </div>
      </header>
      {error ? <InlineError>{error}</InlineError> : null}
      {!changes && !error ? <Skeleton rows={3} label={t('Working out what would change…')} /> : null}
      {changes && changes.length === 0 && !result ? <p className="muted">{t('Your agents already have the latest rules.')}</p> : null}
      {changes && changes.length > 0 && !result ? (
        <ChangeList changes={changes} />
      ) : null}
      {result ? (
        <p role="status" className="callout plain">
          {!result.applyId
            ? t('Nothing was written: {files} could not be changed.', { files: list(result.failed.map((f) => tildify(f.target))) })
            : result.failed?.length
            ? t('Applied. Skipped {n}: {files}.', { n: result.failed.length, files: list(result.failed.map((f) => tildify(f.target))) })
            : t('Applied. Your agents read these rules from their next session.')}
        </p>
      ) : null}
      {undoSkipped ? (
        <p role="status" className="callout plain">
          {t('Undone, except {files}: a later apply wrote them again, or they were edited since. Undo the later apply first.', { files: list(undoSkipped.map(tildify)) })}
        </p>
      ) : null}
      {history.length ? (
        <>
          <h3>{t('Earlier applies')}</h3>
          <ul className="plain">
            {history.map((h) => (
              <li key={h.applyId}>
                {t('{when}, {files}', { when: when(h.at), files: plural(h.entries, 'file') })}{' '}
                {h.undoneAt ? (
                  <span className="pill">{t('Undone')}</span>
                ) : askUndo === h.applyId ? (
                  <span className="undo-ask" role="group" aria-label={t('Undo this apply?')}>
                    <span>{t('Put {files} back as they were before it?', { files: plural(h.entries, 'file') })}</span>{' '}
                    <button
                      className="sm danger"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setError(null);
                        try {
                          const r = await api.post<{ skipped?: string[] }>(`/api/apply/${h.applyId}/undo`);
                          setResult(null);
                          setAskUndo(null);
                          setUndoSkipped(r?.skipped?.length ? r.skipped : null);
                          setChanges(await api.get('/api/apply/plan'));
                          await loadHistory();
                        } catch (e) {
                          setError((e as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      {t('Undo')}
                    </button>{' '}
                    <button className="ghost sm" disabled={busy} onClick={() => setAskUndo(null)}>{t('Cancel')}</button>
                  </span>
                ) : (
                  <button className="link" disabled={busy} onClick={() => { setAskUndo(h.applyId); setUndoSkipped(null); }}>{t('Undo')}</button>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/** Every accepted rule on one page, area by area; empty areas are left out. */
function AllRules({ pbs, onWhy, onOpen, onChanged }: { pbs: Playbook[]; onWhy: (r: Rule) => void; onOpen: (d: DomainId) => void; onChanged: () => unknown }) {
  const withRules = pbs.filter((p) => p.rules.length);
  if (!withRules.length) return <Empty title={t('No rules yet')}>{t('Accept rules from the inbox and they show up here.')}</Empty>;
  return (
    <>
      {withRules.map((p) => (
        <div key={p.domain} className="all-area">
          <div className="section-head">
            <h2>{p.title} <span className="count">{p.rules.length}</span></h2>
            <button className="ghost sm" onClick={() => onOpen(p.domain)}>{t('Open')}</button>
          </div>
          <RuleGroups rules={p.rules} onWhy={onWhy} onChanged={onChanged} />
        </div>
      ))}
    </>
  );
}

/** One accepted rule: edit its wording in place, change where it applies, or delete it (asked in place first). */
function RuleRow({ r, onWhy, onChanged }: { r: Rule; onWhy: (r: Rule) => void; onChanged: () => unknown }) {
  const [editing, setEditing] = useState(false);
  // While editing, text, scope and playbook are drafts, saved together.
  const [text, setText] = useState(r.text);
  const [scope, setScope] = useState(r.scope);
  /** undefined: unchanged; null: cleared. */
  const [paths, setPaths] = useState<string[] | null | undefined>(undefined);
  const [domain, setDomain] = useState(r.domain);
  const [askDelete, setAskDelete] = useState(false);
  const { busy, error, run } = useAction();
  const save = (patch: { text?: string; scope?: string; domain?: string; paths?: string[] | null }) =>
    run(async () => {
      await api.put(`/api/rules/${encodeURIComponent(r.id)}`, patch);
      setEditing(false);
      await onChanged();
    });
  const startEdit = () => (setText(r.text), setScope(r.scope), setPaths(undefined), setDomain(r.domain), setEditing(true));
  const changes = {
    ...(text.trim() !== r.text ? { text: text.trim() } : {}),
    ...(scope !== r.scope ? { scope } : {}),
    ...(paths !== undefined ? { paths } : {}),
    ...(domain !== r.domain ? { domain } : {}),
  };
  const remove = () =>
    run(async () => {
      await api.post(`/api/rules/${encodeURIComponent(r.id)}/delete`);
      await onChanged();
    });
  return (
    <li className={`rule-row ${r.type === 'redline' ? 'is-redline' : ''}`}>
      {editing ? (
        // ⌘↵ saves and Escape cancels, as in the section editor; an open scope panel handles its own keys first.
        <div className="edit" onKeyDown={(e) => {
          if (e.defaultPrevented || busy) return;
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim() && Object.keys(changes).length) (e.preventDefault(), void save(changes));
          else if (e.key === 'Escape') setEditing(false);
        }}>
          <textarea aria-label={t('Rule text')} autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(8, text.split('\n').length + 1)} />
          {/* Where it applies and which playbook it is in, then the decision: all saved together. */}
          <div className="edit-fields">
            <ScopePicker scope={scope} paths={paths === undefined ? r.paths : paths ?? undefined} evidenceIds={r.evidenceIds} domain={domain} disabled={busy} onChange={(s, p) => (setScope(s), p !== undefined && setPaths(p))} />
            <PlaybookPicker value={domain} disabled={busy} onChange={setDomain} />
          </div>
          <div className="actions">
            <button className="sm" disabled={busy || !text.trim() || !Object.keys(changes).length} onClick={() => void save(changes)}>{t('Save')}</button>
            <button className="ghost sm" disabled={busy} onClick={() => setEditing(false)}>{t('Cancel')}</button>
          </div>
        </div>
      ) : (
        <span className="rule-text">{r.text}</span>
      )}
      {editing ? null : <span className="rule-meta">
        <ScopePicker scope={r.scope} paths={r.paths} evidenceIds={r.evidenceIds} domain={r.domain} disabled={busy} onChange={(scope, p) => void save({ ...(scope !== r.scope ? { scope } : {}), ...(p !== undefined ? { paths: p } : {}) })} />
        <HealthPill id={r.id} />
        <span className="confidence"><Meter value={r.confidence} />{Math.round(r.confidence * 100)}%</span>
        {r.evidenceIds.length ? (
          <button className="link" onClick={() => onWhy(r)}>{plural(r.evidenceIds.length, 'quote')}</button>
        ) : (
          <span className="faint">{t('Added by you')}</span>
        )}
        {!askDelete ? (
          <span className="rule-actions">
            <button className="quiet sm" disabled={busy} onClick={startEdit}>{t('Edit')}</button>
            <button className="quiet sm" disabled={busy} onClick={() => setAskDelete(true)}>{t('Delete')}</button>
          </span>
        ) : null}
      </span>}
      {askDelete ? (
        <p className="callout rule-confirm" role="group" aria-label={t('Delete this rule?')}>
          <span>
            <strong>{t('Delete this rule?')}</strong> <span className="muted">{t("Your agents stop getting it the next time you apply, and it won't be suggested again.")}</span>
          </span>
          <button className="danger sm" disabled={busy} onClick={() => void remove()}>{t('Delete')}</button>
          <button className="ghost sm" disabled={busy} onClick={() => setAskDelete(false)}>{t('Cancel')}</button>
        </p>
      ) : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
    </li>
  );
}

/** A playbook's rules, red lines first, grouped by type. */
function RuleGroups({ rules, onWhy, onChanged }: { rules: Rule[]; onWhy: (r: Rule) => void; onChanged: () => unknown }) {
  return (
    <>
      {ORDER.map((type) => {
        const list = rules.filter((r) => r.type === type);
        if (!list.length) return null;
        return (
          <div key={type}>
            <p className={`rule-group tag tag-${type}`}>{groupLabel(type, list.length)}</p>
            <ul className="rules list">
              <RuleRows rules={list} onWhy={onWhy} onChanged={onChanged} />
            </ul>
          </div>
        );
      })}
    </>
  );
}

/** Keyed by wording and scope too, so a row starts fresh (its drafts dropped) once a save comes back changed. */
function RuleRows({ rules, onWhy, onChanged }: { rules: Rule[]; onWhy: (r: Rule) => void; onChanged: () => unknown }) {
  return <>{rules.map((r) => <RuleRow key={`${r.id}:${r.text}:${r.scope}`} r={r} onWhy={onWhy} onChanged={onChanged} />)}</>;
}

/** A section's name in the editor and its Add button: always plural, since a section can hold several. */
function sectionName(type: RuleType): string {
  return { redline: t('Red lines'), rule: t('Rules'), procedure: t('Procedures'), environment: t('Setups') }[type];
}

/**
 * One playbook's rules, section by section; each section can be edited as a whole (SectionEditor) without touching
 * the rest. Empty sections are offered as "Add …" so a first red line or procedure can be written by hand.
 */
function PlaybookSections({ pb, onWhy, onChanged, onEditFile }: { pb: Playbook; onWhy: (r: Rule) => void; onChanged: () => Promise<unknown>; onEditFile: () => void }) {
  const [open, setOpen] = useState<RuleType | null>(null);
  const empty = ORDER.filter((type) => type !== open && !pb.rules.some((r) => r.type === type));
  return (
    <>
      {ORDER.map((type) => {
        const list = pb.rules.filter((r) => r.type === type);
        if (open === type) {
          return <SectionEditor key={type} domain={pb.domain} type={type} name={sectionName(type)} rules={list} onSaved={async () => (await onChanged(), setOpen(null))} onCancel={() => setOpen(null)} />;
        }
        if (!list.length) return null;
        return (
          <div key={type}>
            <div className="rule-group-head">
              <p className={`rule-group tag tag-${type}`}>{groupLabel(type, list.length)}</p>
              <button className="quiet sm" disabled={open !== null} onClick={() => setOpen(type)} aria-label={t('Edit all {section}', { section: sectionName(type) })}>{t('Edit all')}</button>
            </div>
            <ul className="rules list">
              <RuleRows rules={list} onWhy={onWhy} onChanged={onChanged} />
            </ul>
          </div>
        );
      })}
      <p className="section-add">
        {empty.length ? <>
          <span className="faint">{t('Add:')}</span>
          {empty.map((type) => <button key={type} className="ghost sm" disabled={open !== null} onClick={() => setOpen(type)}><Icon name="plus" size={12} />{sectionName(type)}</button>)}
        </> : null}
        <button className="link quiet-link push" disabled={open !== null} onClick={onEditFile}>{t('Edit the whole file as text')}</button>
      </p>
    </>
  );
}

export function Playbooks({ refreshStatus = () => {}, onOpenLearningSettings }: { refreshStatus?: () => void; onOpenLearningSettings?: () => void } = {}) {
  const [pbs, setPbs] = useState<Playbook[] | null>(null);
  const [health, setHealth] = useState<RuleHealth>({ notFollowed: [], stale: [] });
  const [domain, setDomain] = useState<DomainId | 'all'>('all');
  const [editing, setEditing] = useState<string | null>(null);
  /** The rule whose quotes the drawer shows, with its wording on top. */
  const [why, setWhy] = useState<Rule | null>(null);
  const [apply, setApply] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** 'new' or 'edit' show the details form in place of the rules; 'delete' asks above them. */
  const [form, setForm] = useState<'new' | 'edit' | 'delete' | null>(null);

  /** How many files an apply would change: edits are saved at once, but agents only see them after Apply. */
  const [pending, setPending] = useState(0);
  const pendingSeq = useRef(0);
  const healthSeq = useRef(0);
  const countPending = useCallback(() => {
    // Only the latest count is kept: edits in a row each ask, and an earlier answer can arrive last.
    const seq = ++pendingSeq.current;
    const set = (n: number) => seq === pendingSeq.current && setPending(n);
    // While macOS is asking about a project folder the plan is refused (409): show no count rather than an error.
    return api.get<Change[]>('/api/apply/plan').then((c) => set(c.filter((x) => !x.error).length)).catch(() => set(0));
  }, []);
  const load = useCallback(() => {
    void countPending();
    // Flags are a hint on the rows: a failure to read them shows none rather than an error; only the latest answer counts.
    const seq = ++healthSeq.current;
    void api.get<RuleHealth>('/api/rule-health').then((h) => seq === healthSeq.current && setHealth({ notFollowed: h.notFollowed ?? [], stale: h.stale ?? [] }), () => {});
    return api.get<Playbook[]>('/api/playbooks').then(setPbs, (e) => setError(e.message));
  }, [countPending]);
  useEffect(() => {
    void load();
  }, [load]);

  const pb = pbs?.find((p) => p.domain === domain);
  const open = (d: DomainId | 'all') => (setDomain(d), setEditing(null), setForm(null));
  // The open playbook was deleted or renamed away (another window, onboarding): back to All rather than a blank page.
  useEffect(() => {
    if (pbs && domain !== 'all' && !pb) open('all');
  }, [pbs, domain, pb]);
  /** After a playbook is added, renamed or deleted: its list, and the names every page shows. */
  const reload = async (to?: DomainId | 'all') => {
    await load();
    refreshStatus();
    if (to) open(to);
    else setForm(null);
  };
  noteProjectScopes(pbs?.flatMap((p) => p.rules.map((r) => r.scope)) ?? []);
  return (
    <HealthFlags.Provider value={health}>
    <main className="page wide">
      <PageHead title={t('Playbooks')} sub={t('The rules you accepted, by area. Plain Markdown files you can edit or keep in git.')}>
        <button onClick={() => setApply(true)} title={pending ? t('{changes} not applied yet', { changes: plural(pending, 'change') }) : undefined}>
          {t('Apply to agents')}
          {pending ? <><span className="count on-btn" aria-hidden="true">{pending}</span><span className="sr-only">, {t('{changes} not applied yet', { changes: plural(pending, 'change') })}</span></> : null}
        </button>
        {onOpenLearningSettings ? (
          <button type="button" className="ghost" onClick={onOpenLearningSettings}>
            <Icon name="gear" size={14} />
            {t('Learning settings')}
          </button>
        ) : null}
      </PageHead>
      {error ? <InlineError>{error}</InlineError> : null}
      {apply ? <ApplyPanel onClose={() => (setApply(false), void countPending())} /> : null}
      <div className="split">
        <nav className="domains" aria-label={t('Playbooks')}>
          {pbs ? (
            <button className={domain === 'all' ? 'on' : ''} aria-current={domain === 'all'} onClick={() => open('all')}>
              {t('All')} <span className="count">{pbs.reduce((n, p) => n + p.rules.length, 0)}</span>
            </button>
          ) : null}
          {(pbs ?? []).map((p) => (
            <button key={p.domain} className={`${p.domain === domain ? 'on' : ''}${p.rules.length ? '' : ' empty-pb'}`} aria-current={p.domain === domain} onClick={() => open(p.domain)}>
              {playbookTitle(p.domain)} <span className="count">{p.rules.length}</span>
            </button>
          ))}
          {pbs ? <button className="add-playbook" onClick={() => setForm('new')}><Icon name="plus" size={13} />{t('New playbook')}</button> : null}
        </nav>
        <section className="playbook">
          {form === 'new' ? (
            <>
              <h2>{t('New playbook')}</h2>
              <p className="muted">{t('Learning starts filing suggestions here from its next run. It also suggests playbooks on its own when several rules share a theme.')}</p>
              <PlaybookForm initial={{ title: '', covers: '', when: '' }} onSaved={(id) => void reload(id)} onCancel={() => setForm(null)} />
            </>
          ) : form === 'edit' && pb ? (
            <>
              <h2>{playbookTitle(pb.domain)}</h2>
              <PlaybookForm
                initial={{ id: pb.domain, title: playbookTitle(pb.domain), covers: pb.covers, when: pb.when, core: pb.core }}
                onSaved={() => void reload()}
                onCancel={() => setForm(null)}
              />
            </>
          ) : domain === 'all' && pbs ? (
            <AllRules pbs={pbs} onWhy={setWhy} onOpen={open} onChanged={load} />
          ) : !pb ? null : editing !== null ? (
            <>
              <h2>{playbookTitle(pb.domain)}</h2>
              <p className="muted">{rich(t("Edit freely. Keep the {marker} notes to keep each rule's history; new lines become new rules."), { marker: <code>&lt;!-- jlm:… --&gt;</code> })}</p>
              <textarea className="md" aria-label={t('Playbook Markdown')} value={editing} onChange={(e) => setEditing(e.target.value)} rows={24} />
              <div className="actions">
                <button
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true);
                    setError(null);
                    try {
                      await api.put(`/api/playbooks/${domain}`, { markdown: editing });
                      setEditing(null);
                      await load();
                    } catch (e) {
                      setError((e as Error).message);
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {saving ? t('Saving…') : t('Save')}
                </button>
                <button className="ghost" disabled={saving} onClick={() => setEditing(null)}>{t('Cancel')}</button>
              </div>
            </>
          ) : (
            <>
              <div className="section-head">
                <h2>
                  {playbookTitle(pb.domain)} <span className="count">{pb.rules.length}</span>
                  {pb.core ? <span className="pill" title={t('Rules from deleted playbooks move here, so it can be renamed but not deleted.')}>{t('Always kept')}</span> : null}
                </h2>
                <span className="actions">
                  <button className="ghost sm" onClick={() => setForm('edit')}><Icon name="pencil" size={13} />{t('Edit playbook')}</button>
                  {pb.core ? null : <button className="danger sm" onClick={() => setForm('delete')}>{t('Delete…')}</button>}
                </span>
              </div>
              {form === 'delete' && !pb.core ? (
                <DeletePlaybook id={pb.domain} onDeleted={() => void reload('all')} onCancel={() => setForm(null)} />
              ) : null}
              {/* What the details form edits, shown so it is clear there is something to edit. */}
              <dl className="pb-about">
                {pb.covers ? <><dt>{t('What belongs here')}</dt><dd>{pb.covers}</dd></> : null}
                <dt>{t('Agents use it when')}</dt>
                <dd>{pb.when || <span className="muted">{t('Not set yet.')}</span>}</dd>
              </dl>
              {pb.rules.length === 0 ? <Empty title={t('No rules here yet')}>{t('Accept rules from the inbox, or add your own below.')}</Empty> : null}
              <PlaybookSections key={pb.domain} pb={pb} onWhy={setWhy} onChanged={load} onEditFile={() => setEditing(pb.markdown)} />
            </>
          )}
        </section>
      </div>
      {why ? <EvidenceDrawer ids={why.evidenceIds} rule={why.text} onClose={() => setWhy(null)} /> : null}
    </main>
    </HealthFlags.Provider>
  );
}
