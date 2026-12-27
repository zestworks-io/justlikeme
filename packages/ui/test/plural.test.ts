import { describe, it, expect, afterEach } from 'vitest';
import { plainLine, plural } from '../src/format';
import { loadLanguage, setLanguage } from '../src/i18n';

afterEach(() => setLanguage('en'));

describe('plural()', () => {
  it('puts the number before the noun, or where a translated noun places {n}', async () => {
    expect(plural(1, 'rule')).toBe('1 rule');
    expect(plural(3, 'rule')).toBe('3 rules');
    setLanguage('ko');
    await loadLanguage('ko');
    const { DICT } = await import('../src/i18n/ko');
    const expected = DICT.rules.includes('{n}') ? DICT.rules.replaceAll('{n}', '3') : `3 ${DICT.rules}`;
    expect(plural(3, 'rule')).toBe(expected);
  });
});

it('shows what an agent said on one line, without its Markdown marks', () => {
  expect(plainLine('…## Done\n\n- **Fixed** the `build`\n> next')).toBe('Done Fixed the build next');
});
