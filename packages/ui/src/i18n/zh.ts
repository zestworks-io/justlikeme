/**
 * Simplified Chinese, merged from one file per area so the areas can be translated independently.
 * Keys are the exact English text passed to t(); a key in two files must have the same translation (the test checks).
 */
import { zh as common } from './zh-common';
import { zh as inbox } from './zh-inbox';
import { zh as settings } from './zh-settings';
import { zh as onboarding } from './zh-onboarding';
import { zh as pages } from './zh-pages';

export const ZH_PARTS: Record<string, Record<string, string>> = { common, inbox, settings, onboarding, pages };
export const ZH: Record<string, string> = Object.assign({}, ...Object.values(ZH_PARTS));
