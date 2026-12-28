import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useAction } from '../hooks/useAction';
import { useReload } from '../hooks/useReload';
import { ChangeList, replaceable, skipReason, type Change } from '../components/ChangeList';
import { OverlapList, NO_OVERLAPS, type Overlaps } from '../components/Overlaps';
import { RuleItem } from '../components/RuleItem';
import { Icon, InlineError, LoadError, PageHead, Skeleton } from '../components/ui';
import { plural, tildify, waitingToApply, when } from '../format';
import { list, sentences, t } from '../i18n';
import { AGENT_NAMES, baseName, playbookTitle, TYPE_LABEL, type ApplyAgent, type Rule } from '../types';

/** GET /api/apply/rules (Core.applyRules): worked out from the files the next apply changes. */
interface ApplyRules {
  /** A rule going into agents' files: new, reworded since it reached them, or only a new place (`more`). `blocked`: its file cannot be written. */
  going: { rule: Rule; change: 'new' | 'changed' | 'more'; agents: ApplyAgent[]; blocked?: true }[];
  /** A line coming out: a held rule, one for an agent turned off, an old wording. */
  removing: { text: string; rule?: Rule; agents: ApplyAgent[]; why: RemovalWhy[] }[];
  held: Rule[];
}
/** Why a line comes out (core's RemovalWhy). */
interface RemovalWhy {
  kind: 'held' | 'old' | 'off' | 'unsure' | 'missing' | 'left-out' | 'scope' | 'global' | 'moved';
  projects?: string[];
  agents?: ApplyAgent[];
}
const NONE: ApplyRules = { going: [], removing: [], held: [] };
/** Agents in the app's own order (as on the Agents page), wherever they are named together. */
const ORDER = Object.keys(AGENT_NAMES);
const byOrder = (a: string, b: string) => ORDER.indexOf(a) - ORDER.indexOf(b);
const names = (agents: ApplyAgent[]) => list([...agents].sort(byOrder).map((a) => AGENT_NAMES[a] ?? a));

function whyOut(w: RemovalWhy): string {
  const projects = list((w.projects ?? []).map(baseName));
  switch (w.kind) {
    case 'held': return t('Held back');
    case 'old': return t('Old wording or a deleted rule');
    case 'off': return t('Rules turned off for {agents}', { agents: names(w.agents ?? []) });
    case 'unsure': return t('Below the sureness set in Settings');
    case 'missing': return t('Project folder not found: {projects}', { projects });
    case 'left-out': return t('Project left out: {projects}', { projects });
    case 'scope': return w.projects ? t('No longer applies to {projects}', { projects }) : t('No longer applies everywhere');
    case 'global': return t('Now applies everywhere');
    case 'moved': return t('Moved to another file');
  }
}

/**
 * The agents this apply writes for, each with a way to stop giving it rules (asked in place first): the switch on the
 * Agents page, so it holds for later applies too. Its rules then come out of its files on this apply.
 */
function Targets({ agents, onStopped }: { agents: ApplyAgent[]; onStopped: () => unknown }) {
  const [ask, setAsk] = useState<ApplyAgent | null>(null);
  const { busy, error, run } = useAction();
  const stop = (a: ApplyAgent) => run(async () => {
    await api.put('/api/config', { agents: { [a]: { rules: false } } });
    setAsk(null);
    await onStopped();
  });
  if (!agents.length) return null;
  return (
    <div className="apply-targets">
      <span className="muted">{t('Written for')}</span>
      {agents.map((a) => (
        <span key={a} className={`pill target-pill${ask === a ? ' on' : ''}`}>
          {AGENT_NAMES[a]}
          <button type="button" className="target-x" disabled={busy} onClick={() => setAsk(a)} aria-label={t('Stop giving {agent} your rules', { agent: AGENT_NAMES[a] })} title={t('Stop giving {agent} your rules', { agent: AGENT_NAMES[a] })}>
            <Icon name="close" size={12} />
          </button>
        </span>
      ))}
      {ask ? (
        <span className="ask apply-targets-ask" role="group" aria-label={t('Stop giving {agent} your rules', { agent: AGENT_NAMES[ask] })}>
          <span><strong>{t('Stop giving {agent} your rules?', { agent: AGENT_NAMES[ask] })}</strong> <span className="muted">{t('They come out of its files on this apply. Turn it back on in Agents.')}</span></span>
          <button className="sm danger" autoFocus disabled={busy} onClick={() => void stop(ask)}>{t('Stop')}</button>
          <button className="ghost sm" disabled={busy} onClick={() => setAsk(null)}>{t('Cancel')}</button>
        </span>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
    </div>
  );
}

/** Scrolls to one of the page's sections (the summary's links); the URL's hash is left alone, it holds the token. */
const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

/** GET /api/applies/:id/rules: a rule line an earlier apply put in or took out; `rule` while it has that wording. */
type AppliedLine = { text: string; rule?: Rule; agents: ApplyAgent[] };

/** Earlier applies listed at first, and how many more each press of Show more adds. */
const RECENT = 8;
const MORE = 20;

/** GET /api/applies: one earlier apply, with how many rules it put in and took out. */
interface Applied { applyId: string; at: string; entries: number; added: number; removed: number; undoneAt?: string }

/**
 * An earlier apply, one row: when, what it did, and Undo (asked first, on a line of its own, so the row stays put). The
 * row opens to the rules it put into agents' files and the ones it took out, asked when first opened.
 */
function AppliedItem({ h, busy, asking, onAsk, onUndo }: { h: Applied; busy: boolean; asking: boolean; onAsk: (on: boolean) => void; onUndo: () => void }) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<{ added: AppliedLine[]; removed: AppliedLine[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const files = plural(h.entries, 'file');
  const toggle = () => {
    setOpen(!open);
    if (!open && !lines) {
      setError(null);
      api.get<{ added: AppliedLine[]; removed: AppliedLine[] }>(`/api/applies/${encodeURIComponent(h.applyId)}/rules`).then(setLines, (e) => setError(e.message));
    }
  };
  const group = (title: string, xs: AppliedLine[]) => xs.length ? (
    <div className="applied-group">
      {h.added && h.removed ? <p className="applied-head">{title} <span className="count">{xs.length}</span></p> : null}
      <ul className="plain applied-list">
        {xs.map((x) => (
          <li key={x.text}>
            <span>{x.text}</span>
            <span className="faint outgoing-meta">{x.rule ? <><span className={`tag tag-${x.rule.type}`}>{TYPE_LABEL[x.rule.type]}</span> · {playbookTitle(x.rule.domain)} · </> : null}{names(x.agents)}</span>
          </li>
        ))}
      </ul>
    </div>
  ) : null;
  const did = [
    h.added ? t('Put in {rules}', { rules: plural(h.added, 'rule') }) : null,
    h.removed ? t('Took out {rules}', { rules: plural(h.removed, 'rule') }) : null,
  ].filter(Boolean).join(' · ');
  return (
    <li className={`applied${h.undoneAt ? ' is-undone' : ''}`}>
      <div className="applied-row">
        <button type="button" className="applied-toggle" aria-expanded={open} onClick={toggle}>
          <span className="applied-when">{when(h.at)}</span>
          <span className="applied-did">{did || t('No rule changed')}</span>
          <span className="applied-files">{files}</span>
        </button>
        <span className="applied-action">
          {h.undoneAt ? <span className="pill">{t('Undone')}</span> : <button className="ghost sm" disabled={busy || asking} onClick={() => onAsk(true)}>{t('Undo')}</button>}
        </span>
      </div>
      {asking && !h.undoneAt ? (
        <div className="ask" role="group" aria-label={t('Undo this apply?')}>
          <span>{t('Put {files} back as they were before it?', { files })}</span>
          <button className="sm danger" autoFocus disabled={busy} onClick={onUndo}>{t('Undo')}</button>
          <button className="ghost sm" disabled={busy} onClick={() => onAsk(false)}>{t('Cancel')}</button>
        </div>
      ) : null}
      {open ? (
        <div className="applied-rules">
          {error ? <InlineError>{error}</InlineError> : !lines ? <Skeleton rows={2} /> : !lines.added.length && !lines.removed.length ? (
            <p className="muted">{t('No rule changed: it wrote skills or moved rules between files.')}</p>
          ) : (
            <>
              {group(t('Put in'), lines.added)}
              {group(t('Taken out'), lines.removed)}
            </>
          )}
        </div>
      ) : null}
    </li>
  );
}

/** What an apply left as it was: the file and why (core's codes, ChangeList.tsx skipReason). */
type Failed = { target: string; reason: string; kind: string }[];

/** A section heading with its count. */
const Head = ({ title, n }: { title: string; n: number }) => <h2 className="part-title">{title} <span className="count">{n}</span></h2>;

/**
 * Apply to your agents, a page of its own (opened from the sidebar, the Inbox's reminder and Playbooks): rules that
 * repeat or contradict each other, to settle first (components/Overlaps.tsx); the rules going out, each one can be edited, held back or deleted, with the agents it goes to; the lines coming out; the agents
 * written for (each one can be stopped) and the files, as diffs; then Apply. Below, the rules held back (each one can
 * be sent again) and earlier applies, each one undoable. An apply or undo updates the status (its event), so the
 * not-applied counts follow on their own; `waiting` is that count (`overlapping`, the overlaps to settle), and the page
 * asks again when either moves.
 */
export function Apply({ waiting: counted, overlapping, soon }: { waiting?: number; overlapping?: number; soon?: boolean } = {}) {
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [rules, setRules] = useState<ApplyRules>(NONE);
  const [overlaps, setOverlaps] = useState<Overlaps>(NO_OVERLAPS);
  /** Which agents still get rules (config): a stopped one's files may still change, its rules coming out. */
  const [giving, setGiving] = useState<Partial<Record<ApplyAgent, boolean>>>({});
  const [result, setResult] = useState<{ applyId: string; failed: Failed; replaced?: boolean } | null>(null);
  const [history, setHistory] = useState<Applied[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [shown, setShown] = useState(RECENT);
  /** The apply whose Undo was pressed: it asks first, as applying shows its changes first. */
  const [askUndo, setAskUndo] = useState<string | null>(null);
  /**
   * What the last undo did besides: files it left as they were (written by a later apply or edited since, or not
   * readable or writable), and how many rules it held back, as they would be written again by themselves.
   */
  const [undone, setUndone] = useState<{ skipped: string[]; held: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Why the changes could not be worked out: gone once they are, unlike a failed apply or undo. */
  const [planError, setPlanError] = useState<string | null>(null);
  /** Why the rules in it, or the ones to settle first, could not be read: the files alone don't say what goes out. */
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadHistory = () => api.get<Applied[]>('/api/applies').then((h) => (setHistory(h), setHistoryError(null)), (e: Error) => setHistoryError(e.message));
  /** The plan asked last: an answer to an earlier ask (overtaken by an apply, or by another change) is dropped. */
  const planAsk = useRef(0);
  /** What would go out now: asked again after any change here (a rule edited, held, deleted, an agent stopped). */
  const loadPlan = async () => {
    const ask = ++planAsk.current;
    let unread: string | null = null;
    const without = <T,>(empty: T) => (e: Error) => ((unread = e.message), empty);
    const [plan, ruleList, config, overlapping] = await Promise.all([
      api.get<Change[]>('/api/apply/plan').then((c) => ({ c }), (e: Error) => ({ error: e.message })),
      api.get<ApplyRules>('/api/apply/rules').catch(without(NONE)),
      api.get<{ agents?: Partial<Record<ApplyAgent, { rules?: boolean }>> }>('/api/config').catch(() => null),
      api.get<Overlaps>('/api/overlaps').catch(without(NO_OVERLAPS)),
    ]);
    if (ask !== planAsk.current) return;
    // Set together, so the files and the rules shown always come from the same moment.
    if ('c' in plan) {
      setChanges(plan.c);
      setPlanError(null);
    } else setPlanError(plan.error);
    setRulesError(unread);
    setRules(ruleList);
    setOverlaps(overlapping);
    if (config) setGiving(Object.fromEntries(Object.entries(config.agents ?? {}).map(([k, v]) => [k, v?.rules !== false])));
  };
  useEffect(() => {
    void loadHistory();
  }, []);
  // Asked again when the status's count moves while the page is open (a rule accepted in another window, learning).
  useEffect(() => {
    void loadPlan();
  }, [counted, overlapping]);
  useReload('', () => Promise.all([loadPlan(), loadHistory()]));
  /** After a change made here, an earlier result or undo note no longer describes the page. */
  const changed = () => (setError(null), setResult(null), setUndone(null), loadPlan());
  const agents = [...new Set((changes ?? []).flatMap((c) => (c.agent && c.agent !== 'shared' && !c.error && giving[c.agent] ? [c.agent] : [])))].sort(byOrder);
  const ok = changes?.filter((c) => !c.error) ?? [];
  const blocked = rules.going.filter((g) => g.blocked);
  const going = rules.going.filter((g) => !blocked.includes(g));
  /** What this apply does. In words as the sidebar counts it (format.ts waitingToApply): in rules, or in files when no rule changes. */
  const waiting = waitingToApply({ unapplied: going.length + rules.removing.length, unappliedFiles: ok.length });
  const inTheWay = (changes ?? []).filter(replaceable).map((c) => c.target);
  /** Applies everything that can go out, or only puts our skills where others by that name are (`replace`). */
  const apply = async (replace?: string[]) => {
    setBusy(true);
    setError(null);
    try {
      const done = await api.post<{ applyId: string; failed?: { target: string; reason: string }[] }>(replace ? '/api/apply/replace' : '/api/apply', replace && { targets: replace });
      // The plan it applied says what each file is (a skill in the way has words of its own).
      const kinds = new Map(changes?.map((c) => [c.target, c.kind]));
      setResult({ applyId: done.applyId, failed: (done.failed ?? []).map((f) => ({ ...f, kind: kinds.get(f.target) ?? '' })), replaced: !!replace });
      setUndone(null);
      await Promise.all([loadPlan(), loadHistory()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const undo = async (applyId: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ skipped?: string[]; held?: number }>(`/api/apply/${applyId}/undo`);
      setResult(null);
      setAskUndo(null);
      setUndone(r?.skipped?.length || r?.held ? { skipped: r.skipped ?? [], held: r.held ?? 0 } : null);
      await Promise.all([loadPlan(), loadHistory()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const why = (c: ApplyRules['going'][number]['change']) => (c === 'new' ? t('New') : c === 'changed' ? t('Changed since it reached your agents') : null);
  return (
    <main className="page wide apply-page">
      <PageHead title={t('Apply to your agents')} sub={t('Accepted rules go into a marked section of these files. Your own text around it is never changed.')}>
        {ok.length > 0 ? <button disabled={busy} onClick={() => void apply()}>{busy ? t('Applying…') : t('Apply {changes}', { changes: waiting.words })}</button> : null}
      </PageHead>
      {ok.length > 0 && !result ? (
        <p className="apply-summary muted" aria-label={t('What this apply changes')}>
          {[
            going.length ? <button type="button" key="g" className="link" onClick={() => jump('apply-going')}>{t('Adding: {rules}', { rules: plural(going.length, 'rule') })}</button> : null,
            rules.removing.length ? <button type="button" key="r" className="link" onClick={() => jump('apply-removing')}>{t('Removing: {rules}', { rules: plural(rules.removing.length, 'rule') })}</button> : null,
            <button type="button" key="f" className="link" onClick={() => jump('apply-files')}>{plural(ok.length, 'file')}</button>,
            soon ? <span key="s">{t('Applied automatically in a moment')}</span> : null,
          ].filter(Boolean).flatMap((x, i) => (i ? [<span key={`s${i}`} aria-hidden="true"> · </span>, x] : [x]))}
        </p>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {planError ? <LoadError onRetry={loadPlan}>{planError}</LoadError> : null}
      {rulesError && !planError ? <LoadError onRetry={loadPlan}>{t("Couldn't read which rules this changes: {error}", { error: rulesError })}</LoadError> : null}
      {result ? (
        <div role="status" className="callout plain apply-result">
          <span>
            {!result.applyId
              ? t('Nothing was written.')
              : result.replaced
              ? t('Replaced. To bring the old one back, undo this under Earlier applies.')
              : t('Applied. Your agents read these rules from their next session.')}
            {result.failed.length ? ` ${t('Skipped: {files}', { files: plural(result.failed.length, 'file') })}` : ''}
          </span>
          {result.failed.length ? (
            <ul className="plain">
              {result.failed.map((f) => <li key={f.target}><code>{tildify(f.target)}</code>: <span className="muted">{skipReason({ ...f, error: f.reason })}</span></li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
      {undone ? (
        <p role="status" className="callout plain">
          {sentences(
            undone.skipped.length ? t("Undone, except {files}: changed since, or JustLikeMe can't read or write it. If a later apply changed it, undo that one first.", { files: list(undone.skipped.map(tildify)) }) : t('Undone.'),
            undone.held ? t('Held back, so they are not written again until you send them: {rules}.', { rules: plural(undone.held, 'rule') }) : null,
          )}
        </p>
      ) : null}
      {!changes && !planError ? <Skeleton rows={3} label={t('Working out what would change…')} /> : null}
      {changes && changes.length === 0 && !result ? <p className="muted">{t('Your agents already have the latest rules.')}</p> : null}
      {changes ? <OverlapList o={overlaps} onChanged={changed} /> : null}
      {changes && going.length ? (
        <section id="apply-going" aria-label={t('Adding to your agents')}>
          <Head title={t('Adding to your agents')} n={going.length} />
          <ul className="plain outgoing-list">
            {going.map((g) => (
              <RuleItem key={`${g.rule.id}:${g.rule.text}`} r={g.rule} onChanged={changed}
                meta={[playbookTitle(g.rule.domain), why(g.change), t('To {agents}', { agents: names(g.agents) })].filter(Boolean).join(' · ')} />
            ))}
          </ul>
        </section>
      ) : null}
      {changes && blocked.length ? (
        <section aria-label={t("Can't be written yet")}>
          <Head title={t("Can't be written yet")} n={blocked.length} />
          <p className="muted part-help">{t('Files below says which file is in the way, and what to do.')}</p>
          <ul className="plain outgoing-list">
            {blocked.map((g) => <RuleItem key={`${g.rule.id}:${g.rule.text}`} r={g.rule} onChanged={changed} meta={[playbookTitle(g.rule.domain), t('To {agents}', { agents: names(g.agents) })].join(' · ')} />)}
          </ul>
        </section>
      ) : null}
      {changes && rules.removing.length ? (
        <section id="apply-removing" aria-label={t('Removing from your agents')}>
          <Head title={t('Removing from your agents')} n={rules.removing.length} />
          <ul className="plain outgoing-list">
            {rules.removing.map((x) => (
              <li key={x.text} className="outgoing">
                <div className="outgoing-body">
                  <span className="outgoing-text">{x.text}</span>
                  <span className="faint outgoing-meta" title={x.why.flatMap((w) => w.projects ?? []).map(tildify).join('\n') || undefined}>
                    {[...x.why.map(whyOut), t('From {agents}', { agents: names(x.agents) })].join(' · ')}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {changes && changes.length > 0 ? (
        <section id="apply-files" aria-label={t('Files')}>
          <div className="apply-files-head">
            <Head title={t('Files')} n={ok.length || changes.length} />
            {inTheWay.length > 1 ? <button type="button" className="ghost sm" disabled={busy} onClick={() => void apply(inTheWay)}>{t('Replace all {n} skipped skills', { n: inTheWay.length })}</button> : null}
          </div>
          <Targets agents={agents} onStopped={changed} />
          <ChangeList changes={changes} busy={busy} onReplace={(targets) => void apply(targets)} />
        </section>
      ) : null}
      {rules.held.length ? (
        <section aria-label={t('Held back')}>
          <Head title={t('Held back')} n={rules.held.length} />
          <p className="muted part-help">{t("Kept in your playbooks, but your agents don't get them.")}</p>
          <ul className="plain outgoing-list">
            {rules.held.map((r) => <RuleItem key={r.id} r={r} held meta={playbookTitle(r.domain)} onChanged={changed} />)}
          </ul>
        </section>
      ) : null}
      {historyError ? <LoadError onRetry={loadHistory}>{t("Couldn't read earlier applies: {error}", { error: historyError })}</LoadError> : null}
      {/* With the changes, not before them: they would push it down the page. */}
      {history.length && (changes || planError) ? (
        <section aria-label={t('Earlier applies')}>
          <Head title={t('Earlier applies')} n={history.length} />
          <ul className="plain applied-history">
            {history.slice(0, shown).map((h) => (
              <AppliedItem key={h.applyId} h={h} busy={busy} asking={askUndo === h.applyId} onUndo={() => void undo(h.applyId)}
                onAsk={(on) => { setAskUndo(on ? h.applyId : null); if (on) setUndone(null); }} />
            ))}
            {history.length > shown ? (
              <li className="applied applied-more">
                <button type="button" className="quiet sm" onClick={() => setShown(shown + MORE)}>{t('Show {n} more', { n: Math.min(MORE, history.length - shown) })}</button>
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
