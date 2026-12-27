import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { Row } from './settings';
import { Drawer, Skeleton } from './ui';

/** Written into every build next to index.html by scripts/notices.mjs (the desktop app, and `jlm ui` from npm). */
export const NOTICES_PATH = './THIRD_PARTY_NOTICES.txt';
export const REPO = 'https://github.com/zestworks-io/justlikeme';

/**
 * The notices file's text, or null when this build has none: a dev server, which answers a missing file with the app
 * page itself, so anything that does not start like the notices file counts as missing.
 */
async function loadNotices(): Promise<string | null> {
  try {
    const r = await fetch(NOTICES_PATH);
    if (!r.ok) return null;
    const text = await r.text();
    return text.startsWith('Third-party notices') ? text : null;
  } catch {
    return null;
  }
}

function LicensesDrawer({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void loadNotices().then((x) => live && setText(x));
    return () => {
      live = false;
    };
  }, []);
  return (
    <Drawer label={t('Open-source licenses')} className="licenses-drawer" onClose={onClose} head={
      <>
        <h2>{t('Open-source licenses')}</h2>
        <p className="help drawer-sub">
          {t('JustLikeMe is MIT licensed.')} <a href={`${REPO}/blob/main/LICENSE`} target="_blank" rel="noreferrer">{t('Read its license')}</a>
        </p>
      </>
    }>
      {text === undefined ? <Skeleton rows={6} label={t('Loading licenses…')} /> : null}
      {text === null ? <p className="help">{t("This build doesn't include the license list. Release builds do, and the repository lists every dependency.")} <a href={REPO} target="_blank" rel="noreferrer">{t('Open the repository')}</a></p> : null}
      {text ? <pre className="notices" tabIndex={0} aria-label={t('License texts')}>{text}</pre> : null}
    </Drawer>
  );
}

/** Settings → About: the licenses of JustLikeMe and of the software it includes. */
export function LicensesRow() {
  const [open, setOpen] = useState(false);
  return (
    <Row label={t('Open-source licenses')} help={t('JustLikeMe includes software by others, used under their own licenses.')}>
      <button type="button" className="ghost" onClick={() => setOpen(true)}>{t('View')}</button>
      {open ? <LicensesDrawer onClose={() => setOpen(false)} /> : null}
    </Row>
  );
}
