import { t } from '../i18n';
import { AgentsSettings } from '../components/AgentsSettings';
import { Notice } from '../components/Notice';
import { LoadError, PageHead } from '../components/ui';
import { useConfig } from '../hooks/useConfig';

/** Your agents: what JustLikeMe reads from each, what each gets, what is waiting to reach it, and its two switches. */
export function Agents({ onOpenApply }: { onOpenApply?: () => void } = {}) {
  const { cfg, error, clearError, load, put } = useConfig();
  return (
    <main className="page wide">
      <PageHead title={t('Agents')} sub={t('What JustLikeMe reads from and writes for each of your agents.')} />
      {!error ? null : !cfg ? <LoadError onRetry={load}>{error}</LoadError> : <Notice red onClose={clearError}>{t('Not saved: {error}', { error })}</Notice>}
      {/* Mounted at once, so the agents are asked while the settings load. */}
      {cfg || !error ? <AgentsSettings cfg={cfg} put={put} onOpenApply={onOpenApply} /> : null}
    </main>
  );
}
