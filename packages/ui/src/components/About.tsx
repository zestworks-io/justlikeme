import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type UpdaterState } from '../api';
import { t } from '../i18n';
import { LicensesRow, REPO } from './Licenses';
import type { Config } from '../types';
import { Row, Switch, type Put } from './settings';

/** This build's version (vite.config.ts). */
export const VERSION = import.meta.env.JLM_VERSION;

/** What About shows: the desktop updater's state, or what npm said (`available`: the browser, or a desktop build that cannot update itself). */
type Check = UpdaterState | { state: 'available'; version: string };

/**
 * The version, and whether it is the newest. The desktop app shows what its updater found (it checks at launch and once a day) and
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
    api.get<{ version: string; newer: boolean }>(`/api/latest-version?current=${encodeURIComponent(VERSION)}`).then(
      ({ version, newer }) => live.current && setCheck(newer ? { state: 'available', version } : { state: 'up-to-date' }),
      (e: Error) => live.current && setCheck({ state: 'failed', error: e.message }),
    );
  };

  const checkNow = () => {
    if (desk && check.state !== 'unavailable') {
      setCheck({ state: 'checking' });
      desk.check().then(() => poll(), (e: unknown) => live.current && setCheck({ state: 'failed', error: String(e) }));
    } else askNpm();
  };

  const how = desk ? t('Download the new version from GitHub Releases.') : t('To update, run jlm upgrade.');
  const status =
    check.state === 'checking' ? t('Checking…')
    : check.state === 'up-to-date' ? t('You have the newest version.')
    : check.state === 'ready' ? t('Version {version} is downloaded and ready to install.', { version: check.version })
    : check.state === 'available' ? `${t('Version {version} is available.', { version: check.version })} ${how}`
    : check.state === 'failed' ? t("Couldn't check for updates: {error}", { error: check.error })
    : desk ? t('Check for updates to see whether a newer version is out.')
    : t('To update, run jlm upgrade.');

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
export function About({ cfg, put }: { cfg: Config; put: Put }) {
  return (
    <div className="set-card">
      <VersionRow />
      {window.__JLM__?.desktop ? (
        <Row id="set-update-check" label={t('Check for updates once a day')} help={t('A new version downloads by itself. You choose when to install it.')}>
          <Switch id="set-update-check" checked={cfg.updateCheck ?? true} onChange={(e) => {
            const updateCheck = e.target.checked;
            void put({ updateCheck }, (c) => ({ ...c, updateCheck }));
          }} />
        </Row>
      ) : null}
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
