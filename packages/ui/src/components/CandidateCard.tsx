import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ApiError, api } from '../api';
import { plural } from '../format';
import { useAction } from '../hooks/useAction';
import { useDraft } from '../hooks/useDraft';
import { t } from '../i18n';
import { playbookTitle, quoteCount, TYPE_LABEL, type Candidate } from '../types';
import { QuoteList } from './EvidenceDrawer';
import { PlaybookPicker } from './PlaybookPicker';
import { ScopePicker } from './ScopePicker';
import { editKeys, GrowingText, Icon, Skeleton } from './ui';

/** The review rows that take keyboard focus, in page order. */
const rows = () => [...document.querySelectorAll<HTMLElement>('.entry[data-review]')];

/** Whether quotes start open: yes, unless they were last closed, so they stay as they were while moving through the Inbox with J / K. */
let quotesOpen = (() => {
  try {
    return localStorage.getItem('jlm-quotes-open') !== '0';
  } catch {
    return true;
  }
})();
function rememberQuotes(open: boolean): boolean {
  quotesOpen = open;
  try {
    localStorage.setItem('jlm-quotes-open', open ? '1' : '0');
  } catch {
    // Storage blocked: it is only remembered for this window.
  }
  return open;
}

/**
 * The quotes behind a suggestion: the Inbox list sends only how many (evidenceCount), so a card asks for the ids
 * once it is shown. A suggestion that already carries them uses those.
 */
function useEvidenceIds(c: Candidate): string[] | undefined {
  const [fetched, setFetched] = useState<{ id: string; ids: string[] } | null>(null);
  const has = !!c.evidenceIds;
  const n = quoteCount(c);
  useEffect(() => {
    if (has || !n) return;
    let live = true;
    api.get<{ ids?: unknown }>(`/api/candidates/${encodeURIComponent(c.id)}/evidence-ids`).then(
      (r) => live && setFetched({ id: c.id, ids: Array.isArray(r?.ids) ? (r.ids as string[]) : [] }),
      () => live && setFetched({ id: c.id, ids: [] }),
    );
    return () => {
      live = false;
    };
  }, [c.id, has, n]);
  if (c.evidenceIds) return c.evidenceIds;
  if (!n) return [];
  return fetched?.id === c.id ? fetched.ids : undefined;
}

/** Decides a suggestion; one decided elsewhere meanwhile says so, and what was typed stays to be copied. */
async function decide(id: string, body: unknown): Promise<void> {
  try {
    await api.post(`/api/candidates/${id}`, body);
  } catch (e) {
    throw isDecided(e) ? new Error(alreadyDecided()) : e;
  }
}
/** The decision that files a suggestion's quotes under the rule it restates, with that rule's new wording if it was edited. */
const mergeInto = (rule: { id: string; text: string }, wording: string) => ({ kind: 'attach', ruleId: rule.id, ...(wording.trim() !== rule.text ? { text: wording.trim() } : {}) });

/** The service's refusal for it; its other 409s (the suggestion contradicts a rule) say themselves what is wrong. */
export const isDecided = (e: unknown): boolean => e instanceof ApiError && e.status === 409 && e.message === 'already decided';
export const alreadyDecided = () => t('Already decided somewhere else, so nothing changed here.');

/**
 * `inArea`: shown under its playbook's heading, so the card doesn't name the playbook again.
 * `alsoReject`: for a combined rule (the model's one wording of several suggestions of the same habit, shown as just a
 * rule), the suggestions it was written from, rejected with it as the Inbox list's reject does, so none come back.
 * Accepting it settles them on the service side.
 */
export function CandidateCard({ c, onChanged, keepOnly, inArea, alsoReject = [] }: { c: Candidate; onChanged: () => unknown; keepOnly?: () => Promise<unknown>; inArea?: boolean; alsoReject?: string[] }) {
  const self = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.text);
  const { busy, error, run } = useAction();
  const [showWhy, setShowWhy] = useState(quotesOpen);
  /** The merged wording being edited, when merging this suggestion into the accepted rule it restates. */
  const [merged, setMerged] = useState<string | null>(null);
  /** Decided here: it goes on the next load, with nothing left to keep. */
  const [settled, setSettled] = useState(false);
  useDraft(!settled && (editing || merged !== null));
  const evidenceIds = useEvidenceIds(c);

  const act = (body: unknown) => {
    // Where this row sits, so focus can land on the row that takes its place once the list reloads.
    const at = self.current ? rows().indexOf(self.current) : -1;
    const hadFocus = !!self.current?.contains(document.activeElement);
    return run(async () => {
      const { kind } = body as { kind?: string };
      await decide(c.id, body);
      if (kind !== 'scope' && kind !== 'domain') setSettled(true);
      if (kind === 'reject') for (const id of alsoReject) await api.post(`/api/candidates/${id}`, { kind: 'reject' });
      await onChanged();
      if (hadFocus && at >= 0) {
        const next = rows();
        next[Math.min(at, next.length - 1)]?.focus();
      }
    });
  };

  /** Saving an edit of a contradicting suggestion keeps the accepted rule too: the warning stays in view above. */
  const saveEdit = () => act({ kind: 'edit', text, ...(c.conflictsRule ? { resolve: 'keep-both' } : {}) });
  /** Back on the row, so its keys work again. */
  const cancelEdit = () => (setEditing(false), setText(c.text), self.current?.focus());

  /** A accept, E edit, S not now, R reject, J/K or the arrow keys move between rows; only when the row itself has focus. */
  function onKey(e: KeyboardEvent<HTMLElement>) {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey || busy || editing || merged !== null) return;
    const k = e.key.toLowerCase();
    // A key held down moves on, but decides only once.
    if (e.repeat && !/^([jk]|arrow(up|down))$/.test(k)) return;
    const move = (d: number) => {
      const all = rows();
      all[all.indexOf(e.currentTarget) + d]?.focus();
    };
    // A suggestion that contradicts an accepted rule is accepted only through its warning (replace or keep both).
    if (k === 'a' && !c.conflictsRule) void act({ kind: 'accept' });
    else if (k === 'e') setEditing(true);
    else if (k === 's') void act({ kind: 'dismiss' });
    else if (k === 'r') void act({ kind: 'reject' });
    else if (k === 'j' || k === 'arrowdown') move(1);
    else if (k === 'k' || k === 'arrowup') move(-1);
    else return;
    e.preventDefault();
  }

  return (
    <article
      ref={self}
      className={`entry review-row ${c.type === 'redline' ? 'is-redline' : ''} ${editing ? 'is-editing' : ''}`}
      tabIndex={0}
      data-review=""
      aria-label={`${TYPE_LABEL[c.type]}: ${c.text}`}
      aria-keyshortcuts="A E S R J K"
      onKeyDown={onKey}
    >
      <div className="review-main">
        <div className="entry-meta">
          <span className={`tag tag-${c.type}`}>{TYPE_LABEL[c.type]}</span>
          {inArea ? null : <span>{playbookTitle(c.domain)}</span>}
        </div>
        {editing ? (
          <div className="edit" onKeyDown={editKeys({ busy, ready: !!text.trim(), save: saveEdit, cancel: cancelEdit })}>
            <label htmlFor={`t-${c.id}`} className="sr-only">{t('Rule text')}</label>
            <GrowingText id={`t-${c.id}`} aria-label={t('Rule text')} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
            <div className="actions">
              <button className="sm" disabled={busy || !text.trim()} onClick={saveEdit}>{t('Save and accept')}</button>
              <button className="ghost sm" onClick={cancelEdit}>{t('Cancel')}</button>
            </div>
          </div>
        ) : (
          <p className="rule-text" data-testid="rule-text">{c.text}</p>
        )}
        {/* Why, at a glance: the most pointed thing you said. Every quote opens from the quotes button below. */}
        {!editing && !showWhy && c.quote ? <p className="rule-quote"><span className="sr-only">{t('You said')}: </span>“{c.quote}”</p> : null}
        {c.conflictsRule ? (
          <div className="similar-rule conflict-rule" role="group" aria-label={t('Contradicts a rule you accepted')}>
            <p className="similar-head">{t('Contradicts a rule you accepted')} <span className="muted">· {playbookTitle(c.conflictsRule.domain)}</span></p>
            <blockquote>{c.conflictsRule.text}</blockquote>
            {!editing ? (
              <div className="similar-actions">
                <button className="sm" disabled={busy} onClick={() => act({ kind: 'accept', resolve: 'replace' })} title={t('Accept this and delete the old rule')}>{t('Replace that rule')}</button>
                <button className="ghost sm" disabled={busy} onClick={() => act({ kind: 'accept', resolve: 'keep-both' })} title={t('They apply in different situations')}>{t('Keep both')}</button>
              </div>
            ) : null}
          </div>
        ) : null}
        {!editing && c.similar ? (
          <div className="similar-rule" role="group" aria-label={t('Looks like a rule you already accepted')}>
            <p className="similar-head">{t('Looks like a rule you already accepted')} <span className="muted">· {playbookTitle(c.similar.domain)}</span></p>
            {merged === null ? (
              <>
                <blockquote>{c.similar.text}</blockquote>
                <div className="similar-actions">
                  <button className="sm" disabled={busy} onClick={() => setMerged(c.similar!.text)} title={t('Combine the two into the accepted rule; this suggestion goes away')}>
                    {t('Merge into this rule')}
                  </button>
                  <button className="ghost sm" disabled={busy} onClick={() => act({ kind: 'not-similar', ruleId: c.similar!.id })}>{t('Not the same')}</button>
                </div>
              </>
            ) : (
              <div className="edit" onKeyDown={editKeys({ busy, ready: !!merged.trim(), save: () => act(mergeInto(c.similar!, merged)), cancel: () => setMerged(null) })}>
                <label htmlFor={`m-${c.id}`} className="muted">{t('Merged rule: add what the suggestion says that the rule does not. The quotes from both are kept.')}</label>
                <GrowingText id={`m-${c.id}`} autoFocus value={merged} onChange={(e) => setMerged(e.target.value)} />
                <div className="actions">
                  <button className="sm" disabled={busy || !merged.trim()} onClick={() => act(mergeInto(c.similar!, merged))}>
                    {t('Merge')}
                  </button>
                  <button className="ghost sm" disabled={busy} onClick={() => setMerged(null)}>{t('Cancel')}</button>
                </div>
              </div>
            )}
          </div>
        ) : null}
        {/* The things on a rule you can change or open, as buttons; the line above is information only. */}
        {!editing ? (
          <div className="rule-controls">
            <ScopePicker scope={c.scope} paths={c.paths} evidenceIds={evidenceIds} domain={c.domain} disabled={busy} onChange={(scope, paths) => void act({ kind: 'scope', scope, ...(paths !== undefined ? { paths } : {}) })} />
            <PlaybookPicker value={c.domain} disabled={busy} onChange={(domain) => void act({ kind: 'domain', domain })} />
            {c.imported ? <span className="faint">{t('Imported from {file}', { file: c.imported })}</span> : (
              <button
                type="button"
                className="chip"
                aria-expanded={showWhy}
                aria-controls={`q-${c.id}`}
                onClick={() => setShowWhy(rememberQuotes(!showWhy))}
                title={t('See what you said that this rule comes from')}
              >
                <Icon name="quote" size={13} />
                {plural(quoteCount(c), 'quote')}
              </button>
            )}
            {c.promotionOf ? <span className="tag tag-promo">{t('Seen in 3+ projects. Use everywhere?')}</span> : null}
          </div>
        ) : null}
        {error ? <p className="error" role="status">{error}</p> : null}
      </div>
      {!editing ? (
        <div className="review-actions">
          {keepOnly ? (
            <button className="ghost sm review-accept" disabled={busy} onClick={() => run(keepOnly)}>{t('Keep only this')}</button>
          ) : null}
          {c.conflictsRule ? null : <button className={`ghost sm ${keepOnly ? '' : 'review-accept'}`} disabled={busy} onClick={() => act({ kind: 'accept' })}>{t('Accept')}</button>}
          <button className="ghost sm" disabled={busy} onClick={() => setEditing(true)}>{t('Edit')}</button>
          <button className="quiet sm review-skip" disabled={busy} onClick={() => act({ kind: 'dismiss' })} title={t('Not now (S): hide it; it comes back if you keep saying it')}>{t('Not now')}</button>
          <button className="ghost sm review-reject" disabled={busy} onClick={() => act({ kind: 'reject' })} title={t("Reject (R): it's wrong; never suggested again")}>{t('Reject')}</button>
        </div>
      ) : null}
      {/* Inline, under the decision buttons: read why while the rule and Accept stay in view. */}
      {showWhy && !c.imported ? (
        <section id={`q-${c.id}`} className="inline-quotes" aria-label={t('Where this came from')}>
          <p className="inline-quotes-head">{t('Your own words. Only these are used as evidence.')}</p>
          {evidenceIds ? <QuoteList ids={evidenceIds} /> : <Skeleton rows={2} label={t('Loading quotes…')} />}
        </section>
      ) : null}
    </article>
  );
}

/**
 * Suggestions that look like the same habit (maybe a procedure and a rule): shown together so one can be kept.
 * "Keep only this" accepts that one and rejects the others; each can still be accepted, edited or rejected alone.
 */
export function RelatedGroup({ items, onChanged }: { items: Candidate[]; onChanged: () => unknown }) {
  const keepOnly = (keep: Candidate) => async () => {
    await decide(keep.id, { kind: 'accept' });
    for (const o of items) if (o.id !== keep.id) await api.post(`/api/candidates/${o.id}`, { kind: 'reject' });
    await onChanged();
  };
  return (
    <section className="related-group" aria-label={t('These look like the same habit')}>
      <h3>{t('These look like the same habit. Keep the clearest one, or accept them all.')}</h3>
      <div className="list">
        {items.map((c) => <CandidateCard key={c.id} c={c} onChanged={onChanged} keepOnly={keepOnly(c)} />)}
      </div>
    </section>
  );
}

export function ConflictPair({ newer, older, onChanged }: { newer: Candidate; older: Candidate; onChanged: () => unknown }) {
  return (
    <section className="conflict" aria-label={t('These two disagree')}>
      <h3>{t("These two disagree. Keep the one that's true now.")}</h3>
      <div className="conflict-grid">
        <div>
          <p className="muted label">{t('Newer')}</p>
          <CandidateCard c={newer} onChanged={onChanged} />
        </div>
        <div>
          <p className="muted label">{t('Older')}</p>
          <CandidateCard c={older} onChanged={onChanged} />
        </div>
      </div>
    </section>
  );
}

/**
 * A suggestion an accepted rule already covers, as one compact row: what it says, the rule it falls under, and the
 * three ways to settle it. Merging moves its quotes to the rule (rewording the rule first, if you edit it); "Not the
 * same" sends it to the new rules, to review in full.
 */
export function CoveredRow({ c, onChanged }: { c: Candidate; onChanged: () => unknown }) {
  const { busy, error, run } = useAction();
  const [merged, setMerged] = useState<string | null>(null);
  const rule = c.similar!;
  useDraft(merged !== null);
  const act = (body: unknown) => run(async () => {
    await decide(c.id, body);
    setMerged(null);
    await onChanged();
  });
  const merge = () => act(mergeInto(rule, merged!));
  return (
    <li className="covered-row" aria-label={c.text}>
      <div className="covered-text">
        <p className="covered-suggestion">
          {c.text}
        </p>
        <p className="covered-rule">
          <span aria-hidden="true">→ </span>
          <span className="sr-only">{t('Covered by')}: </span>
          {rule.text} <span className="faint">· {playbookTitle(rule.domain)}</span>
        </p>
        {merged !== null ? (
          <div className="edit" onKeyDown={editKeys({ busy, ready: !!merged.trim(), save: merge, cancel: () => setMerged(null) })}>
            <label htmlFor={`cm-${c.id}`} className="muted">{t('Merged rule: add what the suggestion says that the rule does not. The quotes from both are kept.')}</label>
            <GrowingText id={`cm-${c.id}`} autoFocus value={merged} onChange={(e) => setMerged(e.target.value)} />
            <div className="actions">
              <button className="sm" disabled={busy || !merged.trim()} onClick={merge}>{t('Merge')}</button>
              <button className="ghost sm" disabled={busy} onClick={() => setMerged(null)}>{t('Cancel')}</button>
            </div>
          </div>
        ) : null}
        {error ? <p className="error" role="status">{error}</p> : null}
      </div>
      {merged === null ? (
        <div className="covered-actions">
          <button className="ghost sm" disabled={busy} onClick={() => act({ kind: 'attach', ruleId: rule.id })} title={t('Its quotes go to the rule; the rule keeps its wording')}>{t('Merge')}</button>
          <button className="quiet sm" disabled={busy} onClick={() => setMerged(rule.text)}>{t('Edit and merge')}</button>
          <button className="quiet sm" disabled={busy} onClick={() => act({ kind: 'not-similar', ruleId: rule.id })}>{t('Not the same')}</button>
        </div>
      ) : null}
    </li>
  );
}
