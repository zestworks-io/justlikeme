import { t } from './i18n';

/** Which core events deserve a system notification in the desktop app: learning was paused (a quota, a sign-in). */
export function notificationFor(e: { type: string; [k: string]: unknown }): { title: string; body: string } | null {
  if (e.type !== 'notify' || e.kind !== 'paused') return null;
  return { title: t('Learning paused'), body: t('{reason}. Resume it from the inbox.', { reason: String(e.reason) }) };
}
