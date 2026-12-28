import { describe, it, expect } from 'vitest';
import type { ApplyChange, UninstallResult } from '@justlikeme/core';
import { describeApplied, offerApply } from '../src/apply.js';
import { describeUninstall } from '../src/format.js';
import type { Service } from '../src/service.js';
import { script } from './script.js';

const change = { target: '/h/CLAUDE.md', kind: 'block', before: 'Mine\n', after: 'Mine\n- New rule\n' } as ApplyChange;
/** A service whose plan is `changes`; `applied` counts how often it was told to write them. */
function service(changes: ApplyChange[]) {
  const s = { applied: 0, plan: async () => changes, apply: async () => (s.applied++, { applyId: 'a1', failed: [], changed: 1 }) };
  return s as typeof s & Service;
}

describe('the offer to apply after a review', () => {
  it('shows the change and writes it only on a yes', async () => {
    const svc = service([change]);
    for (const no of ['n', '\r', 'q']) {
      const io = script(['x']);
      io.key = async () => no;
      expect(await offerApply(svc, io)).toBe(0);
      expect(io.text()).toContain('+ - New rule');
      expect(io.text()).toContain('Not written.');
    }
    expect(svc.applied).toBe(0);
    const io = script(['y']);
    expect(await offerApply(svc, io)).toBe(0);
    expect(svc.applied).toBe(1);
    expect(io.text()).toContain('Undo with: jlm undo a1');
  });

  it('asks nothing when nothing can be written', async () => {
    const none = script([]);
    await offerApply(service([]), none);
    expect(none.text()).toContain('Nothing to apply.');
    const blocked = script([]);
    await offerApply(service([{ ...change, error: 'not-utf8' }]), blocked);
    expect(blocked.text()).toContain('it is not saved as UTF-8, so writing to it would damage your text: save it as UTF-8, then apply again');
  });
});

describe('what was left alone, in words', () => {
  it('an apply that could write nothing lists why and fails', () => {
    const r = describeApplied({ applyId: '', failed: [{ target: '/h/CLAUDE.md', reason: 'cannot-read' }], changed: 1 });
    expect(r.code).toBe(1);
    expect(r.text).toBe("Nothing was written.\nSkipped:\n  /h/CLAUDE.md: JustLikeMe cannot read it: check the file's permissions, then apply again");
  });

  it('an uninstall says to uninstall again, and that the data is still there', () => {
    const r = { removed: [], left: [{ target: '/h/CLAUDE.md', reason: 'not-utf8' }, { target: '/j/apply/a/replaced/0/jlm-x', reason: 'your own skill, which could not be put back: move it out, then uninstall again' }], autostart: {}, data: { path: '/j', deleted: false } } as unknown as UninstallResult;
    const text = describeUninstall(r, false);
    expect(text).toContain('save it as UTF-8, then uninstall again');
    expect(text).toContain('Not deleted: /j (why is below)');
    expect(text).toContain('jlm-x: your own skill, which could not be put back');
    expect(describeUninstall(r, true)).not.toContain('Not deleted');
    expect(describeUninstall({ ...r, left: [] }, false)).not.toContain('Not deleted');
  });
});
