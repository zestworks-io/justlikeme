import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db.js';
import { batches, learnCounts } from '../src/distill/batch.js';
import { buildExtractionPrompt } from '../src/distill/prompt.js';
import { playbookDefs } from '../src/playbooks/registry.js';
import { ownWords, splitPasted } from '../src/pasted.js';

const P = (id: string, body: string) => `<pasted_content id="${id}">\n${body}\n</pasted_content id="${id}">`;

describe('splitPasted', () => {
  it('separates what the user typed from what they pasted', () => {
    expect(splitPasted(`make this clearer\n\n${P('a1', 'line 1\nline 2')}`)).toEqual({ own: 'make this clearer', pasted: ['line 1\nline 2'] });
    expect(splitPasted(P('b', 'only a paste')).own).toBe('');
    expect(splitPasted(`${P('x', 'one')} and ${P('y', 'two')} done`)).toEqual({ own: 'and \n done', pasted: ['one', 'two'] });
    // A paste cut off before its closing tag is still pasted.
    expect(splitPasted('hi <pasted_content id="z">\nunfinished').own).toBe('hi');
    expect(ownWords('plain text')).toBe('plain text');
  });
});

describe('learning reads only the user’s own words', () => {
  it('skips a message that is only a paste, sends the paste as context, and counts both the same way', () => {
    const db = openDb(':memory:');
    const ins = db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at) VALUES (?, 'prompt', ?, '/p', '2026-11-20T00:00:00Z', ?, 's', NULL, 'now')`);
    ins.run('only', P('a', 'DONE this session: commit only when I ask; never stage outputs'), 'f#1');
    ins.run('mixed', `keep this part short\n${P('b', 'a long design doc')}`, 'f#2');
    const [b] = batches(db, { since: '2026-01-01' });
    expect(b.evidence.map((e) => [e.id, e.text])).toEqual([['mixed', 'keep this part short']]);
    expect(b.pasted).toEqual({ mixed: 'a long design doc' });
    const prompt = buildExtractionPrompt(b, playbookDefs(db).filter((p) => p.id === 'voice'));
    expect(prompt).toContain('"said":"keep this part short","pasted":"a long design doc"');
    expect(prompt).not.toContain('commit only when I ask');
    expect(learnCounts(db, '2026-01-01')).toEqual({ done: 0, total: 1 });
  });
});
