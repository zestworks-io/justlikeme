import { useState } from 'react';
import { plural } from '../format';
import { locale, t } from '../i18n';
import type { ModelUsage, RunUsage } from '../types';

/** 182400 → "182k", 1250000 → "1.3M". */
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}
const all = (u: ModelUsage) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
const usd = (n: number) => `≈$${n.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 })}`;

/** "14 model calls · 182k tokens · 1.2M cached · ≈$0.41", and the same per model when opened; `cost={false}` leaves the price out. */
export function UsageSummary({ usage, open: startOpen = false, cost = true }: { usage: RunUsage; open?: boolean; cost?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const models = Object.entries(usage.byModel).sort((a, b) => all(b[1]) - all(a[1]));
  return (
    <div className="usage">
      <p className="usage-line">
        <span>{plural(usage.calls, 'model call')}</span>
        <span aria-hidden="true">·</span>
        <span>{t('{n} tokens', { n: tokens(usage.inputTokens + usage.outputTokens) })}</span>
        {usage.cacheReadTokens || usage.cacheWriteTokens ? (
          <>
            <span aria-hidden="true">·</span>
            <span title={t('Tokens read from / written to the prompt cache')}>{t('{n} cached', { n: tokens(usage.cacheReadTokens + usage.cacheWriteTokens) })}</span>
          </>
        ) : null}
        {cost && usage.costUsd !== undefined ? (
          <>
            <span aria-hidden="true">·</span>
            <span title={t('Estimated by your agent at API prices. On a Claude subscription it is not billed separately; it shows how much of your usage this took.')}>
              {usd(usage.costUsd)}
            </span>
          </>
        ) : null}
        {models.length ? (
          <button className="link quiet-link" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
            {open ? t('Hide models') : t('By model')}
          </button>
        ) : null}
      </p>
      {open ? (
        <table className="usage-table">
          <thead>
            <tr>
              <th scope="col">{t('Model')}</th>
              <th scope="col" className="num">{t('Calls')}</th>
              <th scope="col" className="num">{t('Input')}</th>
              <th scope="col" className="num">{t('Output')}</th>
              <th scope="col" className="num" title={t('Tokens read from / written to the prompt cache')}>{t('Cache')}</th>
              {cost ? <th scope="col" className="num">{t('Cost')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {models.map(([name, m]) => (
              <tr key={name}>
                <td className="mono">{name}</td>
                <td className="num">{m.calls}</td>
                <td className="num">{tokens(m.inputTokens)}</td>
                <td className="num">{tokens(m.outputTokens)}</td>
                <td className="num">{m.cacheReadTokens || m.cacheWriteTokens ? `${tokens(m.cacheReadTokens)} / ${tokens(m.cacheWriteTokens)}` : '—'}</td>
                {cost ? <td className="num">{m.costUsd !== undefined ? usd(m.costUsd) : '—'}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
