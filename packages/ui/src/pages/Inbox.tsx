import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api } from '../api';
import { alreadyDecided, CandidateCard, ConflictPair, CoveredRow, isDecided, RelatedGroup } from '../components/CandidateCard';
import { PlaybookSuggestion, type PlaybookSuggestionData } from '../components/PlaybookSuggestion';
import { NotFollowedCard, StaleCard, staleReason } from '../components/RuleHealthCard';
import { learnNow, limitNote, RunFailed } from '../components/settings';
import { Notice } from '../components/Notice';
import { ConfirmBox, Empty, Icon, LoadError, PageHead, Segmented, Skeleton } from '../components/ui';
import { ago, byDay, dayLabel, decidedSummary, money, plural, waitingToApply, when } from '../format';
import { useAction } from '../hooks/useAction';
import { useConfig } from '../hooks/useConfig';
import { Drafts } from '../hooks/useDraft';
import { useReload } from '../hooks/useReload';
import { BATCH, composeBatch, setBatch, setShowAll, startBatch, useBatch, type DecisionKind } from '../inboxBatch';
import { locale, t } from '../i18n';
// Core's order, shared with `jlm review`: the one core file the UI bundles, as it needs no Node.
import { inboxGroups } from '../../../core/src/inboxorder';
import { byEvidence, noteProjectScopes, quoteCount, playbookTitle, scopeLabel, TYPE_LABEL, type Candidate, type DomainId, type NotFollowed, type Rule, type RuleHealth, type StaleRule, type Status } from '../types';

/** A rule backed by this many quotes shows its count in bold. */
const STRONG = 5;

/** The list's sections, in order; every row opens in the detail pane. */
type SectionId = 'playbooks' | 'clash' | 'unfollowed' | 'new' | 'covered' | 'stale' | 'waiting' | 'skipped' | 'day';
/** How decisions are listed: in groups by what they are, or newest first under day headings. */
type View = 'category' | 'time';
/** One row in the list. */
type Item =
  | { key: string; kind: 'playbook'; s: PlaybookSuggestionData }
  | { key: string; kind: 'pair'; newer: Candidate; older: Candidate }
  | { key: string; kind: 'rule'; c: Candidate; section: 'clash' | 'new' | 'covered' | 'waiting' }
  | { key: string; kind: 'unfollowed'; r: Rule; nf: NotFollowed }
  | { key: string; kind: 'stale'; r: Rule; s: StaleRule }
  /** Set aside with "Not now": nothing to decide, only to restore. */
  | { key: string; kind: 'skipped'; c: Candidate };
/** A run of rows under a heading; new rules have one per playbook. */
type Group = { id: string; section: SectionId; title: string; items: Item[] };

/** New rules by playbook, the biggest first; inside each, red lines then what was said most often. */
function byPlaybook(xs: Candidate[]): [DomainId, Candidate[]][] {
  const by = new Map<DomainId, Candidate[]>();
  for (const c of xs) by.set(c.domain, [...(by.get(c.domain) ?? []), c]);
  return [...by]
    .map(([d, cs]) => [d, cs.sort(byEvidence)] as [DomainId, Candidate[]])
    .sort((a, b) => b[1].length - a[1].length || playbookTitle(a[0]).localeCompare(playbookTitle(b[0])));
}

/** When a row's subject arrived: a suggestion's or playbook's creation, the last time a not-followed rule was said again. */
function itemTime(i: Item): string {
  if (i.kind === 'playbook') return i.s.createdAt ?? '';
  if (i.kind === 'pair') return i.newer.createdAt;
  if (i.kind === 'rule') return i.c.createdAt;
  if (i.kind === 'unfollowed') return i.nf.lastSaidAt;
  if (i.kind === 'skipped') return i.c.dismissedAt ?? i.c.createdAt;
  return i.s.lastSaidAt ?? i.s.lastWorkedAt ?? i.r.updatedAt;
}

/** The flagged rules with the rules they are about (a rule deleted since is left out). */
async function loadHealth(): Promise<{ unfollowed: { r: Rule; nf: NotFollowed }[]; stale: { r: Rule; s: StaleRule }[] }> {
  const h = await api.get<RuleHealth & { rules?: Rule[] }>('/api/rule-health');
  const rules = new Map((h.rules ?? []).map((r) => [r.id, r]));
  return {
    unfollowed: (h.notFollowed ?? []).flatMap((nf) => (rules.has(nf.ruleId) ? [{ r: rules.get(nf.ruleId)!, nf }] : [])),
    stale: (h.stale ?? []).flatMap((s) => (rules.has(s.ruleId) ? [{ r: rules.get(s.ruleId)!, s }] : [])),
  };
}

/**
 * Everything waiting on you, as a list in groups (like a mail inbox): select a row to see it in full beside the list.
 * New rules can be decided from the list itself (tick several, hover, or A / R), so the short ones need no click.
 * Rules your agents don't follow, and rules gone stale, are decided here too. Accepted rules reach the agents only on
 * Apply: while some have not, a reminder offers it here (the status's counts, in rules), and the done screens lead with it.
 * `target`: the suggestion to open on (a link from Activity), listed even when it is not in the batch.
 */
export function Inbox({ target, status, refreshStatus, onOpenLearningSettings, onOpenApply = () => {} }: { target?: string; status: Status | null; refreshStatus: () => void; onOpenLearningSettings?: () => void; onOpenApply?: () => void }) {
  const [cands, setCands] = useState<{ pending: Candidate[]; waiting?: Candidate[]; conflicts: [string, string][]; dismissed?: Candidate[] } | null>(null);
  const { cfg, put } = useConfig();
  /** The "Decide for me" button: asking, then the outcome of the pass. */
  const [deciding, setDeciding] = useState<'ask' | 'busy' | null>(null);
  const [decided, setDecided] = useState<{ note?: string; error?: string } | null>(null);
  // The outcome takes focus when it appears, so it is read out and focus is not lost with the box.
  const decidedRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (decided?.note) decidedRef.current?.focus();
  }, [decided?.note]);
  const [suggested, setSuggested] = useState<PlaybookSuggestionData[]>([]);
  const [health, setHealth] = useState<Awaited<ReturnType<typeof loadHealth>>>({ unfollowed: [], stale: [] });
  /** What the next apply changes, in rules: the reminder and the done screens open the Apply page. */
  const { n: toApply, words: unappliedWords, stuck } = waitingToApply(status?.counts);
  /** Nothing to ask for while it is about to be applied by itself. */
  const unapplied = status?.applySoon && !stuck ? 0 : toApply;
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The selected row, and on a narrow window whether its detail has the screen. */
  const [sel, setSel] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(!!target);
  /** On a wide window the detail pane can be closed for a full-width list; selecting a row opens it again. */
  /** The keyboard shortcuts, listed under the bar (the button beside the view switch, or ?). */
  const [keysOpen, setKeysOpen] = useState(false);
  const [paneClosed, setPaneClosed] = useState(() => {
    if (target) return false;
    try {
      return localStorage.getItem('jlm-inbox-pane') === 'closed';
    } catch {
      return false;
    }
  });
  const showPane = (on: boolean) => {
    setDetailOpen(on);
    setPaneClosed(!on);
    try {
      localStorage.setItem('jlm-inbox-pane', on ? 'open' : 'closed');
    } catch {
      /* per-viewer convenience only */
    }
  };
  /** Grouped by category (the default) or newest first; remembered per viewer. */
  const [view, setViewState] = useState<View>(() => {
    try {
      return localStorage.getItem('jlm-inbox-view') === 'time' ? 'time' : 'category';
    } catch {
      return 'category';
    }
  });
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem('jlm-inbox-view', v);
    } catch {
      /* per-viewer convenience only */
    }
  };
  /** Folded groups, once the user folds or opens one; until then covered and waiting start folded (see below). */
  const [foldedSet, setFolded] = useState<Set<string> | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<'reject' | 'merge' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Where the selection was, so the row that takes a decided one's place is selected next. */
  const lastAt = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  /** The latest load: an older one that answers after it (a card's change racing a decision) is dropped. */
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    // Suggested playbooks come with the rules, so the list does not shift under the selection.
    const [c, pbs, h] = await Promise.all([
      api.get<{ pending: Candidate[]; waiting?: Candidate[]; conflicts: [string, string][]; dismissed?: Candidate[] }>('/api/candidates'),
      api.get<PlaybookSuggestionData[]>('/api/playbook-suggestions'),
      loadHealth(),
    ]);
    if (seq !== loadSeq.current) return;
    setSuggested(Array.isArray(pbs) ? pbs : []);
    setHealth(h);
    setCands(c);
    // The sidebar's count follows on its own: every decision sends a "candidates" event, and App refreshes the status.
  }, []);

  const first = useCallback(() => load().then(() => setLoadError(null), (e: Error) => setLoadError(e.message)), [load]);
  useEffect(() => void first(), [first]);

  // Decided elsewhere (another window, `jlm review`) or added by learning: the open list follows. Not over a decision
  // being made here, which loads it again itself.
  useReload('candidates distill playbooks', () => (busy || deciding === 'busy' ? undefined : load().catch(() => {})));

  /** Something typed in the panel and not saved: its item stays there even if it was decided elsewhere meanwhile. */
  const [drafts, setDrafts] = useState(0);
  const countDrafts = useCallback((n: 1 | -1) => setDrafts((x) => x + n), []);
  const shownItem = useRef<Item | null>(null);

  // Learning waits for the agent's usage limit (it goes on by itself), or was turned off here, in Settings or in the tray.
  const paused = status?.jobs.find((j) => j.name === 'learn' && j.paused);
  const limit = limitNote(paused);
  noteProjectScopes([...(cands?.pending ?? []), ...(cands?.waiting ?? []), ...(cands?.dismissed ?? [])].map((c) => c.scope));

  const { pairs, clashes, imported, learned, covered, members } = inboxGroups<Candidate>(cands ?? { pending: [], conflicts: [] });
  const fresh = [...imported, ...learned];
  const waiting = [...(cands?.waiting ?? [])].sort((a, b) => b.confidence - a.confidence);

  // Every decision waiting, in the order they are asked: contradictions, rules your agents don't follow, suggested
  // playbooks, then new rules (red lines and the surest first). The keys are the rows' keys.
  const decisionList: { key: string; kind: DecisionKind }[] = [
    ...pairs.map(([n]) => ({ key: `pair:${n.id}`, kind: 'clash' as const })), ...clashes.map((c) => ({ key: c.id, kind: 'clash' as const })),
    ...health.unfollowed.map((x) => ({ key: `nf:${x.r.id}`, kind: 'unfollowed' as const })),
    ...suggested.map((x) => ({ key: `pb:${x.id}`, kind: 'playbook' as const })), ...fresh.map((c) => ({ key: c.id, kind: 'rule' as const })),
  ];
  const decisionKeys = decisionList.map((d) => d.key);
  const decisions = decisionKeys.length;
  // 10 at a time (inboxBatch.ts): the batch is fixed when it starts, so what learning adds meanwhile waits for the
  // next one, and finishing it is a moment of its own. "Show all" lists everything, as before.
  const batch = useBatch();
  /** Everything at once instead of ten at a time; shared with the sidebar badge (inboxBatch.ts). */
  const showAll = batch.all;
  const live = new Set(decisionKeys);
  const batchKeys = batch.keys ?? composeBatch(decisionList);
  const inBatch = new Set(batchKeys.filter((k) => live.has(k)));
  const queued = decisions - inBatch.size;
  // An Inbox of ten or fewer is listed as it is; once more than ten wait, batches go on until it is empty.
  const batchMode = !showAll && (decisions > BATCH || batch.keys !== null);
  useEffect(() => {
    if (!cands) return;
    if (showAll || !decisions) setBatch({ keys: null, left: null, quietAt: null, resting: false });
    else if (batch.keys === null) {
      if (decisions > BATCH) startBatch(composeBatch(decisionList));
    } else {
      setBatch({ left: inBatch.size });
      // Finished, whether or not "Next" or "Done for now" is chosen: the badge counts only what arrives from here.
      if (!inBatch.size && batch.quietAt === null) setBatch({ quietAt: decisions });
    }
  });
  // The groups, in the order things need you: decisions first, then what only adds quotes.
  const rule = (section: 'clash' | 'new' | 'covered' | 'waiting') => (c: Candidate): Item => ({ key: c.id, kind: 'rule', c, section });
  const allGroups: Group[] = [
    { id: 'playbooks', section: 'playbooks' as const, title: t('Suggested playbooks'), items: suggested.map((s): Item => ({ key: `pb:${s.id}`, kind: 'playbook', s })) },
    {
      id: 'clash', section: 'clash' as const, title: t('Contradictions'),
      items: [...pairs.map(([newer, older]): Item => ({ key: `pair:${newer.id}`, kind: 'pair', newer, older })), ...clashes.map(rule('clash'))],
    },
    { id: 'unfollowed', section: 'unfollowed' as const, title: t('Not followed'), items: health.unfollowed.map((x): Item => ({ key: `nf:${x.r.id}`, kind: 'unfollowed', ...x })) },
    ...[...new Set(imported.map((c) => c.imported!))].map((file) => ({ id: `new:from:${file}`, section: 'new' as const, title: t('Imported from {file}', { file }), items: imported.filter((c) => c.imported === file).map(rule('new')) })),
    ...byPlaybook(learned).map(([d, cs]) => ({ id: `new:${d}`, section: 'new' as const, title: playbookTitle(d), items: cs.map(rule('new')) })),
    { id: 'covered', section: 'covered' as const, title: t('Already covered'), items: covered.map(rule('covered')) },
    { id: 'stale', section: 'stale' as const, title: t('Possibly stale'), items: health.stale.map((x): Item => ({ key: `st:${x.r.id}`, kind: 'stale', ...x })) },
    { id: 'waiting', section: 'waiting' as const, title: t('Waiting for more evidence'), items: waiting.map(rule('waiting')) },
    { id: 'skipped', section: 'skipped' as const, title: t('Skipped'), items: (cands?.dismissed ?? []).map((c): Item => ({ key: `sk:${c.id}`, kind: 'skipped', c })) },
  ].filter((g) => g.items.length);
  const targetIs = (i: Item) => (i.kind === 'pair' ? i.newer.id === target || i.older.id === target : i.kind === 'playbook' ? i.s.id === target : i.kind === 'rule' && i.c.id === target);
  const targetGroup = target ? allGroups.find((g) => g.items.some(targetIs)) : undefined;
  const targetKey = targetGroup?.items.find(targetIs)?.key;
  const batchDone = batchMode && batch.keys !== null && !inBatch.size && decisions > 0 && !targetKey;
  // In a batch only its decisions are listed. What only adds quotes, may be stale or waits for more evidence stays
  // below them, folded, as it is no decision of the batch's.
  const isDecision = (g: Group) => g.section === 'playbooks' || g.section === 'clash' || g.section === 'unfollowed' || g.section === 'new';
  const byCategory = !batchMode
    ? allGroups
    : allGroups.map((g) => (isDecision(g) ? { ...g, items: g.items.filter((i) => inBatch.has(i.key) || i.key === targetKey) } : g)).filter((g) => g.items.length);
  // Newest first: the decisions under day headings; what only adds quotes, may be stale or waits stays below, folded.
  const groups: Group[] =
    view === 'category'
      ? byCategory
      : [
          ...byDay(
            byCategory.filter(isDecision).flatMap((g) => g.items).sort((a, b) => itemTime(b).localeCompare(itemTime(a))),
            itemTime,
          ).map(({ day, rows }): Group => ({ id: `day:${day}`, section: 'day', title: day, items: rows })),
          ...byCategory.filter((g) => !isDecision(g)),
        ];
  const newCount = groups.filter((g) => g.section === 'new').reduce((n, g) => n + g.items.length, 0);
  // What waits for more evidence and what may be stale start folded, and so does what is already covered while
  // anything else is left.
  const folded = foldedSet ?? new Set(['waiting', 'stale', 'skipped', ...(decisions || suggested.length ? ['covered'] : [])].filter((id) => id !== targetGroup?.id));
  // Rows that can be selected: those in open groups.
  const order = groups.filter((g) => !folded.has(g.id)).flatMap((g) => g.items);
  // Red lines among what waits on you, pairs that disagree included (a covered one is already a rule you accepted).
  const redlines = [...clashes, ...fresh, ...pairs.flat()].filter((c) => c.type === 'redline').length;

  // The selection follows the list: a decided row is replaced by the one now in its place; the first decision is
  // selected to start with.
  // As it was when typing began: decided or merged elsewhere, it would otherwise go or become another kind of card.
  const kept = drafts > 0 && shownItem.current?.key === sel ? shownItem.current : undefined;
  const current = kept ?? order.find((i) => i.key === sel) ?? order.find((i) => i.key === targetKey) ?? order[Math.min(lastAt.current, order.length - 1)] ?? null;
  const at = current ? order.findIndex((i) => i.key === current.key) : -1;
  // After every render, on purpose (no dependency list): the list can change under the selection at any time. It
  // settles, as it sets the selection only when it differs.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Only when nothing chose another row since this render: a click can land before this effect runs.
    if (current && current.key !== sel) setSel((s) => (s === sel ? current.key : s));
    shownItem.current = current;
    if (at >= 0) lastAt.current = at;
  });

  useEffect(() => {
    if (!targetKey) return;
    const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [];
    [...rows].find((el) => el.dataset.key === targetKey)?.scrollIntoView?.({ block: 'center' });
  }, [targetKey]);

  // Keys pressed with nothing focused (the Inbox just opened, or after a click on empty space) go to the list too.
  // Not while a dialog is open, and the arrows keep scrolling the page.
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const onPageKey = (e: globalThis.KeyboardEvent) => {
      const at = document.activeElement;
      // Not a key the list has already handled (a toggle such as ? would otherwise flip twice).
      if (e.defaultPrevented || (at && at !== document.body)) return;
      if (e.key.startsWith('Arrow') || document.querySelector('[aria-modal="true"]')) return;
      keyRef.current(e as never);
    };
    window.addEventListener('keydown', onPageKey);
    return () => window.removeEventListener('keydown', onPageKey);
  }, []);

  const ids = new Set(fresh.map((c) => c.id));
  const selected = [...picked].filter((id) => ids.has(id));
  const pick = (id: string, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const fold = (id: string) => setFolded(() => { const n = new Set(folded); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const choose = (key: string) => (setSel(key), showPane(true));

  /**
   * `reject`: it's wrong, never suggested again. `dismiss` ("Not now"): it leaves the Inbox and teaches nothing; if
   * you keep saying it, it is suggested afresh, and the Skipped group can bring it back now.
   */
  async function decide(list: string[], kind: 'accept' | 'reject' | 'dismiss') {
    setBusy(true);
    setError(null);
    try {
      for (const id of list) {
        await api.post(`/api/candidates/${id}`, { kind }).catch((e) => {
          // One of several decided elsewhere meanwhile is no reason to leave out the rest.
          if (!isDecided(e)) throw e;
          setError(alreadyDecided());
        });
        // Rejecting a combined rule rejects what it was written from too. An older same-habit group's members are not
        // rejected with its lead: they were never shown, and come back as rows of their own.
        if (kind === 'reject' && [...(cands?.pending ?? []), ...(cands?.waiting ?? [])].find((c) => c.id === id)?.combines) for (const m of members.get(id) ?? []) await api.post(`/api/candidates/${m.id}`, { kind: 'reject' });
      }
      setPicked(new Set());
      setConfirm(null);
    } catch (e) {
      setError((e as Error).message);
    }
    await reload();
  }

  /** Brings a suggestion set aside with "Not now" back to the Inbox. */
  async function restoreSkipped(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/candidates/${id}/restore`);
    } catch (e) {
      setError((e as Error).message);
    }
    await reload();
  }

  /**
   * Decides what is ready in one pass and applies (core autoResolve); `always` also turns "decide for me" on, which
   * starts that same pass. The outcome stays in a note; the run is in Activity as "Decided for you".
   */
  async function decideForMe(always: boolean) {
    setDeciding('busy');
    try {
      if (always && !(await put({ review: 'auto' }, (c) => ({ ...c, review: 'auto' })))) {
        setDecided({ error: t("Couldn't turn on Decide for me. Try again.") });
        setDeciding('ask');
        return;
      }
      const run = await api.post<{ status: string; output?: string; error?: string }>('/api/inbox/decide');
      setDecided(run.status === 'done' ? { note: decidedSummary(run.output) ?? undefined } : { error: run.error });
      setDeciding(run.status === 'done' ? null : 'ask');
      await reload();
    } catch (e) {
      setDecided({ error: (e as Error).message });
      setDeciding('ask');
    }
  }

  /** Reloads after a decision; a failed reload is shown instead of leaving the list stuck busy. */
  async function reload() {
    try {
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** Merges every covered suggestion into the accepted rule it matches: the rule keeps its wording and gains the quotes. */
  async function mergeAll() {
    setBusy(true);
    setError(null);
    try {
      for (const c of covered) await api.post(`/api/candidates/${c.id}`, { kind: 'attach', ruleId: c.similar!.id });
      setConfirm(null);
    } catch (e) {
      setError((e as Error).message);
    }
    await reload();
  }

  /** After a health decision: the list reloads, and the status recounts what is not applied yet. */
  const healthChanged = () => (refreshStatus(), load());

  const learning = useAction();
  /** Turned off: on again. Waiting for the usage limit: tried now; if it is still used up the notice comes back. */
  const resume = () => learning.run(async () => {
    if (!paused?.pausedUntil) {
      await api.post('/api/jobs/learn/resume');
      refreshStatus();
      return;
    }
    await learnNow(paused, refreshStatus).catch((e: Error) => {
      if (!(e instanceof RunFailed && e.kind === 'quota')) throw e;
    });
  });

  /** Creates a suggested playbook under its suggested name, or turns it down (its card's two buttons). */
  async function decidePlaybook(x: PlaybookSuggestionData, kind: 'accept' | 'reject') {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/playbook-suggestions/${x.id}`, kind === 'accept' ? { kind, title: x.title } : { kind });
    } catch (e) {
      setError((e as Error).message);
    }
    await reload();
  }

  /**
   * J / K or the arrows move the selection; A / R decide a new rule or a suggested playbook, X ticks a new rule, Enter
   * goes into the detail. Also reached from the page itself (below), so the keys work before anything is clicked.
   */
  function onKey(e: Pick<KeyboardEvent<HTMLElement>, 'key' | 'repeat' | 'target' | 'metaKey' | 'ctrlKey' | 'altKey' | 'preventDefault'>) {
    const el = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || busy || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    const k = e.key.toLowerCase();
    // A key held down moves on through the list, but decides only once.
    if (e.repeat && !/^([jk]|arrow(up|down))$/.test(k)) return;
    const move = (d: number) => {
      const next = order[Math.max(0, Math.min(order.length - 1, at + d))];
      if (next) {
        setSel(next.key);
        const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [];
        [...rows].find((el) => el.dataset.key === next.key)?.querySelector<HTMLElement>('.inbox-row-main')?.focus();
      }
    };
    const target = current?.kind === 'rule' && (current.section === 'new' || current.section === 'waiting') ? current.c : null;
    if (k === 'j' || k === 'arrowdown') move(1);
    else if (k === 'k' || k === 'arrowup') move(-1);
    else if (k === 'a' && target) void decide([target.id], 'accept');
    else if (k === 'r' && target) void decide([target.id], 'reject');
    else if (k === 's' && target) void decide([target.id], 'dismiss');
    else if ((k === 'a' || k === 'r') && current?.kind === 'playbook') void decidePlaybook(current.s, k === 'a' ? 'accept' : 'reject');
    else if (k === 'x' && target && current?.kind === 'rule' && current.section === 'new') pick(target.id, !picked.has(target.id));
    else if (k === '?') setKeysOpen((o) => !o);
    else if (k === 'escape' && keysOpen) setKeysOpen(false);
    else if (k === 'escape' && !paneClosed) showPane(false);
    else if (k === 'enter' && current) {
      showPane(true);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.inbox-detail [data-review], .inbox-detail button')?.focus());
    } else return;
    e.preventDefault();
  }

  const row = (i: Item) => {
    const on = current?.key === i.key;
    // The rule or suggestion a row is about (a suggested playbook and a pair have none of their own).
    const c = i.kind === 'rule' || i.kind === 'skipped' ? i.c : i.kind === 'unfollowed' || i.kind === 'stale' ? i.r : null;
    const isNew = i.kind === 'rule' && i.section === 'new';
    const text = i.kind === 'playbook' ? i.s.title : i.kind === 'pair' ? i.newer.text : c!.text;
    // What matters at a glance, after the text: where it applies (when not everywhere), how it relates to your rules,
    // and how strongly it is backed (STRONG quotes or more stands out).
    const parts: ReactNode[] = [];
    if (i.kind === 'playbook') parts.push(t('{n} rules would move here', { n: i.s.items.length }));
    else if (i.kind === 'unfollowed') parts.push(t('Said again in {sessions}', { sessions: plural(i.nf.sessions, 'session') }));
    else if (i.kind === 'stale') parts.push(staleReason(i.s));
    else if (i.kind === 'pair') parts.push(t('Disagrees with: {text}', { text: i.older.text }));
    else if (i.kind === 'skipped') parts.push(t('Skipped {when}', { when: ago(i.c.dismissedAt ?? i.c.createdAt) }));
    else if (i.section === 'clash') parts.push(t('Contradicts: {text}', { text: i.c.conflictsRule!.text }));
    else if (i.section === 'covered') parts.push(t('Already says: {text}', { text: i.c.similar!.text }));
    else if (i.c.imported) {
      if (view === 'category') parts.push(playbookTitle(i.c.domain));
    } else {
      // The count first, so a long project name can't cut it off.
      const q = quoteCount(i.c);
      parts.push(<span key="q" className={q >= STRONG ? 'strong' : undefined}>{plural(q, 'quote')}</span>);
    }
    if (c && c.scope !== 'global') parts.push(<span key="scope" className="inbox-chip">{scopeLabel(c.scope)}</span>);
    if (view === 'time') {
      // Without its group heading, a row says what it is; and when it came, which is what this view is ordered by.
      // The time goes before the details, so a long quoted rule can't cut it off.
      const at = itemTime(i);
      // The day is in the heading: today's rows say how long ago, older ones the time of day.
      const label = at && (dayLabel(at) === t('Today') ? ago(at) : new Date(at).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }));
      const kind = i.kind === 'rule' && i.section === 'new' ? (i.c.imported ? t('Imported from {file}', { file: i.c.imported }) : playbookTitle(i.c.domain)) : where(i);
      parts.unshift(<span key="kind" className="inbox-kind">{kind}</span>, ...(at ? [<time key="at" dateTime={at} title={when(at)}>{label}</time>] : []));
    }
    // One colour per kind of attention: red lines, contradictions, suggested playbooks. The rest stay neutral, and
    // what only adds quotes (covered) or waits for a second mention is quieter.
    // What was set aside is quiet whatever it is: nothing there waits on you.
    const level =
      i.kind === 'skipped' ? ' p-low'
      : c?.type === 'redline' ? ' p-red'
      : i.kind === 'pair' || (i.kind === 'rule' && i.section === 'clash') ? ' p-amber'
      : i.kind === 'playbook' ? ' p-blue'
      : i.kind === 'stale' || (i.kind === 'rule' && (i.section === 'covered' || i.section === 'waiting')) ? ' p-low'
      : '';
    return (
      <li key={i.key} className={`inbox-row${on ? ' on' : ''}${level}`} data-key={i.key} aria-current={on || undefined}>
        {/* Every row keeps the checkbox's place, so the texts line up whether or not a row can be ticked. */}
        {isNew ? <input type="checkbox" checked={picked.has(c!.id)} onChange={(e) => pick(c!.id, e.target.checked)} aria-label={t('Select: {rule}', { rule: c!.text })} /> : <span className="inbox-tick-slot" />}
        <button className="inbox-row-main" onClick={() => choose(i.key)} aria-label={text}>
          <span className="inbox-row-text">
            {c ? <span className={`tag tag-${c.type}`}>{c.type === 'rule' ? null : TYPE_LABEL[c.type]}</span> : null}
            {text}
          </span>
          <span className="inbox-row-meta">{parts.map((x, k) => <span key={k}>{k ? ' · ' : ''}{x}</span>)}</span>
        </button>
        {c && i.kind === 'rule' && (isNew || i.section === 'waiting') ? (
          <span className="inbox-row-acts">
            <button className="sm act-accept" disabled={busy} onClick={() => void decide([c.id], 'accept')} aria-label={t('Accept: {rule}', { rule: c.text })} title={t('Accept (A)')}><Icon name="check" size={14} /></button>
            <button className="sm act-skip" disabled={busy} onClick={() => void decide([c.id], 'dismiss')} aria-label={t('Not now: {rule}', { rule: c.text })} title={t('Not now (S): hide it; it comes back if you keep saying it')}><Icon name="clock" size={14} /></button>
            <button className="sm act-reject" disabled={busy} onClick={() => void decide([c.id], 'reject')} aria-label={t('Reject: {rule}', { rule: c.text })} title={t("Reject (R): it's wrong; never suggested again")}><Icon name="close" size={14} /></button>
          </span>
        ) : i.kind === 'skipped' ? (
          <span className="inbox-row-acts">
            <button className="sm act-restore" disabled={busy} onClick={() => void restoreSkipped(i.c.id)} aria-label={t('Restore: {rule}', { rule: i.c.text })} title={t('Back to the Inbox')}><Icon name="undo" size={14} /></button>
          </span>
        ) : null}
      </li>
    );
  };

  const groupHead = (g: Group) => {
    const open = !folded.has(g.id);
    const ruleIds = g.section === 'new' ? g.items.map((i) => (i as { c: Candidate }).c.id) : [];
    const all = ruleIds.length > 0 && ruleIds.every((id) => picked.has(id));
    const some = !all && ruleIds.some((id) => picked.has(id));
    return (
      <div className={`inbox-group-head${g.section === 'new' ? ' sub' : ' bare'}`}>
        {g.section === 'new' ? (
          <input
            type="checkbox"
            checked={all}
            ref={(el) => { if (el) el.indeterminate = some; }}
            onChange={(e) => setPicked((s) => { const n = new Set(s); for (const id of ruleIds) if (e.target.checked) n.add(id); else n.delete(id); return n; })}
            aria-label={t('Select all in {area}', { area: g.title })}
          />
        ) : null}
        <button className="inbox-group-toggle" aria-expanded={open} onClick={() => fold(g.id)}>
          {g.section === 'new' ? null : <Icon name="chevron" size={13} />}
          <span className="inbox-group-name">{g.title}</span>
          <span className={`count${g.section === 'clash' || g.section === 'unfollowed' ? ' warn' : g.section === 'covered' || g.section === 'stale' || g.section === 'waiting' || g.section === 'skipped' ? ' quiet' : ''}`}>{g.items.length}</span>
          {g.section === 'new' ? <Icon name="chevron" size={13} /> : null}
        </button>
        {g.section === 'covered' && open ? <button className="ghost sm" onClick={() => setConfirm('merge')}>{t('Merge all {n}', { n: covered.length })}</button> : null}
      </div>
    );
  };

  const detail = (i: Item | null): ReactNode => {
    if (!i) return <p className="muted inbox-detail-empty">{t('Select something on the left to see it here.')}</p>;
    if (i.kind === 'playbook') return <PlaybookSuggestion key={i.key} s={i.s} onChanged={load} />;
    if (i.kind === 'pair') return <ConflictPair key={i.key} newer={i.newer} older={i.older} onChanged={load} />;
    if (i.kind === 'unfollowed') return <NotFollowedCard key={i.key} r={i.r} nf={i.nf} onChanged={healthChanged} />;
    if (i.kind === 'stale') return <StaleCard key={i.key} r={i.r} s={i.s} onChanged={healthChanged} />;
    if (i.kind === 'skipped') {
      return (
        <article key={i.key} className="entry skipped-card">
          <div className="entry-meta">
            <span className={`tag tag-${i.c.type}`}>{TYPE_LABEL[i.c.type]}</span>
            <span>{playbookTitle(i.c.domain)}</span>
          </div>
          <p className="rule-text">{i.c.text}</p>
          <p className="muted">{t('You chose Not now. Nothing was learned from that: if you keep saying it, it is suggested again.')}</p>
          <div className="actions">
            <button className="sm" disabled={busy} onClick={() => void restoreSkipped(i.c.id)}>{t('Back to the Inbox')}</button>
          </div>
        </article>
      );
    }
    const c = i.c;
    const under = members.get(c.id);
    if (i.section === 'covered') return <ul key={i.key} className="covered-list"><CoveredRow c={c} onChanged={load} /></ul>;
    const inArea = i.section === 'new';
    if (under && c.combines) return <CandidateCard key={i.key} c={c} onChanged={load} inArea={inArea} alsoReject={under.map((m) => m.id)} />;
    if (under) return <RelatedGroup key={i.key} items={[c, ...under]} onChanged={load} />;
    return <CandidateCard key={i.key} c={c} onChanged={load} inArea={inArea} />;
  };
  const where = (i: Item | null) => {
    if (!i) return '';
    if (i.kind === 'playbook') return t('Suggested playbook');
    if (i.kind === 'unfollowed') return t('Not followed');
    if (i.kind === 'stale') return t('Possibly stale');
    if (i.kind === 'skipped') return t('Skipped');
    if (i.kind === 'pair' || i.section === 'clash') return t('Contradiction');
    if (i.section === 'covered') return t('Already covered');
    if (i.section === 'waiting') return t('Waiting for more evidence');
    return t('New rule');
  };

  const nothing = cands && !groups.some((g) => g.section !== 'skipped') && !batchDone;
  /** The done screens lead with Apply while accepted rules have not reached the agents (the reminder bar steps aside). */
  const applyFirst = !!unapplied && !stuck;
  const notAppliedLine = t("{changes} not applied yet: your agents don't get accepted rules until you apply them.", { changes: unappliedWords });
  // What "Decide for me" can settle (core autoResolve): new rules, repeats, suggested playbooks, and rules not followed
  // that have firmer wording. Contradictions, imported and stale rules and what waits for a second mention stay.
  const decidable = learned.length + covered.filter((c) => !c.imported).length + suggested.length + health.unfollowed.filter((x) => x.nf.stronger).length;
  return (
    <main className="page wide inbox">
      <PageHead title={t('Inbox')} sub={t('What needs your decision.')}>
        {cfg && cfg.review !== 'auto' && decidable ? (
          <button type="button" className="ghost" aria-expanded={!!deciding} disabled={deciding === 'busy'} onClick={() => (setDecided(null), setDeciding(deciding ? null : 'ask'))}>
            <Icon name="check" size={14} />
            {t('Decide for me')}
          </button>
        ) : null}
      </PageHead>
      {deciding ? (
        <ConfirmBox
          label={t('Decide for me')}
          error={decided?.error}
          actions={
            <>
              <button autoFocus disabled={deciding === 'busy'} onClick={() => void decideForMe(false)}>{deciding === 'busy' ? t('Deciding…') : t('Decide now')}</button>
              <button className="ghost" disabled={deciding === 'busy'} onClick={() => void decideForMe(true)}>{t('Always decide for me')}</button>
              <button className="quiet" disabled={deciding === 'busy'} onClick={() => setDeciding(null)}>{t('Cancel')}</button>
            </>
          }
        >
          <p>{t("JustLikeMe accepts every rule that is ready, merges repeats into the rules you have, creates the suggested playbooks, gives firmer wording to rules your agents don't follow, and applies it all to your agents. Contradictions and imported rules stay here for you. Every rule can be deleted and every apply undone.")}</p>
        </ConfirmBox>
      ) : null}
      {decided?.note ? <p className="callout" role="status" tabIndex={-1} ref={decidedRef}>{decided.note}</p> : null}
      {cfg?.review === 'auto' ? (
        <p className="callout">
          <span>{t('Decide for me is on: after each learning run JustLikeMe accepts what it learned and applies it. What is left here needs you.')}</span>
          {onOpenLearningSettings ? <button type="button" className="ghost sm" onClick={onOpenLearningSettings}>{t('Learning settings')}</button> : null}
        </p>
      ) : null}
      {status?.agents[status.learner ?? 'claude']?.warnings?.map((w) => (
        <p key={w.code} className="callout" role="alert">
          <span><strong>{w.message}</strong> <span className="muted">{w.hint}</span></span>
        </p>
      ))}
      {paused ? (
        <p className="callout">
          <span>
            {limit ? limit : <><strong>{t('Learning is off')}</strong> <span className="muted">{t('Nothing new is suggested until you turn it on.')}</span></>}
          </span>{' '}
          <button className="ghost sm" disabled={learning.busy} onClick={() => void resume()}>{limit ? t('Try now') : t('Turn on')}</button>
        </p>
      ) : null}
      {learning.error ? <Notice red onClose={() => learning.setError(null)}>{learning.error}</Notice> : null}
      {/* A decision from a row or a key has no box of its own to show what went wrong. */}
      {error && !selected.length && confirm !== 'merge' ? <Notice red onClose={() => setError(null)}>{error}</Notice> : null}
      {status?.spending?.over && status.spending.budgetUsd !== undefined ? (
        <p className="callout">
          <span>
            <strong>{t("This month's learning budget is used up")}</strong>
            <span className="muted"> ({t('≈{spent} of {budget}; learning goes on next month', { spent: money(status.spending.usd), budget: money(status.spending.budgetUsd) })})</span>
          </span>{' '}
          {onOpenLearningSettings ? <button className="ghost sm" onClick={onOpenLearningSettings}>{t('Learning settings')}</button> : null}
        </p>
      ) : null}
      {unapplied && (stuck || (!nothing && !batchDone)) ? (
        <p className="callout" role="status">
          <span>
            <strong>{t('{changes} not applied yet', { changes: unappliedWords })}</strong>{' '}
            <span className="muted">{stuck ? t("The files they go into can't be written.") : t("Your agents don't get accepted rules until you apply them.")}</span>
          </span>
          <button type="button" className="sm" onClick={onOpenApply}>{stuck ? t('See why') : t('Review and apply')}</button>
        </p>
      ) : null}
      {!cands && loadError ? <LoadError onRetry={first}>{loadError}</LoadError> : !cands ? <Skeleton rows={4} /> : null}
      {nothing ? (
        <Empty title={t("You're all caught up")}>
          {applyFirst ? (
            <>
              <p>{notAppliedLine}</p>
              <button type="button" onClick={onOpenApply}>{t('Review and apply')}</button>
            </>
          ) : (
            t('New rules show up here as you keep working with your agents.')
          )}
        </Empty>
      ) : null}
      {/* Nothing waits, but some were set aside: only their group, under the all-clear, without the list's chrome. */}
      {nothing ? groups.filter((g) => g.section === 'skipped').map((g) => (
        <section key={g.id} className="inbox-list inbox-skipped-only" aria-label={g.title}>
          {groupHead(g)}
          {!folded.has(g.id) ? <ul className="inbox-rows">{g.items.map(row)}</ul> : null}
        </section>
      )) : null}
      {cands && batchDone ? (
        <section className="batch-done" aria-label={t('Batch done')}>
          <Icon name="check" size={20} />
          {!batch.resting ? (
            <>
              <h2>{t('Batch done')}</h2>
              <p className="muted">{plural(queued, '{n} more is waiting.', '{n} more are waiting, the most important first.')}</p>
              {applyFirst ? <p>{notAppliedLine}</p> : null}
              <div className="actions">
                {applyFirst ? <button type="button" autoFocus onClick={onOpenApply}>{t('Apply {changes}', { changes: unappliedWords })}</button> : null}
                <button type="button" className={applyFirst ? 'ghost' : undefined} autoFocus={!applyFirst} onClick={() => startBatch(composeBatch(decisionList))}>{t('Next {n}', { n: Math.min(BATCH, queued) })}</button>
                <button type="button" className="ghost" onClick={() => setBatch({ resting: true, quietAt: Math.min(batch.quietAt ?? decisions, decisions) })}>{t('Done for now')}</button>
              </div>
            </>
          ) : (
            <>
              <h2>{t('Done for now')}</h2>
              <p className="muted">{plural(decisions, '{n} decision waits for your next batch. Until then the sidebar counts only what is new.', '{n} decisions wait for your next batch. Until then the sidebar counts only what is new.')}</p>
              {applyFirst ? <p>{notAppliedLine}</p> : null}
              <div className="actions">
                {applyFirst ? <button type="button" onClick={onOpenApply}>{t('Apply {changes}', { changes: unappliedWords })}</button> : null}
                <button type="button" className={applyFirst ? 'ghost' : undefined} onClick={() => startBatch(composeBatch(decisionList))}>{t('Review the next {n}', { n: Math.min(BATCH, decisions) })}</button>
              </div>
            </>
          )}
        </section>
      ) : null}
      {cands && groups.length && !nothing ? (
        <div className={`inbox-split${detailOpen ? ' detail-open' : ''}${paneClosed || (batchDone && !current) ? ' pane-closed' : ''}`}>
          <div className="inbox-list" ref={listRef} onKeyDown={onKey} aria-label={t('Inbox items')} role="region">
            {/* With the batch done there is nothing to order or count: what only adds quotes or may be stale is left. */}
            {batchDone ? null : <>
            {batchMode ? (
              <span className="batch-bar" role="progressbar" aria-label={t('This batch')} aria-valuemin={0} aria-valuemax={batchKeys.length} aria-valuenow={batchKeys.length - inBatch.size}>
                <i style={{ width: `${Math.round(((batchKeys.length - inBatch.size) / Math.max(1, batchKeys.length)) * 100)}%` }} />
              </span>
            ) : null}
            <div className="inbox-bar">
              {batchMode ? (
                <p className="batch-line" aria-live="polite">
                  <strong>{t('{n} of {total}', { n: batchKeys.length - inBatch.size, total: batchKeys.length })}</strong>
                  {' · '}<button type="button" className="link" onClick={() => setShowAll(true)}>{t('Show all {n}', { n: decisions })}</button>
                </p>
              ) : (
                <p className="inbox-summary muted" aria-live="polite">
                  {decisions ? plural(decisions, 'decision') : t('No decisions waiting')}
                  {/* One or the other: both do not fit on the line, and each red line's row is marked anyway. */}
                  {showAll && decisions > BATCH ? (
                    <> · <button type="button" className="link" onClick={() => setShowAll(false)}>{t('{n} at a time', { n: BATCH })}</button></>
                  ) : redlines ? <span className="red-note"> · {plural(redlines, 'red line')}</span> : null}
                </p>
              )}
              <div className="inbox-bar-end">
                <button type="button" className={`quiet sm inbox-keys-toggle${keysOpen ? ' on' : ''}`} aria-expanded={keysOpen} aria-controls="inbox-keys" onClick={() => setKeysOpen((o) => !o)} aria-label={t('Keyboard shortcuts (?)')} title={t('Keyboard shortcuts (?)')}>
                  <Icon name="keyboard" size={15} />
                </button>
                <Segmented<View> name={t('Arrange the Inbox')} value={view} options={[['category', t('By category')], ['time', t('Newest first')]]} onChange={setView} />
              </div>
            </div>
            {keysOpen ? (
              <div className="inbox-keys" id="inbox-keys" role="region" aria-label={t('Keyboard shortcuts')}>
                <dl>
                  <div><dt><kbd>J</kbd><kbd>↓</kbd></dt><dd>{t('Next item')}</dd></div>
                  <div><dt><kbd>K</kbd><kbd>↑</kbd></dt><dd>{t('Previous item')}</dd></div>
                  <div><dt><kbd>Enter</kbd></dt><dd>{t('Open it in the panel')}</dd></div>
                  <div><dt><kbd>Esc</kbd></dt><dd>{t('Close the panel')}</dd></div>
                  <div><dt><kbd>A</kbd></dt><dd>{t('Accept the rule, or create the playbook')}</dd></div>
                  <div><dt><kbd>S</kbd></dt><dd>{t('Not now: hide the rule without rejecting it')}</dd></div>
                  <div><dt><kbd>R</kbd></dt><dd>{t('Reject the rule, or turn down the playbook')}</dd></div>
                  <div><dt><kbd>X</kbd></dt><dd>{t('Tick a new rule, to decide several at once')}</dd></div>
                  <div><dt><kbd>?</kbd></dt><dd>{t('Show or hide these shortcuts')}</dd></div>
                </dl>
              </div>
            ) : null}
            </>}
            {groups.map((g, gi) => (
              <section key={g.id} className={`inbox-group ${g.section}`} aria-label={g.title}>
                {g.section === 'new' && groups[gi - 1]?.section !== 'new' ? <h2 className="inbox-section-title">{t('New rules')} <span className="count">{newCount}</span></h2> : null}
                {groupHead(g)}
                {g.section === 'covered' && confirm === 'merge' ? (
                  <ConfirmBox
                    label={t('Merge all')}
                    error={error}
                    actions={<>
                      <button className="sm" disabled={busy} onClick={() => void mergeAll()}>{t('Merge {n} suggestions', { n: covered.length })}</button>
                      <button className="ghost sm" disabled={busy} onClick={() => (setConfirm(null), setError(null))}>{t('Cancel')}</button>
                    </>}
                  >
                    <p>{t('Each one goes into the rule it repeats. The rules keep their wording.')}</p>
                  </ConfirmBox>
                ) : null}
                {!folded.has(g.id) ? <ul className="inbox-rows">{g.items.map(row)}</ul> : null}
              </section>
            ))}
            {selected.length ? (
              <div className="bulk-bar" role="region" aria-label={t('Selected rules')}>
                {confirm === 'reject' ? (
                  <ConfirmBox
                    label={t('Reject selected')}
                    error={error}
                    actions={<>
                      <button className="danger sm" disabled={busy} onClick={() => void decide(selected, 'reject')}>{t('Reject {n}', { n: selected.length })}</button>
                      <button className="ghost sm" disabled={busy} onClick={() => setConfirm(null)}>{t('Cancel')}</button>
                    </>}
                  >
                    <p>{t('They are not suggested again. You can still write any of them as a rule yourself.')}</p>
                  </ConfirmBox>
                ) : (
                  <>
                    <span className="bulk-count" aria-live="polite">{t('{n} selected', { n: selected.length })}</span>
                    <button className="sm" disabled={busy} onClick={() => void decide(selected, 'accept')}>{t('Accept {n}', { n: selected.length })}</button>
                    <button className="ghost sm" disabled={busy} onClick={() => void decide(selected, 'dismiss')} title={t('Hide them; they come back if you keep saying them')}>{t('Not now {n}', { n: selected.length })}</button>
                    <button className="danger sm" disabled={busy} onClick={() => setConfirm('reject')}>{t('Reject…')}</button>
                    {/* An icon, so the four buttons stay on one line in the list's width. */}
                    <button className="quiet sm bulk-clear" disabled={busy} onClick={() => setPicked(new Set())} aria-label={t('Clear')} title={t('Clear')}><Icon name="close" size={14} /></button>
                    {error ? <span className="error" role="status">{error}</span> : null}
                  </>
                )}
              </div>
            ) : null}
            {/* What the coloured edges mean; below the list, as it is looked up rather than read each time. */}
            {batchDone ? null : (
              <p className="inbox-hints inbox-legend" aria-hidden="true">
                <span className="p-red">{t('Red line')}</span>
                <span className="p-amber">{t('Contradiction')}</span>
                <span className="p-blue">{t('Suggested playbook')}</span>
              </p>
            )}
          </div>
          <aside className="inbox-detail" aria-label={t('Selected item')}>
            <div className="inbox-detail-head">
              <button className="ghost sm inbox-back" onClick={() => showPane(false)}>{t('Back to the list')}</button>
              <span className="muted">{where(current)}</span>
              {at >= 0 ? <span className="faint inbox-at">{t('{n} of {total}', { n: at + 1, total: order.length })}</span> : null}
              <button className="quiet sm inbox-close" onClick={() => showPane(false)} aria-label={t('Close the panel')} title={t('Close the panel (Esc)')}><Icon name="close" size={14} /></button>
            </div>
            <Drafts.Provider value={countDrafts}>{detail(current)}</Drafts.Provider>
            {current ? (
              <p className="inbox-hints muted">
                <span className="keys-hint" aria-hidden="true">
                  <kbd>J</kbd>/<kbd>K</kbd> {t('move')}
                  {current?.kind === 'playbook' ? <> · <kbd>A</kbd> {t('create')} · <kbd>R</kbd> {t('no thanks')}</>
                    : current?.kind === 'rule' && current.section === 'new' ? <> · <kbd>A</kbd> {t('accept')} · <kbd>S</kbd> {t('not now')} · <kbd>R</kbd> {t('reject')} · <kbd>X</kbd> {t('select')}</>
                    : current?.kind === 'rule' && current.section === 'waiting' ? <> · <kbd>A</kbd> {t('accept')} · <kbd>S</kbd> {t('not now')} · <kbd>R</kbd> {t('reject')}</>
                    : null}
                </span>
              </p>
            ) : null}
          </aside>
        </div>
      ) : null}
    </main>
  );
}
