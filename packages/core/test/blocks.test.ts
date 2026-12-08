import { describe, it, expect } from 'vitest';
import { replaceBlock, START, END } from '../src/apply/blocks.js';

describe('replaceBlock', () => {
  it('creates a file containing only the block when none exists', () => {
    expect(replaceBlock(null, 'BODY')).toEqual({ ok: true, text: `${START}\nBODY\n${END}\n` });
  });

  it('appends after user content when there is no block yet', () => {
    const r = replaceBlock('# Mine\n\nhello', 'BODY');
    expect(r).toEqual({ ok: true, text: `# Mine\n\nhello\n\n${START}\nBODY\n${END}\n` });
  });

  it('replaces only the block and keeps user content byte-for-byte', () => {
    const before = `top line  \r\n\n${START}\nOLD\n${END}\n\n  bottom\ttext\n`;
    const r = replaceBlock(before, 'NEW');
    expect(r).toEqual({ ok: true, text: `top line  \r\n\n${START}\nNEW\n${END}\n\n  bottom\ttext\n` });
  });

  it('refuses an unclosed or reversed block', () => {
    expect(replaceBlock(`a\n${START}\nx\n`, 'B')).toEqual({ ok: false, reason: 'unclosed-marker' });
    expect(replaceBlock(`a\n${END}\nx\n${START}\n`, 'B')).toEqual({ ok: false, reason: 'unclosed-marker' });
  });

  it('refuses duplicated markers', () => {
    expect(replaceBlock(`${START}\n${END}\n${START}\n${END}\n`, 'B')).toEqual({ ok: false, reason: 'duplicate-markers' });
  });
});
