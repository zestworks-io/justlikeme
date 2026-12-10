import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type UpdaterState } from '../api';
import { t } from '../i18n';
import { LicensesRow, REPO } from './Licenses';
import { Row } from './settings';

/** This build's version (vite.config.ts). */
export const VERSION = import.meta.env.JLM_VERSION;

/** a > b for versions like 1.2.3 and 1.2.3-beta.1 (a prerelease is older than its release). */
export function newer(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [main, pre] = v.split('-', 2);
    return { nums: main.split('.').map((n) => Number(n) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) > (y.nums[i] ?? 0);
  if (!x.pre !== !y.pre) return !x.pre;
  return !!x.pre && !!y.pre && x.pre.localeCompare(y.pre, 'en', { numeric: true }) > 0;
}

/** What About shows: the desktop updater's state, or what npm said (`available`: the browser, or a desktop build that cannot update itself). */
type Check = UpdaterState | { state: 'idle' } | { state: 'available'; version: string };

/**
 * The version, and whether it is the newest. The desktop app shows what its updater found (it checks at launch) and
 * installs from here; elsewhere Check for updates asks npm, only when clicked.
 */
function VersionRow() {
  const desk = window.__JLM__?.update;
  const [check, setCheck] = useState<Check>({ state: 'idle' });
  const live = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const poll = useCallback(() => {
    if (!desk) return;
    clearTimeout(timer.current);
    desk.status().then(
      (s) => {
        if (!live.current) return;
        setCheck(s);
        if (s.state === 'checking') timer.current = setTimeout(poll, 1000);
      },
      () => {},
    );
  }, [desk]);

  useEffect(() => {
    live.current = true;
    poll();
    return () => {
      live.current = false;
      clearTimeout(timer.current);
    };
  }, [poll]);

  const askNpm = () => {
    setCheck({ state: 'checking' });
    api.get<{ version: string }>('/api/latest-version').then(
      ({ version }) => live.current && setCheck(newer(version, VERSION) ? { state: 'available', version } : { state: 'up-to-date' }),
      (e: Error) => live.current && setCheck({ state: 'failed', error: e.message }),
    );
  };

  const checkNow = () => {
    if (desk && check.state !== 'unavailable') {
      setCheck({ state: 'checking' });
      desk.check().then(() => poll(), (e: unknown) => live.current && setCheck({ state: 'failed', error: String(e) }));
    } else askNpm();
  };

  const how = desk ? t('Download the new version from GitHub Releases.') : t('To update, run npm install -g justlikeme@latest.');
  const status =
    check.state === 'checking' ? t('Checking…')
    : check.state === 'up-to-date' ? t('You have the newest version.')
    : check.state === 'ready' ? t('Version {version} is downloaded and ready to install.', { version: check.version })
    : check.state === 'available' ? `${t('Version {version} is available.', { version: check.version })} ${how}`
    : check.state === 'failed' ? t("Couldn't check for updates: {error}", { error: check.error })
    : check.state === 'unavailable' ? t('Check for updates to see whether a newer version is out.')
    : desk ? t('New versions download by themselves; choose Update ready in the JustLikeMe menu to install one.')
    : t('To update, run npm install -g justlikeme@latest.');

  return (
    <Row label={t('Version')} help={<span role="status">{status}</span>}>
      <span className="mono" data-testid="app-version">{VERSION}</span>
      {check.state === 'ready' ? (
        <button type="button" onClick={() => void desk?.install()}>{t('Restart to install')}</button>
      ) : check.state === 'available' && desk ? (
        <a href={`${REPO}/releases/latest`} target="_blank" rel="noreferrer">{t('Download')}</a>
      ) : (
        <button type="button" className="ghost" onClick={checkNow} disabled={check.state === 'checking'}>{t('Check for updates')}</button>
      )}
      <a href={`${REPO}/releases`} target="_blank" rel="noreferrer">{t("What's new")}</a>
    </Row>
  );
}

/** Settings → About. */
export function About() {
  return (
    <div className="set-card">
      <VersionRow />
      <LicensesRow />
      <Row label={t('Source code')} help={t('JustLikeMe is open source.')}>
        <a href={REPO} target="_blank" rel="noreferrer">{t('Open on GitHub')}</a>
      </Row>
      <Row label={t('Report a problem')} help={t('Include the version and what jlm doctor prints.')}>
        <a href={`${REPO}/issues/new/choose`} target="_blank" rel="noreferrer">{t('Open an issue')}</a>
      </Row>
    </div>
  );
}
