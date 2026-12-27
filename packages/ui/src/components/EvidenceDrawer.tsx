import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { plainLine, plural, splitPasted } from '../format';
import { t, locale } from '../i18n';
import type { Evidence } from '../types';
import { Drawer, InlineError, Skeleton } from './ui';

const LONG = 480;

function source(e: Evidence): string {
  if (e.kind === 'review-comment') return t('Your review comment in {project}', { project: e.project.replace(/^github:/, '') });
  if (e.kind === 'edit') return t('Your edit in JustLikeMe');
  const project = e.project.split(/[/\\]/).filter(Boolean).pop() ?? e.project;
  return t('You, in {project}', { project });
}

/** A block the user pasted: shown apart and collapsed, since it is not their own words. */
export function Pasted({ text }: { text: string }) {
  const lines = text.split('\n').length;
  return (
    <details className="pasted">
      <summary>{t('Pasted text, {n}', { n: plural(lines, 'line') })}</summary>
      <pre>{text}</pre>
    </details>
  );
}

function Quote({ e }: { e: Evidence }) {
  const { own: said, pasted } = splitPasted(e.text);
  // The highlighter would mark a blank line as a sliver.
  const own = said.replace(/\n\s*\n/g, '\n');
  const [all, setAll] = useState(own.length <= LONG);
  const context = plainLine(e.context ?? '');
  return (
    <figure className="quote">
      {context ? <p className="quote-context">{t('Replying to: {text}', { text: context.slice(0, 220) + (context.length > 220 ? '…' : '') })}</p> : null}
      {own ? (
        <blockquote>
          <mark>{all ? own : `${own.slice(0, LONG).trimEnd()}…`}</mark>
        </blockquote>
      ) : (
        <p className="quote-note">{t('You only pasted this; pasted text is not used as your words.')}</p>
      )}
      {own.length > LONG ? <button className="link more" onClick={() => setAll(!all)}>{all ? t('Show less') : t('Show all')}</button> : null}
      {pasted.map((p, i) => <Pasted key={i} text={p} />)}
      <figcaption>
        {t('{source}, {date}', { source: source(e), date: e.ts ? new Date(e.ts).toLocaleDateString(locale()) : t('date unknown') })}
        {e.kind === 'review-comment' ? (
          <>
            {t('. ')}
            <a href={e.ref} target="_blank" rel="noreferrer">{t('Open on GitHub')}</a>
          </>
        ) : null}
      </figcaption>
    </figure>
  );
}

/** The quotes a rule comes from, loaded by id: in the drawer, or inline under a rule in the Inbox. */
export function QuoteList({ ids }: { ids: string[] }) {
  const [items, setItems] = useState<Evidence[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null);
    setError(null);
    // A quote whose session was excluded since is gone (404) and left out; any other failure is shown as one.
    const one = (id: string) => api.get<Evidence>(`/api/evidence/${encodeURIComponent(id)}`).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    });
    Promise.all(ids.map(one))
      .then((r) => live && setItems(r.filter((x): x is Evidence => !!x)))
      .catch((e) => live && setError(String(e.message ?? e)));
    return () => {
      live = false;
    };
    // Keyed by the ids themselves: a new array with the same quotes (every render of the opener) asks nothing again.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(',')]);
  if (error) return <InlineError>{error}</InlineError>;
  if (!items) return <Skeleton rows={2} label={t('Loading quotes…')} />;
  if (!items.length) return <p className="muted">{t('No quotes left — the sessions may have been excluded.')}</p>;
  return <>{items.map((e) => <Quote key={e.id} e={e} />)}</>;
}

export function EvidenceDrawer({ ids, rule, onClose }: { ids: string[]; rule?: string; onClose: () => void }) {
  return (
    <Drawer label={t('Where this came from')} onClose={onClose} head={<><h2>{t('Where this came from')}</h2><p className="muted drawer-sub">{t('Your own words. Only these are used as evidence.')}</p></>}>
      {rule ? <p className="drawer-rule">{rule}</p> : null}
      <QuoteList ids={ids} />
    </Drawer>
  );
}
