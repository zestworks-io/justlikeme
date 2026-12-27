import { t } from '../i18n';
import { AgentsSettings } from '../components/AgentsSettings';
import { PageHead } from '../components/ui';
import { useConfig } from '../hooks/useConfig';

/** Your agents: what JustLikeMe reads from each, what each gets, what is waiting to reach it, and its two switches. */
export function Agents({ onOpenApply }: { onOpenApply?: () => void } = {}) {
  const { cfg, error, put } = useConfig();
  return (
    <main className="page wide">
      <PageHead title={t('Agents')} sub={t('What JustLikeMe reads from and writes for each of your agents.')} />
      {error ? <p className="callout red" role="alert"><span>{error}</span></p> : null}
      {/* Mounted at once, so the agents are asked while the settings load. */}
      {cfg || !error ? <AgentsSettings cfg={cfg} put={put} onOpenApply={onOpenApply} /> : null}
    </main>
  );
}
