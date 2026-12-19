import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { plural } from '../format';
import { t } from '../i18n';
import { playbookTitle, type DomainId } from '../types';
import type { PlaybookSuggestionData } from './PlaybookSuggestion';
import { Skeleton } from './ui';

/** Mirrors core startingPlaybooks(). `projects` is null when no project trait points to the playbook. */
export interface StartingData {
  /** Saved once already (onboarding resumed): every playbook still here was kept. */
  chosen?: boolean;
  suggestions: PlaybookSuggestionData[];
  playbooks: { id: DomainId; title: string; core: boolean; builtin: boolean; count: number; projects: number | null }[];
}

/** A built-in playbook starts ticked when something was filed in it or the user's projects point to it. */
const startsTicked = (p: StartingData['playbooks'][number]) => p.count > 0 || (p.projects ?? 0) > 0;

function reason(p: StartingData['playbooks'][number]): string {
  if (p.count) return plural(p.count, '{n} rule or suggestion found', '{n} rules and suggestions found');
  if (p.projects) return p.id === 'ai' ? plural(p.projects, '{n} of your projects calls AI models', '{n} of your projects call AI models') : t('Fits {n} of your projects', { n: p.projects });
  return t('Nothing found for it yet');
}

/**
 * Onboarding's last step, "Your playbooks". Playbooks come from what the user said (learning's first look suggests them)
 * and from what their projects are; they keep the ones that fit. Work style is always kept.
 * `onDone` runs after the choices are saved; if it fails, its error shows here and Finish works again.
 */
export function StartingPlaybooks({ onDone }: { onDone: () => Promise<unknown> | void }) {
  const [data, setData] = useState<StartingData | null>(null);
  const [keep, setKeep] = useState<Record<string, boolean>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Choices already saved: after a failure part-way, Finish again must not resend them (they would 404). */
  const saved = useRef(new Set<string>());

  useEffect(() => {
    api.get<StartingData>('/api/playbooks/starting').then(
      (d) => {
        setData(d);
        setKeep(Object.fromEntries([...d.suggestions.map((s) => [s.id, true]), ...d.playbooks.filter((p) => !p.core).map((p) => [p.id, d.chosen || startsTicked(p)])]));
        setNames(Object.fromEntries(d.suggestions.map((s) => [s.id, s.title])));
      },
      (e) => setError((e as Error).message),
    );
  }, []);

  if (!data) return error ? <p className="error" role="status">{error}</p> : <Skeleton rows={3} />;
  const optional = data.playbooks.filter((p) => !p.core && p.builtin);
  const tick = (id: string, on: boolean) => setKeep((k) => ({ ...k, [id]: on }));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      for (const s of data!.suggestions) {
        if (saved.current.has(s.id)) continue;
        await api.post(`/api/playbook-suggestions/${s.id}`, keep[s.id] ? { kind: 'accept', title: names[s.id].trim() } : { kind: 'reject' });
        saved.current.add(s.id);
      }
      // A starter playbook left out goes; anything filed in it moves to Work style.
      for (const p of optional) {
        if (keep[p.id] || saved.current.has(p.id)) continue;
        await api.post(`/api/playbooks/${p.id}/delete`, { moveTo: 'workstyle' });
        saved.current.add(p.id);
      }
      if (!saved.current.has('chosen')) {
        await api.post('/api/playbooks/starting');
        saved.current.add('chosen');
      }
      await onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="starting-playbooks">
      {data.suggestions.length ? (
        <fieldset className="field">
          <legend className="label">{t('From what you said')}</legend>
          {data.suggestions.map((s) => (
            <div key={s.id} className="start-pb">
              <input type="checkbox" checked={!!keep[s.id]} disabled={busy || saved.current.has(s.id)} onChange={(e) => tick(s.id, e.target.checked)} aria-label={t('Keep {name}', { name: names[s.id] })} />
              <div>
                <input className="start-pb-name" value={names[s.id]} maxLength={60} disabled={busy || !keep[s.id] || saved.current.has(s.id)} onChange={(e) => setNames((n) => ({ ...n, [s.id]: e.target.value }))} aria-label={t('Name')} />
                <p className="help">{t('{rules} · for {when}', { rules: plural(s.items.length, 'rule'), when: s.when || names[s.id].toLowerCase() })}</p>
                <p className="faint start-pb-sample">{s.items.slice(0, 2).map((i) => `“${i.text}”`).join('  ')}</p>
              </div>
            </div>
          ))}
        </fieldset>
      ) : null}
      {optional.length ? (
        <fieldset className="field">
          <legend className="label">{t('Built in')}</legend>
          {optional.map((p) => (
            <label key={p.id} className="start-pb">
              <input type="checkbox" checked={!!keep[p.id]} disabled={busy || saved.current.has(p.id)} onChange={(e) => tick(p.id, e.target.checked)} />
              <div>
                <span className="start-pb-title">{playbookTitle(p.id)}</span>
                <p className="help">{reason(p)}{!keep[p.id] && p.count ? ` · ${t('they move to Work style')}` : ''}</p>
              </div>
            </label>
          ))}
        </fieldset>
      ) : null}
      <p className="help">{t('You can add, rename or remove playbooks later on the Playbooks page, and learning suggests new ones as you work.')}</p>
      <div className="actions">
        <button disabled={busy || data.suggestions.some((s) => keep[s.id] && !names[s.id]?.trim())} onClick={() => void save()}>{busy ? t('Saving…') : t('Finish')}</button>
      </div>
      {error ? <p className="error" role="status">{error}</p> : null}
    </div>
  );
}
