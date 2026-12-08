import { useEffect } from 'react';
import { t } from '../i18n';
import type { FolderAccess } from '../types';

/** The folder's name as Finder shows it: Documents, Desktop, Downloads, iCloud Drive, or a volume's name. */
function folderName(path: string): string {
  if (/\/Library\/Mobile Documents$/.test(path)) return t('iCloud Drive');
  const base = path.split('/').filter(Boolean).pop() ?? path;
  return base === 'Documents' || base === 'Desktop' || base === 'Downloads' ? t(base) : base;
}

/**
 * macOS asks before JustLikeMe reads Desktop, Documents, Downloads, iCloud Drive or another volume. While it asks,
 * projects there read as missing; this says why and what to click. A refused folder is re-checked every 15 s
 * (`recheck`), so turning it on in System Settings clears the notice without a restart.
 */
export function FolderNotice({ folders, recheck }: { folders?: FolderAccess[]; recheck: () => void }) {
  const denied = !!folders?.some((f) => f.state === 'denied');
  useEffect(() => {
    if (!denied) return;
    const id = setInterval(recheck, 15_000);
    return () => clearInterval(id);
  }, [denied, recheck]);
  if (!folders?.length) return null;
  return (
    <div className="folder-notice" role="status">
      {folders.map((f) => (
        <p key={f.folder} className={`callout${f.state === 'denied' ? ' red' : ''}`}>
          {f.state === 'asking'
            ? t('macOS is asking whether JustLikeMe may open your {folder} folder. Click Allow in that dialog; until then, projects there are left out.', { folder: folderName(f.folder) })
            : t("JustLikeMe can't open your {folder} folder, so projects there are left out. Turn it on in System Settings → Privacy & Security → Files & Folders.", { folder: folderName(f.folder) })}
        </p>
      ))}
    </div>
  );
}
