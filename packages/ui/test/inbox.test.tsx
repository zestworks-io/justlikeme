import { describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Inbox } from '../src/pages/Inbox';
import { calls, responses, useHarness } from './harness';

useHarness();

describe('Inbox: a list in groups beside the selected item', () => {
  const c = (id: string, domain: string, o: object = {}) =>
    ({ id, domain, type: 'rule', scope: 'global', text: `Rule ${id}`, evidenceIds: ['e1', 'e2'], confidence: 1, status: 'pending', ...o });
  const rule = (id: string, text: string) => ({ id, domain: 'workstyle', type: 'rule', text });
  const setup = (o: { pending?: object[]; waiting?: object[]; conflicts?: string[][]; suggestions?: object[] } = {}) => {
    responses['/api/candidates'] = { pending: o.pending ?? [], waiting: o.waiting ?? [], conflicts: o.conflicts ?? [] };
    responses['/api/playbook-suggestions'] = o.suggestions ?? [];
    render(<Inbox status={null} refreshStatus={() => {}} />);
  };
  const list = () => screen.getByRole('region', { name: 'Inbox items' });
  const detail = () => screen.getByRole('complementary', { name: 'Selected item' });
  const rows = (group: string) => within(within(list()).getByRole('region', { name: group })).queryAllByRole('listitem').map((li) => li.querySelector('.inbox-row-text')!.textContent);
  const posts = () => calls.filter((x) => x.method === 'POST' && x.url.startsWith('/api/candidates/')).map((x) => [x.url.split('/').pop(), (x.body as { kind: string }).kind]);

  it('groups what needs you: playbooks, contradictions, new rules by playbook, then covered and waiting folded', async () => {
    setup({
      pending: [
        c('d1', 'design'), c('d2', 'design', { evidenceIds: ['a', 'b', 'c', 'd'] }), c('r1', 'release', { type: 'redline', text: 'Never ship unasked' }),
        c('clash', 'workstyle', { conflictsRule: rule('x', 'Never push without approval') }),
        c('dup', 'workstyle', { similar: rule('y', 'Work on local main') }),
      ],
      waiting: [c('w1', 'voice', { evidenceIds: ['e1'] })],
      suggestions: [{ id: 's1', title: 'Desktop apps', covers: '', when: 'building desktop apps', items: [{ kind: 'candidate', id: 'd1', text: 'Rule d1', domain: 'design' }, { kind: 'rule', id: 'z', text: 'Z', domain: 'review' }] }],
    });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(within(list()).getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Suggested playbooks', 'Contradictions', 'Design & UX', 'Release', 'Already covered', 'Waiting for more evidence']);
    // Inside a playbook: what was said most often first.
    expect(rows('Design & UX')).toEqual(['Rule d2', 'Rule d1']);
    expect(rows('Release')).toEqual(['Red lineNever ship unasked']);
    expect(rows('Already covered')).toEqual([]);
    expect(rows('Waiting for more evidence')).toEqual([]);
    // The suggested playbook is a decision too, as the detail pane's "1 of 5" counts it.
    expect(screen.getByText('5 decisions')).toBeTruthy();
    // The first row is selected and shown in full beside the list.
    expect(within(detail()).getByText('Suggested playbook')).toBeTruthy();
    expect(within(detail()).getByRole('button', { name: 'Create playbook' })).toBeTruthy();
    fireEvent.click(within(list()).getByRole('button', { name: /Already covered/ }));
    expect(rows('Already covered')).toEqual(['Rule dup']);
  });

  it('"Newest first" lists the decisions under day headings, newest on top, and is remembered', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    try {
      setup({
        pending: [
          c('old', 'design', { createdAt: day(10) }), c('today', 'release', { createdAt: day(0) }),
          c('clash', 'workstyle', { conflictsRule: rule('x', 'Never push'), createdAt: day(1) }),
          c('dup', 'workstyle', { similar: rule('y', 'Local main'), createdAt: day(0) }),
        ],
        suggestions: [{ id: 's1', title: 'Desktop apps', covers: '', when: '', items: [], createdAt: day(3) }],
      });
      await screen.findByRole('region', { name: 'Inbox items' });
      fireEvent.click(screen.getByRole('radio', { name: 'Newest first' }));
      const groups = within(list()).getAllByRole('region').map((r) => r.getAttribute('aria-label'));
      expect(groups[0]).toBe('Today');
      expect(groups[1]).toBe('Yesterday');
      // What only adds quotes is no decision: it stays in its own folded group at the bottom.
      expect(groups.at(-1)).toBe('Already covered');
      const texts = [...list().querySelectorAll('.inbox-row-text')].map((x) => x.textContent);
      expect(texts).toEqual(['Rule today', 'Rule clash', 'Desktop apps', 'Rule old']);
      // Without its group heading, each row says what it is.
      expect([...list().querySelectorAll('.inbox-kind')].map((x) => x.textContent)).toEqual(['Release', 'Contradiction', 'Suggested playbook', 'Design & UX']);
      expect(localStorage.getItem('jlm-inbox-view')).toBe('time');
      cleanup();
      setup({ pending: [c('a', 'design', { createdAt: day(0) })] });
      await screen.findByRole('region', { name: 'Inbox items' });
      expect((screen.getByRole('radio', { name: 'Newest first' }) as HTMLInputElement).checked).toBe(true);
    } finally {
      localStorage.removeItem('jlm-inbox-view');
    }
  });

  it('imported rules come first under the name of their file, with no quotes, and are not for "Decide for me"', async () => {
    setup({ pending: [c('i1', 'release', { imported: 'from-alex.md', evidenceIds: [], text: 'Thank users' })] });
    const list = await screen.findByRole('region', { name: 'Inbox items' });
    expect(within(list).getByRole('region', { name: 'Imported from from-alex.md' })).toBeTruthy();
    expect(list.querySelector('.inbox-row')!.textContent).toContain('Release');
    expect(screen.queryByRole('button', { name: /quote/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decide for me' })).toBeNull();
    cleanup();
    setup({ pending: [c('d1', 'design'), c('i1', 'release', { imported: 'from-alex.md', evidenceIds: [] })] });
    await screen.findByRole('button', { name: 'Decide for me' });
    const groups = within(screen.getByRole('region', { name: 'Inbox items' })).getAllByRole('region').map((r) => r.getAttribute('aria-label'));
    expect(groups.slice(0, 2)).toEqual(['Imported from from-alex.md', 'Design & UX']);
  });

  it('"Decide for me" asks first, then decides once and says what it did; "Always" also turns it on', async () => {
    setup({ pending: [c('d1', 'design')] });
    responses['POST /api/inbox/decide'] = { status: 'done', output: '3 accepted, 1 merged into rules you have, 0 playbooks created, 0 reworded\n2 contradictions left for you\napplied to your agents (a1)\n' };
    fireEvent.click(await screen.findByRole('button', { name: 'Decide for me' }));
    const box = screen.getByRole('dialog', { name: 'Decide for me' });
    expect(within(box).getByText(/Contradictions and imported rules stay here for you/)).toBeTruthy();
    expect(calls.some((x) => x.url === '/api/inbox/decide')).toBe(false);
    fireEvent.click(within(box).getByRole('button', { name: 'Decide now' }));
    expect(await screen.findByText('3 rules accepted · 1 merged into rules you have · 2 contradictions left for you · applied to your agents')).toBeTruthy();
    expect(calls.some((x) => x.method === 'PUT' && x.url === '/api/config')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Decide for me' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Decide for me' })).getByRole('button', { name: 'Always decide for me' }));
    await waitFor(() => expect(calls.filter((x) => x.url === '/api/inbox/decide')).toHaveLength(2));
    expect(calls.find((x) => x.method === 'PUT' && x.url === '/api/config')?.body).toEqual({ review: 'auto' });
  });

  it('says when "decide for me" is on, and only then', async () => {
    setup({ pending: [c('d1', 'design')] });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(screen.queryByText(/Decide for me is on/)).toBeNull();
    cleanup();
    responses['/api/config'] = { agent: 'claude', review: 'auto' };
    setup({ pending: [c('d1', 'design')] });
    expect(await screen.findByText(/Decide for me is on/)).toBeTruthy();
  });

  it('rows show where a rule applies and how strongly it is backed, with a colour for what needs attention', async () => {
    setup({
      pending: [
        c('red', 'release', { type: 'redline', text: 'Never ship unasked' }),
        c('strong', 'design', { scope: 'has:ios', evidenceIds: ['a', 'b', 'c', 'd', 'e'] }),
        c('clash', 'workstyle', { conflictsRule: rule('x', 'Never push') }),
        c('dup', 'workstyle', { similar: rule('y', 'Local main') }),
      ],
      suggestions: [{ id: 's1', title: 'Desktop apps', covers: '', when: '', items: [{ kind: 'candidate', id: 'red', text: 'R', domain: 'release' }, { kind: 'rule', id: 'z', text: 'Z', domain: 'review' }] }],
    });
    await screen.findByRole('region', { name: 'Inbox items' });
    const li = (name: string) => within(list()).getByRole('button', { name }).closest('li')!;
    expect(li('Never ship unasked').className).toContain('p-red');
    expect(li('Rule clash').className).toContain('p-amber');
    expect(li('Desktop apps').className).toContain('p-blue');
    const strong = li('Rule strong');
    expect(strong.className).not.toMatch(/p-(red|amber|blue)/);
    expect(within(strong).getByText('iOS projects')).toBeTruthy();
    expect(within(strong).getByText('5 quotes').className).toBe('strong');
    expect(within(li('Never ship unasked')).getByText('2 quotes').className).toBe('');
  });

  it('a decision from a row that fails says why, and the row can be tried again', async () => {
    setup({ pending: [c('d1', 'design')] });
    responses['POST /api/candidates/d1'] = { __status: 500, error: 'database is locked' };
    await screen.findByRole('region', { name: 'Inbox items' });
    fireEvent.click(within(list()).getByRole('button', { name: 'Accept: Rule d1' }));
    expect((await within(list()).findByRole('alert')).textContent).toBe('database is locked');
    await waitFor(() => expect((within(list()).getByRole('button', { name: 'Accept: Rule d1' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('a reload that fails after a decision does not leave the list busy', async () => {
    setup({ pending: [c('d1', 'design'), c('d2', 'design')] });
    await screen.findByRole('region', { name: 'Inbox items' });
    responses['/api/candidates'] = { __status: 500, error: 'service went away' };
    fireEvent.click(within(list()).getByRole('button', { name: 'Accept: Rule d1' }));
    expect((await within(list()).findByRole('alert')).textContent).toBe('service went away');
    expect((within(list()).getByRole('button', { name: 'Accept: Rule d2' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('counts red lines in two suggestions that disagree', async () => {
    setup({ pending: [c('n', 'release', { type: 'redline' }), c('o', 'release')], conflicts: [['n', 'o']] });
    expect(await screen.findByText(/1 red line/)).toBeTruthy();
  });

  it('selecting a row shows it in full; J / K move, A accepts and R rejects the selected new rule', async () => {
    setup({ pending: [c('d1', 'design', { evidenceIds: ['a', 'b', 'c'] }), c('d2', 'design')] });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(within(detail()).getByText('New rule · Design & UX')).toBeTruthy();
    expect(within(detail()).getByTestId('rule-text').textContent).toBe('Rule d1');
    fireEvent.click(within(list()).getByRole('button', { name: 'Rule d2' }));
    expect(within(detail()).getByTestId('rule-text').textContent).toBe('Rule d2');
    fireEvent.keyDown(within(list()).getByRole('button', { name: 'Rule d2' }), { key: 'k' });
    expect(within(detail()).getByTestId('rule-text').textContent).toBe('Rule d1');
    fireEvent.keyDown(within(list()).getByRole('button', { name: 'Rule d1' }), { key: 'a' });
    await waitFor(() => expect(posts()).toEqual([['d1', 'accept']]));
    // Keys are ignored while a decision is saving; on a loaded machine R could otherwise land in that moment.
    await waitFor(() => expect((screen.getByRole('button', { name: 'Accept: Rule d1' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(within(list()).getByRole('button', { name: 'Rule d1' }), { key: 'r' });
    await waitFor(() => expect(posts()).toEqual([['d1', 'accept'], ['d1', 'reject']]));
  });

  it('the keyboard shortcuts are listed from a button beside the view switch, or with ?; Esc hides them first', async () => {
    setup({ pending: [c('d1', 'design')] });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(screen.queryByRole('region', { name: 'Keyboard shortcuts' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Keyboard shortcuts (?)' });
    fireEvent.click(toggle);
    const keys = screen.getByRole('region', { name: 'Keyboard shortcuts' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(keys).getByText('Next item')).toBeTruthy();
    expect(within(keys).getByText('Accept the rule, or create the playbook')).toBeTruthy();
    // Esc closes the list before it closes the detail pane.
    fireEvent.keyDown(within(list()).getByRole('button', { name: 'Rule d1' }), { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Keyboard shortcuts' })).toBeNull();
    expect(within(detail()).getByTestId('rule-text').textContent).toBe('Rule d1');
    fireEvent.keyDown(within(list()).getByRole('button', { name: 'Rule d1' }), { key: '?' });
    expect(screen.getByRole('region', { name: 'Keyboard shortcuts' })).toBeTruthy();
  });

  it('a new rule can be decided from its row, or several ticked and decided together', async () => {
    setup({ pending: [c('d1', 'design'), c('d2', 'design'), c('d3', 'design'), c('comb', 'design', { combines: ['m1'] }), c('m1', 'design', { relatedTo: 'comb' })] });
    await screen.findByRole('region', { name: 'Inbox items' });
    fireEvent.click(screen.getByRole('button', { name: 'Accept: Rule d2' }));
    await waitFor(() => expect(posts()).toEqual([['d2', 'accept']]));
    calls.length = 0;
    fireEvent.click(screen.getByLabelText('Select: Rule d1'));
    fireEvent.click(screen.getByLabelText('Select: Rule d3'));
    const bar = screen.getByRole('region', { name: 'Selected rules' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Accept 2' }));
    await waitFor(() => expect(posts()).toEqual([['d1', 'accept'], ['d3', 'accept']]));
    calls.length = 0;
    fireEvent.click(screen.getByLabelText('Select all in Design & UX'));
    fireEvent.click(within(screen.getByRole('region', { name: 'Selected rules' })).getByRole('button', { name: 'Reject…' }));
    expect(posts()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Reject 4' }));
    // A combined rule's originals are rejected with it.
    await waitFor(() => expect(posts().sort()).toEqual([['comb', 'reject'], ['d1', 'reject'], ['d2', 'reject'], ['d3', 'reject'], ['m1', 'reject']]));
  });

  it('a combined rule is one row and shows as just a rule: no mention of what it combines', async () => {
    setup({
      pending: [
        c('combo', 'workstyle', { text: 'Audit, fix everything, then verify', combines: ['a', 'b'] }),
        c('a', 'workstyle', { text: 'After a change: audit, fix, verify', relatedTo: 'combo' }),
        c('b', 'workstyle', { text: 'When an audit finds issues, fix them all', relatedTo: 'combo' }),
      ],
    });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(rows('Work style')).toEqual(['Audit, fix everything, then verify']);
    expect(screen.queryByText(/Combined from|suggestions it combines/)).toBeNull();
    expect(screen.queryByText('After a change: audit, fix, verify')).toBeNull();
  });

  it("rejecting a combined rule from its detail rejects its originals too, like the list's reject", async () => {
    setup({
      pending: [
        c('combo', 'workstyle', { text: 'Audit, fix everything, then verify', combines: ['a', 'b'] }),
        c('a', 'workstyle', { text: 'After a change: audit, fix, verify', relatedTo: 'combo' }),
        c('b', 'workstyle', { text: 'When an audit finds issues, fix them all', relatedTo: 'combo' }),
      ],
    });
    await screen.findByRole('region', { name: 'Inbox items' });
    fireEvent.click(within(detail()).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(posts()).toEqual([['combo', 'reject'], ['a', 'reject'], ['b', 'reject']]));
  });

  it("rejecting an older same-habit group's lead from the list leaves its members to review on their own", async () => {
    setup({ pending: [c('anchor', 'workstyle', { text: 'Audit, fix, verify' }), c('m1', 'workstyle', { text: 'Fix them all', relatedTo: 'anchor' })] });
    await screen.findByRole('region', { name: 'Inbox items' });
    fireEvent.click(screen.getByRole('button', { name: 'Reject: Audit, fix, verify' }));
    await waitFor(() => expect(posts()).toEqual([['anchor', 'reject']]));
  });

  it('an older same-habit group is reviewed together in the detail', async () => {
    setup({ pending: [c('anchor', 'workstyle', { text: 'Audit, fix, verify', type: 'procedure' }), c('m1', 'workstyle', { text: 'Fix them all', relatedTo: 'anchor' })] });
    await screen.findByRole('region', { name: 'Inbox items' });
    const group = within(detail()).getByRole('region', { name: 'These look like the same habit' });
    fireEvent.click(within(group).getAllByRole('button', { name: 'Keep only this' })[1]);
    await waitFor(() => expect(posts()).toEqual([['m1', 'accept'], ['anchor', 'reject']]));
  });

  it('a contradiction has no plain Accept: replace the old rule or keep both', async () => {
    setup({ pending: [c('clash', 'workstyle', { text: 'Push straight to main', conflictsRule: rule('r1', 'Never push without approval') })] });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(within(list()).getByText('Contradicts: Never push without approval')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept: Push straight to main' })).toBeNull();
    const card = within(detail()).getByRole('article');
    expect(within(card).queryByRole('button', { name: 'Accept' })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Replace that rule' }));
    await waitFor(() => expect(calls.find((x) => x.url === '/api/candidates/clash')?.body).toEqual({ kind: 'accept', resolve: 'replace' }));
  });

  it('covered suggestions: open when nothing else is left, merge one from its detail or all at once', async () => {
    setup({ pending: [c('dup1', 'workstyle', { text: 'Work on local main', similar: rule('r2', 'Work on local main without branches') }), c('dup2', 'workstyle', { text: 'Do not commit unless asked', similar: rule('r3', 'Keep changes uncommitted') })] });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(rows('Already covered')).toEqual(['Work on local main', 'Do not commit unless asked']);
    fireEvent.click(within(detail()).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: '/api/candidates/dup1', body: { kind: 'attach', ruleId: 'r2' } }));
    calls.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Merge all 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Merge 2 suggestions' }));
    await waitFor(() => expect(calls.filter((x) => x.method === 'POST').map((x) => [x.url, x.body])).toEqual([
      ['/api/candidates/dup1', { kind: 'attach', ruleId: 'r2' }],
      ['/api/candidates/dup2', { kind: 'attach', ruleId: 'r3' }],
    ]));
  });

  it('asks only for the rules and suggested playbooks: no runs, no drafts', async () => {
    setup({ pending: [c('n1', 'release')] });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(calls.map((x) => x.url.split('?')[0])).toEqual(expect.arrayContaining(['/api/candidates', '/api/playbook-suggestions']));
    expect(calls.some((x) => x.url.startsWith('/api/runs'))).toBe(false);
  });

  it('on a narrow window the detail takes the screen and Back returns to the list', async () => {
    setup({ pending: [c('d1', 'design')] });
    await screen.findByRole('region', { name: 'Inbox items' });
    const split = list().parentElement!;
    expect(split.className).not.toContain('detail-open');
    fireEvent.click(within(list()).getByRole('button', { name: 'Rule d1' }));
    expect(split.className).toContain('detail-open');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Back to the list' }));
    expect(split.className).not.toContain('detail-open');
  });

  it('the panel closes for a full-width list (Esc too), and selecting a row opens it again', async () => {
    localStorage.removeItem('jlm-inbox-pane');
    setup({ pending: [c('d1', 'design'), c('d2', 'design')] });
    await screen.findByRole('region', { name: 'Inbox items' });
    const split = list().parentElement!;
    fireEvent.click(within(detail()).getByRole('button', { name: 'Close the panel' }));
    expect(split.className).toContain('pane-closed');
    fireEvent.click(within(list()).getByRole('button', { name: 'Rule d2' }));
    expect(split.className).not.toContain('pane-closed');
    expect(within(detail()).getByTestId('rule-text').textContent).toBe('Rule d2');
    fireEvent.keyDown(within(list()).getByRole('button', { name: 'Rule d2' }), { key: 'Escape' });
    expect(split.className).toContain('pane-closed');
    localStorage.removeItem('jlm-inbox-pane');
  });

  it('nothing to do: all caught up, no list', async () => {
    setup();
    expect(await screen.findByText("You're all caught up")).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Inbox items' })).toBeNull();
  });
});

describe('Inbox: rules your agents do not follow, and rules gone stale', () => {
  const r = (id: string, o: object = {}) => ({ id, domain: 'testing-mobile', type: 'rule', scope: 'global', text: `Rule ${id}`, evidenceIds: ['e1'], confidence: 0.9, updatedAt: 'x', ...o });
  const setup = (o: { notFollowed?: object[]; stale?: object[]; rules?: object[]; refreshStatus?: () => void } = {}) => {
    responses['/api/candidates'] = { pending: [], waiting: [], conflicts: [] };
    responses['/api/playbook-suggestions'] = [];
    responses['/api/rule-health'] = { notFollowed: o.notFollowed ?? [], stale: o.stale ?? [], rules: o.rules ?? [] };
    responses['/api/evidence/e9'] = { id: 'e9', kind: 'prompt', text: 'test it in the simulator first!!', project: '/w/app', ts: '2026-11-24T10:00:00Z', ref: 'r' };
    render(<Inbox status={null} refreshStatus={o.refreshStatus ?? (() => {})} />);
  };
  const list = () => screen.getByRole('region', { name: 'Inbox items' });
  const detail = () => screen.getByRole('complementary', { name: 'Selected item' });
  const nf = { ruleId: 'r1', sessions: 3, appliedAt: '2026-11-20T10:00:00Z', since: '2026-11-20T10:00:00Z', lastSaidAt: '2026-11-24T10:00:00Z', evidenceIds: ['e9'] };
  const sent = (method: string, url: string) => calls.find((x) => x.method === method && x.url === url);

  it('lists a rule not followed after contradictions, with why, its quotes and the suggested wording, and counts it as a decision', async () => {
    setup({ notFollowed: [{ ...nf, stronger: 'Before any device install, run the whole flow in the simulator.' }], rules: [r('r1', { scope: 'has:ios' })] });
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(within(list()).getAllByRole('region').map((x) => x.getAttribute('aria-label'))).toEqual(['Not followed']);
    expect(within(list()).getByText(/Said again in 3 sessions/)).toBeTruthy();
    expect(screen.getByText('1 decision')).toBeTruthy();
    expect(within(detail()).getByText(/You said this again in 3 sessions since it reached your agents on/)).toBeTruthy();
    expect(within(detail()).getByText('iOS projects')).toBeTruthy();
    expect(within(detail()).getByRole('group', { name: 'Suggested wording' }).textContent).toContain('Before any device install');
    expect(await within(detail()).findByText('test it in the simulator first!!')).toBeTruthy();
  });

  it('each answer calls the service: wording, red line, edit, keep watching; each one recounts what is not applied', async () => {
    const refreshStatus = vi.fn();
    setup({ notFollowed: [{ ...nf, stronger: 'Firmer rule' }], rules: [r('r1')], refreshStatus });
    fireEvent.click(await within(await screen.findByRole('complementary', { name: 'Selected item' })).findByRole('button', { name: 'Use this wording' }));
    await waitFor(() => expect(sent('PUT', '/api/rules/r1')?.body).toEqual({ text: 'Firmer rule' }));
    await waitFor(() => expect(refreshStatus).toHaveBeenCalled());
    // Each answer reloads the card: wait for it to show the next one.
    fireEvent.click(await within(detail()).findByRole('button', { name: 'Make it a red line' }));
    await waitFor(() => expect(calls.filter((x) => x.method === 'PUT').map((x) => x.body)).toContainEqual({ type: 'redline' }));
    fireEvent.click(await within(detail()).findByRole('button', { name: 'Edit' }));
    fireEvent.change(within(detail()).getByLabelText('Rule text'), { target: { value: 'My own firmer rule' } });
    fireEvent.click(within(detail()).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.filter((x) => x.method === 'PUT').map((x) => x.body)).toContainEqual({ text: 'My own firmer rule' }));
    fireEvent.click(await within(detail()).findByRole('button', { name: 'Keep watching' }));
    await waitFor(() => expect(sent('POST', '/api/rules/r1/keep-watching')).toBeTruthy());
  });

  it('a red line has no "Make it a red line", and no suggestion means no "Use this wording"', async () => {
    setup({ notFollowed: [nf], rules: [r('r1', { type: 'redline' })] });
    await within(await screen.findByRole('complementary', { name: 'Selected item' })).findByRole('button', { name: 'Keep watching' });
    expect(within(detail()).queryByRole('button', { name: 'Make it a red line' })).toBeNull();
    expect(within(detail()).queryByRole('button', { name: 'Use this wording' })).toBeNull();
  });

  it('possibly stale is folded with its reason; Remove deletes, Keep keeps', async () => {
    setup({ stale: [{ ruleId: 'r2', reason: 'gone' }, { ruleId: 'r3', reason: 'quiet', lastWorkedAt: '2026-06-01T00:00:00Z' }], rules: [r('r2', { scope: 'project:/w/old' }), r('r3', { scope: 'has:android' })] });
    await screen.findByRole('region', { name: 'Inbox items' });
    const group = within(list()).getByRole('region', { name: 'Possibly stale' });
    expect(within(group).queryAllByRole('listitem')).toHaveLength(0);
    fireEvent.click(within(group).getByRole('button', { name: /Possibly stale/ }));
    expect(within(group).getByText('Project folder is gone')).toBeTruthy();
    expect(within(group).getByText(/No work there since/)).toBeTruthy();
    fireEvent.click(within(group).getByRole('button', { name: 'Rule r3' }));
    fireEvent.click(within(detail()).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(sent('POST', '/api/rules/r3/keep')).toBeTruthy());
    fireEvent.click(within(group).getByRole('button', { name: 'Rule r2' }));
    expect(within(detail()).getByText(/won't be suggested again/)).toBeTruthy();
    fireEvent.click(within(detail()).getByRole('button', { name: 'Remove rule' }));
    await waitFor(() => expect(sent('POST', '/api/rules/r2/delete')).toBeTruthy());
  });

  it('a flag for a rule deleted since is left out', async () => {
    setup({ notFollowed: [{ ...nf, ruleId: 'gone' }] });
    expect(await screen.findByText("You're all caught up")).toBeTruthy();
  });

  it('never reads the playbooks: rule health brings the rules it flags', async () => {
    setup();
    expect(await screen.findByText("You're all caught up")).toBeTruthy();
    expect(calls.some((x) => x.url === '/api/rule-health')).toBe(true);
    expect(calls.some((x) => x.url === '/api/playbooks')).toBe(false);
  });
});
