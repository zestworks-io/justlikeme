import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n';
import { Icon } from './ui';

const STACK = 'notice-stack';

/** The window's corner: messages over the page, seen wherever it is scrolled, that never shift its layout. App has one. */
export function Notices({ children }: { children?: ReactNode }) {
  return <div className="notice-stack" id={STACK}>{children}</div>;
}

interface Message { red?: boolean; onClose?: () => void; children: ReactNode }

/** One message. `onClose` gives it a close button. */
export function NoticeBox({ red, onClose, children }: Message) {
  return (
    <div className={`callout notice${red ? ' red' : ''}`} role={red ? 'alert' : 'status'}>
      <span>{children}</span>
      {onClose ? <button type="button" className="quiet sm" onClick={onClose} aria-label={t('Close')}><Icon name="close" size={14} /></button> : null}
    </div>
  );
}

/** A message put there from a page (in place on a page shown without App). */
export function Notice(m: Message) {
  const box = <NoticeBox {...m} />;
  const stack = document.getElementById(STACK);
  return stack ? createPortal(box, stack) : box;
}
