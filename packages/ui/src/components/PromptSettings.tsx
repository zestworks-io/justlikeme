import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { plural } from '../format';
import { useAction } from '../hooks/useAction';
import { t } from '../i18n';
import { playbookTitle, scopeLabel, TYPE_LABEL, type PromptId, type PromptView, type TryResult } from '../types';
import { DiffView } from './DiffView';
import { Rebuild } from './LearningExtras';
import { GrowingText, Icon, InlineError, LoadError, ProblemText, Skeleton } from './ui';
import { UsageSummary } from './Usage';

type Section = PromptView['sections'][number];

const promptText = (id: PromptId): { title: string; sub: string } => ({
  reading: { title: t('Reading history'), sub: t('What to learn from your messages, and how each rule is worded.') },
  combining: { title: t('Combining rules'), sub: t('Which suggestions repeat each other, belong together or contradict.') },
  comparing: { title: t('Comparing your rules'), sub: t('Which accepted rules repeat or contradict each other.') },
  playbooks: { title: t('Suggesting playbooks'), sub: t('When a group of rules deserves a playbook of its own.') },
  wording: { title: t('Firmer wording'), sub: t("How to reword a rule your agents don't follow.") },
})[id];

const extra = () => ({ label: t('Anything else'), hint: t('Optional. Added to the prompt, and followed where it differs from the parts above. The fixed parts stay as they are.') });

/** A section's name, the fixed words its text continues from (when it starts mid-line), and what is worth knowing first. */
function sectionText(id: string): { label: string; lead?: string; hint?: string; example?: string } {
  switch (id) {
    case 'reading.learn': return { label: t('What to learn') };
    case 'reading.skip': return { label: t('What to skip'), hint: t('Combining rules drops product decisions too: to keep them, edit both.') };
    case 'reading.wording': return { label: t('How to word a rule'), hint: t('Rules over 300 characters or 6 lines are never kept.') };
    case 'combining.same': return { label: t('What counts as the same rule') };
    case 'combining.related': return { label: t('Related rules'), lead: '"related":', hint: t('They are offered to you as one combined rule.') };
    case 'combining.conflicts': return { label: t('Contradictions'), lead: '"conflicts": exactly two items' };
    case 'combining.product': return { label: t('Product decisions to drop'), lead: '"product": ids of "candidate" items that are', hint: t('Suggestions that match are deleted.') };
    case 'comparing.merge': return { label: t('Rules to merge'), lead: '"merge":', hint: t('You approve each merge on the Apply page.') };
    case 'comparing.conflicts': return { label: t('Contradictions'), lead: '"conflicts": exactly two rules' };
    case 'comparing.extra': return { ...extra(), example: t('For example: keep testing rules for phones and web apart.') };
    case 'playbooks.worth': return { label: t('When a playbook is worth it') };
    case 'wording.how': return { label: t('How to reword') };
    case 'reading.extra': return { ...extra(), example: t('For example: I mostly build games, so pay attention to performance habits.') };
    case 'combining.extra': return { ...extra(), example: t('For example: keep rules about different programming languages apart.') };
    case 'playbooks.extra': return { ...extra(), example: t('For example: prefer a few broad playbooks over many small ones.') };
    case 'wording.extra': return { ...extra(), example: t('For example: start with what to do, then give the reason in a few words.') };
    default: return { label: id };
  }
}

/** Unsaved text by section. Kept while the window is open, so leaving the page loses nothing. */
const drafts = new Map<string, string>();
/** Forgets unsaved text (tests). */
export const clearDrafts = () => drafts.clear();

const unsaved = (s: Section) => drafts.has(s.id) && drafts.get(s.id)!.trim() !== s.text;

/** Settings → Prompts: the instructions each kind of model call is given. One prompt is open at a time. */
export function PromptSettings({ onDone }: { onDone: () => void }) {
  const [prompts, setPrompts] = useState<PromptView[] | null>(null);
  const [open, setOpen] = useState<PromptId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => setPrompts(await api.get<PromptView[]>('/api/prompts'));
  const first = () => load().catch((e) => setError((e as Error).message));
  useEffect(() => void first(), []);

  if (!prompts) return error ? <LoadError onRetry={first}>{error}</LoadError> : <Skeleton rows={4} />;
  const current = prompts.find((p) => p.id === open);
  if (current) return <PromptEditor key={current.id} p={current} reload={load} onBack={() => setOpen(null)} onDone={onDone} />;
  return (
    <>
      <div className="set-head">
        <h2>{t('Prompts')}</h2>
        <p className="help">{t('What JustLikeMe tells the model when it analyses your history. Change what it looks for.')}</p>
      </div>
      <div className="set-card">
        {prompts.map((p) => {
          const { title, sub } = promptText(p.id);
          return (
            <button key={p.id} type="button" className="set-row prompt-row" onClick={() => setOpen(p.id)}>
              <span className="set-text">
                <span className="set-label">{title}</span>
                <span className="help">{sub}</span>
              </span>
              <span className="set-control">
                {p.sections.some(unsaved) ? <span className="pill amber">{t('Not saved')}</span> : null}
                {p.sections.some((s) => s.changedFrom !== undefined) ? <span className="pill amber">{t('Default changed')}</span> : null}
                <span className="faint">{p.sections.some((s) => s.edited) ? t('Edited') : t('Default')}</span>
                <Icon name="chevron" size={14} />
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

/** The prompt as it is sent with the text on screen: a section left empty takes the line it is in with it (core `line`). */
function wholePrompt(p: PromptView, text: (s: Section) => string): ({ text: string } | { mine: string })[] {
  const out: ({ text: string } | { mine: string })[] = [];
  let cut = false;
  for (const x of p.parts) {
    if ('text' in x) {
      out.push({ text: cut ? x.text.slice(x.text.indexOf('\n') + 1) : x.text });
      cut = false;
      continue;
    }
    const mine = text(p.sections.find((s) => s.id === x.section)!).trim();
    if (mine) out.push({ mine });
    else {
      const before = out.at(-1);
      if (before && 'text' in before) before.text = before.text.slice(0, before.text.lastIndexOf('\n') + 1);
      cut = true;
    }
  }
  return out;
}

function PromptEditor({ p, reload, onBack, onDone }: { p: PromptView; reload: () => Promise<unknown>; onBack: () => void; onDone: () => void }) {
  const { title, sub } = promptText(p.id);
  const [, draw] = useState(0);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const text = (s: Section) => drafts.get(s.id) ?? s.text;
  const type = (s: Section, v: string) => (v === s.text ? drafts.delete(s.id) : drafts.set(s.id, v), setSaved(false), draw((n) => n + 1));
  const changed = p.sections.filter(unsaved);
  const missing = p.sections.filter((s) => !s.empty && !text(s).trim());
  const put = (prompts: Record<string, unknown>) =>
    run(async () => {
      await api.put('/api/config', { prompts });
      await reload();
      // Only now: until the saved text is here, the draft is what the page shows. Keep mine is about the saved text.
      for (const [id, v] of Object.entries(prompts)) if (v === null || typeof v === 'string') drafts.delete(id);
      setSaved(true);
    });

  return (
    <>
      <div className="set-head prompt-head">
        <button type="button" className="quiet sm" onClick={onBack}><Icon name="chevron" size={14} /> {t('All prompts')}</button>
        <h2>{title}</h2>
        <p className="help">{sub}</p>
      </div>
      <div className="set-card set-pad">
        {p.sections.map((s) => {
          const { label, lead, hint, example } = sectionText(s.id);
          const id = `prompt-${s.id}`;
          const empty = !text(s).trim();
          return (
            <div key={s.id} className="prompt-section">
              <div className="prompt-label">
                <label htmlFor={id} className="set-label">{label}</label>
                {text(s) !== s.default && s.empty !== 'extra' ? <button type="button" className="link quiet-link" disabled={busy} onClick={() => type(s, s.default)}>{t('Reset to default')}</button> : null}
              </div>
              {lead ? <code className="prompt-lead">{lead}</code> : null}
              <GrowingText id={id} maxLength={4000} spellCheck={false} placeholder={example} disabled={busy} value={text(s)} aria-describedby={`${id}-help`} onChange={(e) => type(s, e.target.value)} />
              <span id={`${id}-help`} className={empty && !s.empty ? 'error' : 'help'}>
                {empty && !s.empty ? t('This part needs text.')
                  : empty && s.empty === 'off' ? t('Off: JustLikeMe no longer checks for this.')
                  : empty && s.empty === 'nothing' ? t('Nothing is skipped.')
                  : [hint, s.empty === 'off' ? t('Leave empty to turn this check off.') : s.empty === 'nothing' ? t('Leave empty to skip nothing.') : null].filter(Boolean).join(' ')}
              </span>
              {s.changedFrom !== undefined ? (
                <div className="callout plain prompt-changed">
                  <p>{t('Our default has changed since you edited this. Yours is still used.')}</p>
                  <DiffView before={s.changedFrom} after={s.default} />
                  {/* The new default replaces this part, and an edit not saved yet with it: saved or discarded first. Keep mine
                      only marks the saved text as kept, so typing goes on. */}
                  <div className="actions">
                    <button type="button" className="sm" disabled={busy || unsaved(s)} onClick={() => void put({ [s.id]: null })}>{t('Use the new default')}</button>
                    <button type="button" className="ghost sm" disabled={busy} onClick={() => void put({ [s.id]: { keep: true } })}>{t('Keep mine')}</button>
                  </div>
                  {unsaved(s) ? <p className="help">{t('Save or discard your changes first.')}</p> : null}
                </div>
              ) : null}
            </div>
          );
        })}
        <div className="actions prompt-actions">
          <button type="button" disabled={busy || !changed.length || !!missing.length} onClick={() => void put(Object.fromEntries(changed.map((s) => [s.id, text(s)])))}>{busy ? t('Saving…') : t('Save')}</button>
          <button type="button" className="ghost" disabled={busy || !changed.length} onClick={() => (p.sections.forEach((s) => drafts.delete(s.id)), draw((n) => n + 1))}>{t('Discard changes')}</button>
          {saved && !changed.length ? <span className="muted" role="status">{t('Saved.')}</span> : null}
        </div>
        {error ? <InlineError>{error}</InlineError> : null}
      </div>
      {p.id === 'reading' ? <Try sections={Object.fromEntries(p.sections.map((s) => [s.id, text(s)]))} blocked={!!missing.length} /> : null}
      <div className="set-card set-pad prompt-again">
        {/* Rebuilding and looking again use the saved prompt: with edits not saved, they would not use what is shown. */}
        <fieldset disabled={!!changed.length}>
          {p.id === 'reading' ? (
            <>
              <p className="help">{t('Your changes are used for new messages. Ones already read are not read again, unless you rebuild.')}</p>
              <Rebuild onDone={onDone} />
            </>
          ) : <LookAgain id={p.id} />}
        </fieldset>
        {changed.length ? <p className="help">{t('Save or discard your changes first: this uses the saved prompt.')}</p> : null}
      </div>
      <details className="prompt-full">
        <summary>{t('The whole prompt')}</summary>
        <p className="help">{t('The rest is fixed, because JustLikeMe depends on it to read the answer. [Brackets] stand for your data.')}</p>
        <pre>{wholePrompt(p, text).map((x, i) => ('mine' in x ? <mark key={i}>{x.mine}</mark> : x.text))}</pre>
      </details>
    </>
  );
}

/** One model call that shows what the text on screen would find in the newest messages; nothing is saved. */
function Try({ sections, blocked }: { sections: Record<string, string>; blocked: boolean }) {
  const [result, setResult] = useState<TryResult | null>(null);
  const { busy, error, run } = useAction();
  const cancel = () => void api.post('/api/prompts/try/cancel').catch(() => {});
  // Leaving stops the call: its answer would have nowhere to show.
  const trying = useRef(false);
  trying.current = busy;
  useEffect(() => () => void (trying.current && cancel()), []);
  const refusal = (r: Extract<TryResult, { ok: false }>) =>
    r.reason === 'running' ? t('Learning is already running. Try again when it finishes.')
    : r.reason === 'budget' ? t("This month's learning budget is used up.")
    : r.reason === 'empty' ? t('There are no messages to read yet.')
    : r.reason === 'failed' ? <ProblemText {...r} /> : null;
  return (
    <div className="set-card set-pad prompt-try">
      <div className="prompt-try-head">
        <div className="set-text">
          <span className="set-label">{t('Try on recent messages')}</span>
          <span className="help">{t('Reads up to 40 of your newest messages with the text above, saved or not. One model call on your plan; nothing is added to your inbox.')}</span>
        </div>
        {busy
          ? <button type="button" className="ghost" onClick={cancel}>{t('Cancel')}</button>
          : <button type="button" className="ghost" disabled={blocked} onClick={() => (setResult(null), void run(async () => setResult(await api.post<TryResult>('/api/prompts/try', { sections }))))}>{t('Try it')}</button>}
      </div>
      {busy ? <p className="muted" role="status">{t('Reading… this can take a minute.')}</p> : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {result && !result.ok && refusal(result) ? <InlineError>{refusal(result)}</InlineError> : null}
      {result?.ok ? (
        <div role="status">
          <p className="prompt-found">
            {t('{rules} found in {messages}.', { rules: plural(result.rules.length, 'rule'), messages: plural(result.messages, 'message') })}{' '}
            <span className="muted">{t('Rules you already have can show up here too.')}</span>
          </p>
          {result.rules.length ? (
            <ul className="plain outgoing-list">
              {result.rules.map((r, i) => (
                <li key={i} className="outgoing">
                  <div className="outgoing-body">
                    <span className="outgoing-text">{r.text}</span>
                    <span className="faint outgoing-meta"><span className={`tag tag-${r.type}`}>{TYPE_LABEL[r.type]}</span> · {[playbookTitle(r.domain), scopeLabel(r.scope), plural(r.quoteCount, 'quote')].join(' · ')}</span>
                    {r.quotes.map((q, k) => <q key={k} className="muted prompt-quote">{q}</q>)}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          <UsageSummary usage={result.usage} />
        </div>
      ) : null}
    </div>
  );
}

/** When an edit to a prompt is used, and what looking again covers (core lookAgain). */
const againText = (id: PromptId) =>
  id === 'combining' ? t('Your changes are used for new suggestions. To use them on everything waiting in your inbox, look again: the next learning run then makes more model calls than usual.')
  : id === 'comparing' ? t('Your changes are used the next time a rule is new or changed. To use them on every rule, look again: the next learning run then makes one more model call.')
  : id === 'playbooks' ? t('Your changes are used once enough new rules come in. To use them sooner, look again: the next learning run then makes one more model call.')
  : t("Your changes are used the next time a rule isn't followed. To use them on every rule your agents don't follow now, look again: the next learning run then makes one more model call.");

/** For the prompts that only look at what is new: have the next learning run look again at what is there. */
function LookAgain({ id }: { id: PromptId }) {
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  return (
    <>
      <p className="help">{againText(id)}</p>
      <p className="rebuild-row">
        <button type="button" className="ghost sm" disabled={busy} onClick={() => void run(async () => {
          const r = await api.post<{ ok: boolean }>(`/api/prompts/${id}/again`);
          setNote(r.ok ? t('The next learning run looks again with this prompt.') : t('Learning is already running. Try again when it finishes.'));
        })}>{t('Look again on the next run')}</button>
      </p>
      {note ? <p className="muted" role="status">{note}</p> : null}
      {error ? <InlineError>{error}</InlineError> : null}
    </>
  );
}
