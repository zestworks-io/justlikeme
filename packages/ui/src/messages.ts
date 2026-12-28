/** UI strings used in more than one place. The constants stay English (compared, or shown with t()); register them for the i18n test. */
import { LABEL_TABLES } from './types';

export const COPIED = 'Copied';
export const CLIPBOARD_UNAVAILABLE = 'Select the text and copy it — the clipboard is not available here.';

LABEL_TABLES.push({ COPIED, CLIPBOARD_UNAVAILABLE });

/** What to do about a failed run, as the service sends it (core runner/problem.ts NEXT_STEP, the same words). */
export const NEXT_STEP: Record<string, string> = {
  'not-installed': 'Install your agent, or choose another one in Settings → Learning.',
  'not-logged-in': 'Sign in to your agent in a terminal, then try again.',
  quota: 'Your agent is out of usage. Try again after it resets, or add credits.',
  unavailable: 'Your agent could not be reached. Check your connection, then try again.',
  budget: "This month's learning budget is used up. Raise it in Settings → Learning, or wait for next month.",
  timeout: 'Your agent took too long to answer. Try again later.',
  'bad-output': 'Your agent gave an answer that could not be read. Try again later.',
  failed: 'Your agent stopped with an error. Try again later.',
};
LABEL_TABLES.push(NEXT_STEP);
