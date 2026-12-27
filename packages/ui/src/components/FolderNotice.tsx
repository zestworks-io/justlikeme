import { useEffect } from 'react';
import { api } from '../api';
import { list, t } from '../i18n';
import type { FolderAccess } from '../types';

/** The folder's name as Finder shows it: Documents, Desktop, Downloads, iCloud Drive, or a volume's name. */
function folderName(path: string): string {
  if (path.endsWith('/Library/Mobile Documents')) return t('iCloud Drive');
  const base = path.split('/').filter(Boolean).pop() ?? path;
  return base === 'Documents' || base === 'Desktop' || base === 'Downloads' ? t(base) : base;
}

/**
 * macOS asks before JustLikeMe reads Desktop, Documents, Downloads, iCloud Drive or another volume. While it asks,
 * projects there read as missing; this says why and what to click. A refused folder is re-checked every 15 s
 * (`recheck`), so turning it on in System Settings clears the notice without a restart. The release app is not signed
 * by Apple, so macOS ties folder access to the exact build: after an update the switch can show as on and still not
 * work until it is turned off and on again, which the hint under a refused folder says.
 */
export function FolderNotice({ folders, recheck }: { folders?: FolderAccess[]; recheck: () => void }) {
  const denied = !!folders?.some((f) => f.state === 'denied');
  useEffect(() => {
    if (!denied) return;
    const id = setInterval(recheck, 15_000);
    return () => clearInterval(id);
  }, [denied, recheck]);
  if (!folders?.length) return null;
  const named = (state: FolderAccess['state']) => list(folders.filter((f) => f.state === state).map((f) => folderName(f.folder)));
  const asking = named('asking');
  const refused = named('denied');
  return (
    <div className="folder-notice" role="status">
      {asking ? <p className="callout">{t('macOS is asking whether JustLikeMe may open: {folders}. Click Allow; until then, projects there are left out.', { folders: asking })}</p> : null}
      {refused ? <p className="callout red">{t("JustLikeMe can't open: {folders}. Projects there are left out. Turn it on in System Settings → Privacy & Security → Files & Folders.", { folders: refused })}</p> : null}
      {denied ? (
        <p className="callout red">
          {t('Already on? Turn it off and on again: after an update, macOS may not recognize the new version.')}{' '}
          <button type="button" className="link" onClick={() => void api.post('/api/folders/open-settings').catch(() => undefined)}>
            {t('Open System Settings')}
          </button>
        </p>
      ) : null}
    </div>
  );
}
