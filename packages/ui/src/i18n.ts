/**
 * The app's own text, in the languages of LANGS. Only the app's screens are translated: rules and anything the
 * service sends back stay in the language they were written in.
 *
 * The English text is the key: write `t('Save settings')`, or `t('{n} more waiting', { n })` for values, and add
 * its translation to every dictionary under ./i18n/ (Simplified Chinese is split by area, zh-*.ts; the others are one
 * file each). A missing translation shows the English. test/i18n.test.ts checks that every dictionary has every
 * literal passed to t(), and nothing else.
 *
 * Constants that hold English labels (DOMAIN_TITLES, TYPE_LABEL…) stay English; wrap them where they are shown:
 * `t(DOMAIN_TITLES[d])`.
 */
import { useSyncExternalStore } from 'react';

/** The languages the app speaks, English first; each other one is a dictionary under ./i18n/, loaded when chosen. */
export const LANGS = ['en', 'zh', 'zh-TW', 'ja', 'ko', 'es'] as const;
export type Lang = (typeof LANGS)[number];
export type LangSetting = 'system' | Lang;
export const LANG_SETTINGS: LangSetting[] = ['system', ...LANGS];
/** Each language named in itself, so it can be found whatever language the app is in. */
export const LANG_NAMES: Record<Lang, string> = { en: 'English', zh: '简体中文', 'zh-TW': '繁體中文', ja: '日本語', ko: '한국어', es: 'Español' };
/** BCP 47 tags, for <html lang>, dates and numbers. */
const TAGS: Record<Lang, string> = { en: 'en', zh: 'zh-CN', 'zh-TW': 'zh-TW', ja: 'ja', ko: 'ko', es: 'es' };
/** Written without spaces between sentences, which end in "。". */
const CJK_STOP = new Set<Lang>(['zh', 'zh-TW', 'ja']);

/** Each dictionary is its own chunk: a window in one language never downloads the others. */
const LOADERS: Record<Exclude<Lang, 'en'>, () => Promise<Record<string, string>>> = {
  zh: () => import('./i18n/zh').then((m) => m.ZH),
  'zh-TW': () => import('./i18n/zh-TW').then((m) => m.DICT),
  ja: () => import('./i18n/ja').then((m) => m.DICT),
  ko: () => import('./i18n/ko').then((m) => m.DICT),
  es: () => import('./i18n/es').then((m) => m.DICT),
};
const dicts: Partial<Record<Lang, Record<string, string>>> = {};
const loading: Partial<Record<Lang, Promise<void>>> = {};
/** A version that changes when a dictionary arrives, so useLang re-renders the tree in it. */
let version = 0;

const KEY = 'jlm.language';
let current: Lang = 'en';
const listeners = new Set<() => void>();

const isSetting = (s: unknown): s is LangSetting => typeof s === 'string' && (LANG_SETTINGS as string[]).includes(s);

/** The app's language for a BCP 47 tag from the computer (zh-Hant and zh-TW/HK/MO: Traditional), or undefined. */
export function langOf(tag: string): Lang | undefined {
  const t = tag.toLowerCase();
  // The script, when given, decides (zh-Hans-HK is Simplified); else the region (TW, HK, MO: Traditional).
  if (t.startsWith('zh')) return /-hans\b/.test(t) ? 'zh' : /-hant\b|-tw\b|-hk\b|-mo\b/.test(t) ? 'zh-TW' : 'zh';
  const primary = t.split('-')[0];
  return (LANGS as readonly string[]).includes(primary) ? (primary as Lang) : undefined;
}

/** "system" follows the computer's languages, the first one the app speaks; English otherwise. */
function resolveLang(s: unknown): Lang {
  if (isSetting(s) && s !== 'system') return s;
  const nav = typeof navigator === 'undefined' ? [] : (navigator.languages?.length ? navigator.languages : [navigator.language ?? '']);
  for (const tag of nav) {
    const l = langOf(tag ?? '');
    if (l) return l;
  }
  return 'en';
}

/** Switches the app's language now (every screen re-renders) and remembers the choice for the next launch. */
export function setLanguage(s: unknown): void {
  const setting: LangSetting = isSetting(s) ? s : 'system';
  const next = resolveLang(setting);
  try {
    localStorage.setItem(KEY, setting);
  } catch {
    /* storage blocked: the config still has it */
  }
  document.documentElement.lang = TAGS[next];
  void loadLanguage(next);
  if (next === current) return;
  current = next;
  version++;
  listeners.forEach((f) => f());
}

/** Loads a language's dictionary once (English has none); screens re-render in it when it arrives (English until then). */
export function loadLanguage(lang: Lang = current): Promise<void> {
  if (lang === 'en') return Promise.resolve();
  loading[lang] ??= LOADERS[lang]().then(
    (d) => {
      dicts[lang] = d;
      version++;
      listeners.forEach((f) => f());
    },
    () => {
      delete loading[lang]; // a failed chunk load is tried again on the next switch
    },
  );
  return loading[lang]!;
}

/** Loads the Chinese dictionary (kept for the tests and callers from before there were more languages). */
export const loadZh = (): Promise<void> => loadLanguage('zh');

/** The language setting used last time, for the first paint. */
export function cachedLanguage(): LangSetting {
  try {
    const s = localStorage.getItem(KEY);
    return isSetting(s) ? s : 'system';
  } catch {
    return 'system';
  }
}

/** BCP 47 tag for dates and numbers. */
export const locale = (): string => TAGS[shown()];

/** The language the text is in right now: English until the chosen language's dictionary has arrived (or if it failed). */
function shown(): Lang {
  return current === 'en' || dicts[current] ? current : 'en';
}

/** The language the app is in now. */
export const currentLang = (): Lang => current;

/**
 * Translated sentences as one text: each ends in a full stop ("。" in Chinese), and Chinese runs them together with no
 * space between, as it is written. Empty parts are left out.
 */
export function sentences(...parts: (string | false | null | undefined)[]): string {
  const zh = CJK_STOP.has(shown());
  return parts
    .filter((p): p is string => !!p && !!p.trim())
    .map((p) => {
      const s = p.trim();
      return /[.!?。！？]$/.test(s) ? s : `${s}${zh ? '。' : '.'}`;
    })
    .join(zh ? '' : ' ');
}

/** Names in a list, separated as the language writes them (", " in English, "、" in Chinese and Japanese). */
export const list = (xs: readonly string[]): string => xs.join(t(', '));

/** Re-renders the calling component when the language changes. App calls it, so the whole tree follows. */
export function useLang(): Lang {
  useSyncExternalStore(
    (f) => (listeners.add(f), () => listeners.delete(f)),
    () => version,
    () => version,
  );
  return current;
}

/** The text in the current language, with {name} placeholders filled from `vars`. */
export function t(en: string, vars?: Record<string, string | number>): string {
  const s = dicts[current]?.[en] ?? en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}
