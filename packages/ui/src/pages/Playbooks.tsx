import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { rich } from '../rich';
import { api } from '../api';
import { useAction } from '../hooks/useAction';
import { ScopePicker } from '../components/ScopePicker';
import { HeldPill, holdWhy, RuleEditor, type RulePatch } from '../components/RuleEditor';
import { EvidenceDrawer } from '../components/EvidenceDrawer';
import { DeletePlaybook, PlaybookForm } from '../components/PlaybookForm';
import { ExportAll, ExportPlaybook, ImportPlaybooks } from '../components/PlaybookTransfer';
import { SectionEditor } from '../components/SectionEditor';
import { Empty, Icon, InlineError, Meter, PageHead } from '../components/ui';
import { plural } from '../format';
import { list, t } from '../i18n';
import { setBatch } from '../inboxBatch';
import { AGENT_NAMES, playbookTitle, TYPE_LABEL, noteProjectScopes, type ApplyAgent, type DomainId, type Rule, type RuleHealth, type RuleType } from '../types';

/** A rule at least this sure doesn't show how sure it is. */
const SURE = 0.9;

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

/** Rules the next apply puts into agents' files (GET /api/apply/rules `going`), by id: the agents each one goes to. */
const NotApplied = createContext<ReadonlyMap<string, ApplyAgent[]>>(new Map());

/** "Not applied yet" on a rule's row while some agent's file lacks it in this form; the Apply page sends it. */
function NotAppliedPill({ id }: { id: string }) {
  const agents = useContext(NotApplied).get(id);
  if (!agents) return null;
  const why = t('Goes to {agents} on the next apply.', { agents: list(agents.map((a) => AGENT_NAMES[a] ?? a)) });
  return <span className="pill amber" title={why}>{t('Not applied yet')}<span className="sr-only">: {why}</span></span>;
}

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

/** Every accepted rule on one page, area by area; empty areas are left out. */
function AllRules({ pbs, onWhy, onOpen, onChanged }: { pbs: Playbook[]; onWhy: (r: Rule) => void; onOpen: (d: DomainId) => void; onChanged: () => unknown }) {
  const withRules = pbs.filter((p) => p.rules.length);
  if (!withRules.length) return <Empty title={t('No rules yet')}>{t('Accept rules from the inbox and they show up here.')}</Empty>;
  return (
    <>
      {withRules.map((p) => (
        <div key={p.domain} className="all-area">
          <div className="section-head">
            <h2><button type="button" className="link" onClick={() => onOpen(p.domain)}>{playbookTitle(p.domain)}</button> <span className="count">{p.rules.length}</span></h2>
          </div>
          <RuleGroups rules={p.rules} onWhy={onWhy} onChanged={onChanged} />
        </div>
      ))}
    </>
  );
}

/**
 * One accepted rule: edit its wording in place, change where it applies, hold it back from the agents (or send it
 * again), or delete it (asked in place first).
 */
function RuleRow({ r, onWhy, onChanged }: { r: Rule; onWhy: (r: Rule) => void; onChanged: () => unknown }) {
  const [editing, setEditing] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  const { busy, error, run } = useAction();
  const save = (patch: RulePatch | { held: boolean }) =>
    run(async () => {
      await api.put(`/api/rules/${encodeURIComponent(r.id)}`, patch);
      setEditing(false);
      await onChanged();
    });
  const remove = () =>
    run(async () => {
      await api.post(`/api/rules/${encodeURIComponent(r.id)}/delete`);
      await onChanged();
    });
  return (
    <li className={`rule-row${r.type === 'redline' ? ' is-redline' : ''}${r.held ? ' is-held' : ''}`}>
      {editing ? (
        <RuleEditor r={r} busy={busy} onSave={save} onCancel={() => setEditing(false)} />
      ) : (
        <span className="rule-text">{r.text}</span>
      )}
      {editing ? null : <span className="rule-meta">
        <ScopePicker scope={r.scope} paths={r.paths} evidenceIds={r.evidenceIds} domain={r.domain} disabled={busy} onChange={(scope, p) => void save({ ...(scope !== r.scope ? { scope } : {}), ...(p !== undefined ? { paths: p } : {}) })} />
        {r.held ? <HeldPill /> : <><NotAppliedPill id={r.id} /><HealthPill id={r.id} /></>}
        {/* Nearly every accepted rule is sure; only one that is not says so. */}
        {r.confidence < SURE ? <span className="confidence"><Meter value={r.confidence} />{t('{n}% sure', { n: Math.round(r.confidence * 100) })}</span> : null}
        {r.evidenceIds.length ? (
          <button className="link" onClick={() => onWhy(r)}>{plural(r.evidenceIds.length, 'quote')}</button>
        ) : (
          <span className="faint">{r.imported ? t('Imported from {file}', { file: r.imported }) : t('Added by you')}</span>
        )}
        {!askDelete ? (
          <span className="rule-actions">
            <button className="quiet sm" disabled={busy} onClick={() => setEditing(true)}>{t('Edit')}</button>
            <button className="quiet sm" disabled={busy} onClick={() => void save({ held: !r.held })} title={r.held ? undefined : holdWhy()}>{r.held ? t('Send to agents') : t('Hold back')}</button>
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

const noop = () => {};
const NOTHING = { n: 0, words: '', known: false };

/** `waiting`: what an apply would change (the status's counts, format.ts waitingToApply), shown on the Apply button. `target`: the playbook to open. */
export function Playbooks({ target, waiting = NOTHING, refreshStatus = noop, onOpenLearningSettings, onOpenApply = noop, onOpenInbox = noop }: { target?: DomainId; waiting?: { n: number; words: string; known?: boolean }; refreshStatus?: () => void; onOpenLearningSettings?: () => void; onOpenApply?: () => void; onOpenInbox?: (id: string) => void } = {}) {
  const unapplied = waiting.n;
  const [pbs, setPbs] = useState<Playbook[] | null>(null);
  const [health, setHealth] = useState<RuleHealth>({ notFollowed: [], stale: [] });
  const [notApplied, setNotApplied] = useState<ReadonlyMap<string, ApplyAgent[]>>(new Map());
  // Asked again whenever the status's count moves (an apply, an undo, a rule changed anywhere), and when the rules are
  // loaded again: an edit here can change where a rule goes with the count as it was.
  useEffect(() => {
    void api.get<{ going: { rule: Rule; agents: ApplyAgent[] }[] }>('/api/apply/rules').then(
      (r) => setNotApplied(new Map(r.going.map((g) => [g.rule.id, g.agents]))),
      () => {},
    );
  }, [waiting.n, waiting.words, pbs]);
  const [domain, setDomain] = useState<DomainId | 'all'>(target ?? 'all');
  const [editing, setEditing] = useState<string | null>(null);
  /** The rule whose quotes the drawer shows, with its wording on top. */
  const [why, setWhy] = useState<Rule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** 'new' or 'edit' show the details form in place of the rules, files their import; 'delete' and 'export' ask above them. */
  const [form, setForm] = useState<'new' | 'edit' | 'delete' | 'export' | File[] | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const healthSeq = useRef(0);
  const load = useCallback(() => {
    // Edits are saved at once but reach the agents only on Apply: the status recounts what is not applied yet.
    refreshStatus();
    // Flags are a hint on the rows: a failure to read them shows none rather than an error; only the latest answer counts.
    const seq = ++healthSeq.current;
    void api.get<RuleHealth>('/api/rule-health').then((h) => seq === healthSeq.current && setHealth({ notFollowed: h.notFollowed ?? [], stale: h.stale ?? [] }), () => {});
    return api.get<Playbook[]>('/api/playbooks').then(setPbs, (e) => setError(e.message));
  }, [refreshStatus]);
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
    if (to) open(to);
    else setForm(null);
  };
  noteProjectScopes(pbs?.flatMap((p) => p.rules.map((r) => r.scope)) ?? []);
  const total = pbs?.reduce((n, p) => n + p.rules.length, 0) ?? 0;
  /** The playbook marked in the side list: none while a new or imported one is open. */
  const shown = form === 'new' || Array.isArray(form) ? null : domain;
  return (
    <HealthFlags.Provider value={health}>
    <NotApplied.Provider value={notApplied}>
    <main className="page wide">
      <PageHead title={t('Playbooks')} sub={t('The rules you accepted, by area. Plain Markdown files you can edit or keep in git.')}>
        {/* Nothing to apply (known): disabled; the Apply page stays in the sidebar for earlier applies. */}
        <button onClick={onOpenApply} disabled={!!waiting.known && !unapplied} title={unapplied ? t('{changes} not applied yet', { changes: waiting.words }) : waiting.known ? t('Your agents already have the latest rules.') : undefined}>
          {t('Apply to agents')}
          {unapplied ? <><span className="count on-btn" aria-hidden="true">{unapplied}</span><span className="sr-only">, {t('{changes} not applied yet', { changes: waiting.words })}</span></> : null}
        </button>
        {onOpenLearningSettings ? (
          <button type="button" className="ghost" onClick={onOpenLearningSettings}>
            <Icon name="gear" size={14} />
            {t('Learning settings')}
          </button>
        ) : null}
      </PageHead>
      {error ? <InlineError>{error}</InlineError> : null}
      <div className="split">
        <nav className="domains" aria-label={t('Playbooks')}>
          {pbs ? (
            <button className={shown === 'all' ? 'on' : ''} aria-current={shown === 'all'} onClick={() => open('all')}>
              {t('All')} <span className="count">{total}</span>
            </button>
          ) : null}
          {(pbs ?? []).map((p) => (
            <button key={p.domain} className={`${p.domain === shown ? 'on' : ''}${p.rules.length ? '' : ' empty-pb'}`} aria-current={p.domain === shown} onClick={() => open(p.domain)}>
              {playbookTitle(p.domain)} <span className="count">{p.rules.length}</span>
            </button>
          ))}
          {pbs ? <button className="add-playbook" onClick={() => setForm('new')}><Icon name="plus" size={13} />{t('New playbook')}</button> : null}
          {pbs ? (
            <>
              <button className="add-playbook" onClick={() => picker.current?.click()}><Icon name="import" size={13} />{t('Import playbook')}</button>
              {/* Emptied after each choice, so the same files can be chosen again. */}
              <input ref={picker} type="file" multiple accept=".md,.markdown,text/markdown" hidden aria-label={t('Playbook files')} onChange={(e) => (e.target.files?.length && setForm([...e.target.files]), (e.target.value = ''))} />
            </>
          ) : null}
        </nav>
        <section className="playbook">
          {form === 'new' ? (
            <>
              <h2>{t('New playbook')}</h2>
              <p className="muted">{t('Learning starts filing suggestions here from its next run. It also suggests playbooks on its own when several rules share a theme.')}</p>
              <PlaybookForm initial={{ title: '', covers: '', when: '' }} onSaved={(id) => void reload(id)} onCancel={() => setForm(null)} />
            </>
          ) : Array.isArray(form) ? (
            <ImportPlaybooks
              files={form}
              onImported={(ids) => {
                // A fresh round of the Inbox, so what was just imported is in it.
                setBatch({ keys: null, left: null, quietAt: null, resting: false });
                refreshStatus();
                onOpenInbox(ids[0]);
              }}
              onCancel={() => setForm(null)}
            />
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
            <>
              <div className="section-head">
                <h2>{t('All')} <span className="count">{total}</span></h2>
                <span className="actions">
                  <button className="ghost sm" disabled={!total} onClick={() => setForm('export')}><Icon name="export" size={13} />{t('Export all…')}</button>
                </span>
              </div>
              {form === 'export' ? <ExportAll from={pbs} onClose={() => setForm(null)} /> : null}
              <AllRules pbs={pbs} onWhy={setWhy} onOpen={open} onChanged={load} />
            </>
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
                  <button className="ghost sm" disabled={!pb.rules.length} onClick={() => setForm('export')}><Icon name="export" size={13} />{t('Export…')}</button>
                  {pb.core ? null : <button className="danger sm" onClick={() => setForm('delete')}>{t('Delete…')}</button>}
                </span>
              </div>
              {form === 'delete' && !pb.core ? (
                <DeletePlaybook id={pb.domain} onDeleted={() => void reload('all')} onCancel={() => setForm(null)} />
              ) : null}
              {form === 'export' ? <ExportPlaybook id={pb.domain} rules={pb.rules} onClose={() => setForm(null)} /> : null}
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
    </NotApplied.Provider>
    </HealthFlags.Provider>
  );
}
