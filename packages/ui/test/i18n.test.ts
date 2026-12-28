import { describe, it, expect, afterEach } from 'vitest';
import { ZH, ZH_PARTS } from '../src/i18n/zh';
import { loadLanguage, sentences, setLanguage, t } from '../src/i18n';
import { ago, plural } from '../src/format';
import { LABEL_TABLES } from '../src/types';
import { NEXT_STEP } from '../src/messages'; // also registers its constants in LABEL_TABLES

/** Every source file's text, by path (the dictionaries under src/i18n are left out). */
const SOURCES = Object.entries(import.meta.glob('../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>).filter(
  ([f]) => !f.includes('/i18n/') && !f.endsWith('/i18n.ts'),
);

/** A JS string literal's value ('…', "…" or `…` without ${}). */
const unquote = (q: string) => q.slice(1, -1).replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, '\n');
const LIT = String.raw`('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|` + '`(?:[^`\\\\$]|\\\\.)*`)';

/** Every literal the source passes to t() or as a plural() noun, with where it is. */
function keys(): Map<string, string> {
  const out = new Map<string, string>();
  for (const [f, src] of SOURCES) {
    for (const m of src.matchAll(new RegExp(String.raw`\bt\(\s*` + LIT, 'g'))) out.set(unquote(m[1]), f);
    for (const m of src.matchAll(new RegExp(String.raw`\bplural\([^,]+,\s*` + LIT + String.raw`(?:\s*,\s*` + LIT + ')?', 'g'))) {
      const one = unquote(m[1]);
      out.set(one, f);
      out.set(m[2] ? unquote(m[2]) : `${one}s`, f);
    }
  }
  // Used inside i18n.ts itself (list(): the language's list separator), which is not read here.
  out.set(', ', 'i18n.ts');
  return out;
}

/** The nouns plural() counts (they may hold {n}: format.ts). */
function pluralNouns(): Set<string> {
  const out = new Set<string>();
  for (const [, src] of SOURCES)
    for (const m of src.matchAll(new RegExp(String.raw`\bplural\([^,]+,\s*` + LIT + String.raw`(?:\s*,\s*` + LIT + ')?', 'g'))) {
      const one = unquote(m[1]);
      out.add(one);
      out.add(m[2] ? unquote(m[2]) : `${one}s`);
    }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

afterEach(() => setLanguage('en'));

describe('Chinese translations', () => {
  it('cover every text the app passes to t() and plural()', () => {
    expect(SOURCES.length).toBeGreaterThan(20);
    const missing = [...keys()].filter(([k]) => !(k in ZH)).map(([k, f]) => `${f.replace('../src/', '')}: ${JSON.stringify(k)}`);
    expect(missing).toEqual([]);
  });

  it('cover the label tables in types.ts (DOMAIN_TITLES, TYPE_LABEL…)', () => {
    const missing = LABEL_TABLES.flatMap((tbl) => Object.keys(tbl).map((k) => Reflect.get(tbl, k))).filter((v) => typeof v === 'string' && !(v in ZH));
    expect(missing).toEqual([]);
  });

  it('what to do about a failed run is worded as the service sends it', () => {
    const [core] = Object.values(import.meta.glob('../../core/src/runner/problem.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>);
    const table = core.slice(core.indexOf('const NEXT_STEP'), core.indexOf('\n};'));
    const sent = [...table.matchAll(new RegExp(String.raw`:\s` + LIT + ',', 'g'))].map((m) => unquote(m[1]));
    expect(Object.values(NEXT_STEP)).toEqual(sent);
  });

  it('hold no text the app no longer shows', () => {
    const used = new Set([...keys().keys(), ...LABEL_TABLES.flatMap((tbl) => Object.values(tbl).filter((v): v is string => typeof v === 'string'))]);
    expect(Object.keys(ZH).filter((k) => !used.has(k))).toEqual([]);
  });

  it('keep the same {placeholders} as the English', () => {
    const bad = Object.entries(ZH).filter(([en, zh]) => placeholders(en) !== placeholders(zh)).map(([en]) => en);
    expect(bad).toEqual([]);
  });

  it('agree when two areas translate the same text', () => {
    const seen = new Map<string, string>();
    const clash: string[] = [];
    for (const part of Object.values(ZH_PARTS))
      for (const [en, zh] of Object.entries(part)) {
        if (seen.has(en) && seen.get(en) !== zh) clash.push(en);
        seen.set(en, zh);
      }
    expect(clash).toEqual([]);
  });
});

/** The other languages' dictionaries (one file each), by code. */
const OTHER = Object.fromEntries(
  Object.entries(import.meta.glob('../src/i18n/{zh-TW,ja,ko,es}.ts', { eager: true }) as Record<string, { DICT: Record<string, string> }>).map(([f, m]) => [
    f.replace(/^.*\/(.+)\.ts$/, '$1'),
    m.DICT,
  ]),
);

describe.each(Object.keys(OTHER))('%s translations', (code) => {
  const dict = () => OTHER[code];
  it('hold exactly the texts the Chinese one does (every text the app shows, nothing it no longer does)', () => {
    const want = Object.keys(ZH).sort();
    const have = Object.keys(dict());
    expect(want.filter((k) => !(k in dict()))).toEqual([]);
    expect(have.filter((k) => !(k in ZH))).toEqual([]);
  });
  it('keep the same {placeholders} as the English (a counted noun may place its number with {n}), and leave nothing empty', () => {
    const nouns = pluralNouns();
    const same = (en: string, x: string) => placeholders(en) === placeholders(x) || (nouns.has(en) && placeholders(x) === 'n');
    expect(Object.entries(dict()).filter(([en, x]) => !same(en, x)).map(([en]) => en)).toEqual([]);
    expect(Object.entries(dict()).filter(([, x]) => !x.trim()).map(([en]) => en)).toEqual([]);
  });
});

describe('languages', () => {
  it('there is a dictionary for every language but English', async () => {
    const { LANGS } = await import('../src/i18n');
    expect(Object.keys(OTHER).sort()).toEqual(LANGS.filter((l) => l !== 'en' && l !== 'zh').sort());
  });

  it('"system" picks the first of the computer\'s languages the app speaks', async () => {
    const { langOf } = await import('../src/i18n');
    expect(langOf('zh-Hant-TW')).toBe('zh-TW');
    expect(langOf('zh-HK')).toBe('zh-TW');
    expect(langOf('zh-Hans-HK')).toBe('zh');
    expect(langOf('zh-CN')).toBe('zh');
    expect(langOf('ja-JP')).toBe('ja');
    expect(langOf('es-MX')).toBe('es');
    expect(langOf('pt-BR')).toBeUndefined();
    expect(langOf('de-AT')).toBeUndefined();
  });
});

describe('t()', () => {
  it('falls back to English, fills placeholders, and follows the language', async () => {
    expect(t('{n} min ago', { n: 3 })).toBe('3 min ago');
    setLanguage('zh');
    await loadLanguage('zh');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(t('{n} min ago', { n: 3 })).toBe(ZH['{n} min ago'].replace('{n}', '3'));
    expect(t('Text nobody translated')).toBe('Text nobody translated');
    expect(ago(new Date(Date.now() - 5_000).toISOString())).toBe(ZH['just now']);
    expect(plural(2, 'rule')).toBe(`2 ${ZH.rules}`);
  });
});

describe('sentences()', () => {
  it('ends each with a full stop and joins them as each language writes them', async () => {
    expect(sentences('Learns from new sessions.', false, 'Every hour', '')).toBe('Learns from new sessions. Every hour.');
    setLanguage('zh');
    await loadLanguage('zh');
    expect(sentences('从新的会话中学习。', null, '每小时一次', '关闭后不调用模型。')).toBe('从新的会话中学习。每小时一次。关闭后不调用模型。');
  });
});
