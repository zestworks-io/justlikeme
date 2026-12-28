import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { SaveFiles } from '../src/api';
import { Playbooks } from '../src/pages/Playbooks';
import { Apply } from '../src/pages/Apply';
import { PlaybookSuggestion } from '../src/components/PlaybookSuggestion';
import { playbookList, playbookTitle, setPlaybooks } from '../src/types';
import { calls, choose, responses, useHarness } from './harness';

useHarness();
afterEach(() => setPlaybooks([]));

const pb = (domain: string, title: string, o: Partial<{ core: boolean; rules: unknown[]; when: string; covers: string }> = {}) => ({
  domain, id: domain, title, covers: o.covers ?? '', when: o.when ?? '', core: !!o.core, builtin: false, ownTitle: true, markdown: '', rules: o.rules ?? [],
});
const rule = (id: string, domain: string, text: string) => ({ id, domain, type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.9, updatedAt: 'x' });

describe('playbook names', () => {
  it('a built-in shows its translation unless renamed; the user\'s own shows its name', () => {
    expect(playbookTitle('design')).toBe('Design & UX');
    setPlaybooks([
      { id: 'design', title: 'UX', ownTitle: true },
      { id: 'review', title: 'Review & audit', ownTitle: false },
      { id: 'desktop-apps', title: 'Desktop apps', ownTitle: true },
    ]);
    expect(playbookTitle('design')).toBe('UX');
    expect(playbookTitle('review')).toBe('Review & audit');
    expect(playbookTitle('desktop-apps')).toBe('Desktop apps');
    expect(playbookTitle('gone')).toBe('gone');
    expect(playbookList().map((p) => p.id)).toEqual(['design', 'review', 'desktop-apps']);
  });
});

describe('Playbooks page: your own playbooks', () => {
  it('adds a playbook and opens it', async () => {
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style', { core: true })];
    responses['POST /api/playbooks'] = { id: 'desktop-apps', title: 'Desktop apps' };
    const refresh = vi.fn();
    render(<Playbooks refreshStatus={refresh} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New playbook' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Desktop apps' } });
    fireEvent.change(screen.getByLabelText('What belongs here'), { target: { value: 'packaging desktop apps' } });
    fireEvent.change(screen.getByLabelText('Agents use it when'), { target: { value: 'building desktop apps' } });
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style', { core: true }), pb('desktop-apps', 'Desktop apps', { when: 'building desktop apps' })];
    setPlaybooks([{ id: 'workstyle', title: 'Work style', ownTitle: false }, { id: 'desktop-apps', title: 'Desktop apps', ownTitle: true }]);
    fireEvent.click(screen.getByRole('button', { name: 'Add playbook' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/playbooks'))?.body).toEqual({ title: 'Desktop apps', covers: 'packaging desktop apps', when: 'building desktop apps' }));
    expect(await screen.findByText('building desktop apps')).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it('a core playbook can be renamed but not deleted', async () => {
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style', { core: true, rules: [rule('r1', 'workstyle', 'Plan before building')] })];
    render(<Playbooks />);
    fireEvent.click(await screen.findByRole('button', { name: /^Work style \d/ }));
    // No delete in the header; the Always kept tag says why.
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull();
    expect(screen.getByText('Always kept').getAttribute('title')).toMatch(/Rules from deleted playbooks move here/);
    fireEvent.click(screen.getByRole('button', { name: 'Edit playbook' }));
    expect(screen.getByText(/can be renamed but not deleted/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'How I work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/playbooks/workstyle'))?.body).toMatchObject({ title: 'How I work' }));
  });

  it('deleting asks where its rules go', async () => {
    setPlaybooks([{ id: 'design', title: 'Design & UX', ownTitle: false }, { id: 'review', title: 'Review & audit', ownTitle: false }, { id: 'workstyle', title: 'Work style', ownTitle: false }]);
    responses['GET /api/playbooks'] = [pb('design', 'Design & UX', { rules: [rule('d1', 'design', 'Keep screens consistent')] }), pb('review', 'Review & audit'), pb('workstyle', 'Work style', { core: true })];
    render(<Playbooks />);
    fireEvent.click(await screen.findByRole('button', { name: /^Design & UX \d/ }));
    expect(screen.getByText('Keep screens consistent')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
    // Asked above the rules, which stay in view.
    expect(screen.getByText('Delete Design & UX?')).toBeTruthy();
    expect(screen.getByText('Keep screens consistent')).toBeTruthy();
    const to = screen.getByLabelText('Move its rules and suggestions to');
    expect(to.textContent).toBe(playbookTitle('workstyle'));
    choose(to, playbookTitle('review'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete playbook' }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/api/playbooks/design/delete'))?.body).toEqual({ moveTo: 'review' }));
  });

  it('shows what the playbook holds and when agents use it, editable from Edit playbook', async () => {
    responses['GET /api/playbooks'] = [pb('design', 'Design & UX', { covers: 'design standards across products', when: 'making design decisions' })];
    render(<Playbooks />);
    fireEvent.click(await screen.findByRole('button', { name: /^Design & UX \d/ }));
    expect(screen.getByText('design standards across products')).toBeTruthy();
    expect(screen.getByText('making design decisions')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit playbook' }));
    expect((screen.getByLabelText('What belongs here') as HTMLTextAreaElement).value).toBe('design standards across products');
    // Only the description changed: the name is not sent, so a built-in keeps following the app's language.
    fireEvent.change(screen.getByLabelText('Agents use it when'), { target: { value: 'making UX decisions' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/playbooks/design'))?.body).toEqual({ covers: 'design standards across products', when: 'making UX decisions' }));
  });

  it('a playbook that is gone after a reload falls back to All instead of a blank page', async () => {
    responses['GET /api/playbooks'] = [pb('design', 'Design & UX', { rules: [rule('d1', 'design', 'Keep screens consistent')] }), pb('workstyle', 'Work style', { core: true, rules: [rule('w1', 'workstyle', 'Plan first')] })];
    render(<Playbooks />);
    fireEvent.click(await screen.findByRole('button', { name: /^Design & UX \d/ }));
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style', { core: true, rules: [rule('w1', 'workstyle', 'Plan first')] })];
    // Any save reloads the list; here the rule's own delete.
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete this rule?' })).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Plan first')).toBeTruthy();
    expect(within(screen.getByRole('navigation', { name: 'Playbooks' })).getByRole('button', { name: /^All/ }).getAttribute('aria-current')).toBe('true');
  });

  it("a rule's quotes open in the drawer under its wording", async () => {
    responses['GET /api/playbooks'] = [pb('design', 'Design & UX', { rules: [{ ...rule('d1', 'design', 'Keep screens consistent'), evidenceIds: ['e1'] }] })];
    responses['/api/evidence/e1'] = { id: 'e1', kind: 'prompt', text: 'make them match', project: '/p/app', ts: '2026-11-20', ref: '' };
    render(<Playbooks />);
    fireEvent.click(await screen.findByRole('button', { name: '1 quote' }));
    const drawer = screen.getByRole('dialog', { name: 'Where this came from' });
    expect(within(drawer).getByText('Keep screens consistent')).toBeTruthy();
    expect(await within(drawer).findByText('make them match')).toBeTruthy();
  });

  it('the Apply button says how many rules wait, for screen readers too', async () => {
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style')];
    render(<Playbooks waiting={{ n: 2, words: '2 rules' }} />);
    expect(await screen.findByRole('button', { name: /^Apply to agents.*2 rules not applied yet$/ })).toBeTruthy();
  });

  it('marks each rule not applied yet, with the agents it goes to', async () => {
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style', { core: true, rules: [rule('r1', 'workstyle', 'Plan before building'), rule('r2', 'workstyle', 'Ask before pushing')] })];
    responses['GET /api/apply/rules'] = { going: [{ rule: rule('r1', 'workstyle', 'Plan before building'), change: 'more', agents: ['copilot', 'claude'] }], removing: [], held: [] };
    render(<Playbooks waiting={{ n: 1, words: '1 rule' }} />);
    const row = (await screen.findByText('Plan before building')).closest('li')!;
    const pill = await within(row).findByText('Not applied yet');
    expect(pill.getAttribute('title')).toBe('Goes to GitHub Copilot, Claude Code on the next apply.');
    expect(within(screen.getByText('Ask before pushing').closest('li')!).queryByText('Not applied yet')).toBeNull();
  });

  it('asks again where rules go after an edit here, though as many wait as before', async () => {
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style', { core: true, rules: [rule('r1', 'workstyle', 'Plan before building')] })];
    responses['GET /api/apply/rules'] = { going: [{ rule: rule('r1', 'workstyle', 'Plan before building'), change: 'new', agents: ['claude', 'codex'] }], removing: [], held: [] };
    render(<Playbooks waiting={{ n: 1, words: '1 rule' }} />);
    expect((await screen.findByText('Not applied yet')).getAttribute('title')).toContain('Codex');
    responses['GET /api/apply/rules'] = { going: [{ rule: rule('r1', 'workstyle', 'Plan first'), change: 'new', agents: ['claude'] }], removing: [], held: [] };
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Rule text'), { target: { value: 'Plan first' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText('Not applied yet').getAttribute('title')).not.toContain('Codex'));
  });

  it('deleting a playbook with only pending suggestions still asks where they go', async () => {
    setPlaybooks([{ id: 'design', title: 'Design & UX', ownTitle: false }, { id: 'workstyle', title: 'Work style', ownTitle: false }]);
    responses['GET /api/playbooks'] = [pb('design', 'Design & UX'), pb('workstyle', 'Work style', { core: true })];
    render(<Playbooks />);
    fireEvent.click(await screen.findByRole('button', { name: /^Design & UX \d/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
    expect(screen.getByLabelText('Move its rules and suggestions to')).toBeTruthy();
  });
});

describe('PlaybookSuggestion', () => {
  const s = {
    id: 's1', title: 'Desktop apps', covers: 'Building and running desktop apps', when: 'building or packaging desktop apps',
    items: [
      { kind: 'candidate' as const, id: 'c1', text: 'Sign desktop builds', domain: 'workstyle' },
      { kind: 'rule' as const, id: 'r1', text: 'Kill the sidecar on quit', domain: 'review' },
    ],
  };

  it('shows the theme and its rules, and creates it under a new name', async () => {
    const changed = vi.fn(async () => {});
    render(<PlaybookSuggestion s={s} onChanged={changed} />);
    expect(screen.getByText(/2 rules from Work style, Review & audit share this theme/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show the rules' }));
    expect(screen.getByText('Sign desktop builds')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Mac apps' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create playbook' }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/api/playbook-suggestions/s1'))?.body).toEqual({ kind: 'accept', title: 'Mac apps' }));
    expect(changed).toHaveBeenCalled();
  });

  it('No thanks turns it down', async () => {
    render(<PlaybookSuggestion s={s} onChanged={async () => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/api/playbook-suggestions/s1'))?.body).toEqual({ kind: 'reject' }));
  });
});

describe('Onboarding: Your playbooks', () => {
  it('ticks what fits, saves the choices, then finishes', async () => {
    const { StartingPlaybooks } = await import('../src/components/StartingPlaybooks');
    responses['/api/playbooks/starting'] = {
      suggestions: [{ id: 's1', title: 'Desktop apps', covers: 'x', when: 'building desktop apps', items: [{ kind: 'candidate', id: 'c1', text: 'Sign desktop builds', domain: 'workstyle' }] }],
      playbooks: [
        { id: 'voice', title: 'Writing & docs', core: false, builtin: true, count: 4, projects: null },
        { id: 'workstyle', title: 'Work style', core: true, builtin: true, count: 2, projects: null },
        { id: 'design', title: 'Design & UX', core: false, builtin: true, count: 0, projects: 0 },
        { id: 'ai', title: 'AI features', core: false, builtin: true, count: 3, projects: 1 },
      ],
    };
    const done = vi.fn();
    render(<StartingPlaybooks onDone={done} />);
    expect(await screen.findByDisplayValue('Desktop apps')).toBeTruthy();
    expect(screen.getByText('3 rules and suggestions found')).toBeTruthy();
    // Work style is always kept, so it is not asked about.
    expect(screen.queryByRole('checkbox', { name: /^Work style/ })).toBeNull();
    // Writing & docs is a built-in like any other now: kept because something was filed in it.
    expect((screen.getByRole('checkbox', { name: /Writing & docs/ }) as HTMLInputElement).checked).toBe(true);
    // Nothing filed and no project points to it: starts unticked. What has rules starts ticked.
    expect((screen.getByRole('checkbox', { name: /Design & UX/ }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('checkbox', { name: /AI features/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /AI features/ }));
    expect(screen.getByText(/they move to Work style/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Mac apps' } });
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    const posts = calls.filter((c) => c.method === 'POST').map((c) => [c.url.replace(/^.*\/api/, '/api'), c.body]);
    expect(posts).toEqual([
      ['/api/playbook-suggestions/s1', { kind: 'accept', title: 'Mac apps' }],
      ['/api/playbooks/design/delete', { moveTo: 'workstyle' }],
      ['/api/playbooks/ai/delete', { moveTo: 'workstyle' }],
      ['/api/playbooks/starting', {}],
    ]);
  });
  it('after a failure part-way, Finish again sends only what was not saved', async () => {
    const { StartingPlaybooks } = await import('../src/components/StartingPlaybooks');
    responses['/api/playbooks/starting'] = {
      suggestions: [{ id: 's1', title: 'Desktop apps', covers: 'x', when: '', items: [{ kind: 'candidate', id: 'c1', text: 'Sign builds', domain: 'workstyle' }] }],
      playbooks: [{ id: 'design', title: 'Design & UX', core: false, builtin: true, count: 0, projects: null }],
    };
    responses['POST /api/playbooks/design/delete'] = { __status: 500, error: 'disk full' };
    const done = vi.fn(async () => {});
    render(<StartingPlaybooks onDone={done} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    expect((await screen.findByRole('status')).textContent).toBe('disk full');
    // What was saved can't be changed any more.
    expect((screen.getByRole('checkbox', { name: 'Keep Desktop apps' }) as HTMLInputElement).disabled).toBe(true);
    delete responses['POST /api/playbooks/design/delete'];
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    const posts = calls.filter((c) => c.method === 'POST').map((c) => c.url.replace(/^.*\/api/, '/api'));
    expect(posts).toEqual(['/api/playbook-suggestions/s1', '/api/playbooks/design/delete', '/api/playbooks/design/delete', '/api/playbooks/starting']);
  });

  it('resumed after the choices were saved, it keeps every playbook still there (an empty one the user kept is not deleted)', async () => {
    const { StartingPlaybooks } = await import('../src/components/StartingPlaybooks');
    responses['/api/playbooks/starting'] = { chosen: true, suggestions: [], playbooks: [{ id: 'design', title: 'Design & UX', core: false, builtin: true, count: 0, projects: null }] };
    const done = vi.fn(async () => {});
    render(<StartingPlaybooks onDone={done} />);
    expect((await screen.findByRole('checkbox', { name: /Design & UX/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(calls.some((c) => c.url.endsWith('/delete'))).toBe(false);
  });

  it('a failure after saving shows here and Finish works again', async () => {
    const { StartingPlaybooks } = await import('../src/components/StartingPlaybooks');
    responses['/api/playbooks/starting'] = { suggestions: [], playbooks: [] };
    const done = vi.fn().mockRejectedValueOnce(new Error('could not finish setup')).mockResolvedValueOnce(undefined);
    render(<StartingPlaybooks onDone={done} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    expect((await screen.findByRole('status')).textContent).toBe('could not finish setup');
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(2));
  });
});

describe('Playbooks page: rule health', () => {
  it('a rule the agents do not follow, or gone stale, carries a pill saying why', async () => {
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style', { core: true, rules: [rule('r1', 'workstyle', 'Commit before starting'), rule('r2', 'workstyle', 'Old habit'), rule('r3', 'workstyle', 'Fine rule')] })];
    responses['/api/rule-health'] = { notFollowed: [{ ruleId: 'r1', sessions: 2, appliedAt: 'x', since: 'x', lastSaidAt: 'x', evidenceIds: [] }], stale: [{ ruleId: 'r2', reason: 'gone' }] };
    render(<Playbooks />);
    const row = async (text: string) => (await screen.findByText(text)).closest('li')!;
    expect(within(await row('Commit before starting')).getByText('Not followed').getAttribute('title')).toMatch(/again in 2 sessions/);
    expect(within(await row('Old habit')).getByText('Stale').getAttribute('title')).toMatch(/Remove or keep it in the Inbox/);
    expect(within(await row('Fine rule')).queryByText(/Not followed|Stale/)).toBeNull();
  });
});

describe('Apply page: a skill in the way', () => {
  const skip = (dir: string) => ({ target: `/Users/me/${dir}/skills/jlm-release`, kind: 'skill-link', before: null, after: '/s', error: 'not-managed', agent: 'claude' });
  it('Replace puts ours in its place, one or all, and says how to bring the old one back', async () => {
    responses['/api/apply/plan'] = [skip('.claude'), skip('.agents')];
    responses['/api/applies'] = [];
    responses['POST /api/apply/replace'] = { applyId: 'a1', failed: [] };
    render(<Apply />);
    fireEvent.click(await screen.findByRole('button', { name: 'Replace ~/.agents/skills/jlm-release' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/^Replaced\. To bring the old one back/);
    fireEvent.click(await screen.findByRole('button', { name: 'Replace all 2 skipped skills' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST').map((c) => [c.url, c.body])).toEqual([
      ['/api/apply/replace', { targets: ['/Users/me/.agents/skills/jlm-release'] }],
      ['/api/apply/replace', { targets: ['/Users/me/.claude/skills/jlm-release', '/Users/me/.agents/skills/jlm-release'] }],
    ]));
  });

  it('many skipped skills fold into one line, each still replaced on its own', async () => {
    responses['/api/apply/plan'] = [skip('.claude'), skip('.agents'), skip('.gemini')];
    responses['/api/applies'] = [];
    render(<Apply />);
    const fold = (await screen.findByText('3 skills skipped')).closest('details')!;
    expect(fold.open).toBe(false);
    expect(within(fold).getAllByRole('button', { name: /^Replace /, hidden: true })).toHaveLength(3);
  });

  it('a rule file of the user\'s own has no Replace', async () => {
    responses['/api/apply/plan'] = [{ target: '/w/app/.cursor/rules/justlikeme.mdc', kind: 'project-file', before: 'x', after: 'x', error: 'not-managed', agent: 'cursor' }];
    responses['/api/applies'] = [];
    render(<Apply />);
    expect(await screen.findByText(/a file with this name exists and was not made by JustLikeMe/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Replace/ })).toBeNull();
  });

  it('a project with no sessions is not called damaged', async () => {
    responses['/api/apply/plan'] = [{ target: '/w/app/CLAUDE.local.md', kind: 'block', before: null, after: '', error: 'unknown-project', agent: 'claude' }];
    responses['/api/applies'] = [];
    render(<Apply />);
    expect(await screen.findByText(/has seen no session in this project/)).toBeTruthy();
  });
});

describe('Apply page: undoing an apply', () => {
  it('asks first, then undoes; an undone apply says so and offers nothing', async () => {
    responses['GET /api/apply/plan'] = [];
    responses['GET /api/applies'] = [
      { applyId: 'a2', at: '2026-12-08T10:00:00Z', entries: 3, failed: 0, added: 2, removed: 1 },
      { applyId: 'a1', at: '2026-12-07T10:00:00Z', entries: 23, failed: 0, added: 0, removed: 0, undoneAt: '2026-12-07T11:00:00Z' },
    ];
    render(<Apply />);
    expect(await screen.findByText('Undone')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Put in 2 rules · Took out 1 rule/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /No rule changed/ })).toBeTruthy();
    const undos = screen.getAllByRole('button', { name: 'Undo' });
    expect(undos).toHaveLength(1);
    fireEvent.click(undos[0]);
    expect(screen.getByRole('group', { name: 'Undo this apply?' }).textContent).toMatch(/Put 3 files back as they were before it\?/);
    expect(calls.some((c) => c.url.endsWith('/undo'))).toBe(false);
    fireEvent.click(within(screen.getByRole('group', { name: 'Undo this apply?' })).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/apply/a2/undo')).toBe(true));
  });

  it('a row opens to what an earlier apply put in and took out, asked once', async () => {
    responses['GET /api/apply/plan'] = [];
    responses['GET /api/applies'] = [{ applyId: 'a1', at: '2026-12-07T10:00:00Z', entries: 2, failed: 0, added: 1, removed: 1 }];
    responses['GET /api/applies/a1/rules'] = {
      added: [{ text: 'Plan before building', rule: rule('r1', 'workstyle', 'Plan before building'), agents: ['copilot', 'claude'] }],
      removed: [{ text: 'Old wording', agents: ['claude'] }],
      files: 2,
    };
    render(<Apply />);
    const row = await screen.findByRole('button', { expanded: false });
    fireEvent.click(row);
    expect(await screen.findByText('Plan before building')).toBeTruthy();
    expect(screen.getByText(/^Put in/, { selector: '.applied-head' }).textContent).toContain('1');
    expect(screen.getByText(/Work style · Claude Code, GitHub Copilot/)).toBeTruthy();
    expect(screen.getByText('Old wording')).toBeTruthy();
    expect(screen.getByText(/^Taken out/, { selector: '.applied-head' })).toBeTruthy();
    fireEvent.click(row);
    expect(screen.queryByText('Plan before building')).toBeNull();
    fireEvent.click(row);
    expect(screen.getByText('Plan before building')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/applies/a1/rules')).toHaveLength(1);
  });

  it('lists the newest applies first, and more when asked', async () => {
    responses['GET /api/apply/plan'] = [];
    responses['GET /api/applies'] = Array.from({ length: 31 }, (_, i) => ({ applyId: `a${i}`, at: '2026-12-07T10:00:00Z', entries: i + 1, failed: 0, added: 1, removed: 0 }));
    render(<Apply />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show 20 more' }));
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(28);
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(31);
    expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
  });

  it('says which files an undo left, and why', async () => {
    responses['GET /api/apply/plan'] = [];
    responses['GET /api/applies'] = [{ applyId: 'a1', at: '2026-12-07T10:00:00Z', entries: 2, failed: 0, added: 1, removed: 1 }];
    responses['POST /api/apply/a1/undo'] = { ok: true, skipped: ['/Users/me/.claude/CLAUDE.md'] };
    render(<Apply />);
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Undo this apply?' })).getByRole('button', { name: 'Undo' }));
    expect((await screen.findByText(/Undone, except/)).textContent).toMatch(/~\/\.claude\/CLAUDE\.md: a later apply wrote them again/);
  });
});

describe('a playbook as a file', () => {
  const saved = vi.fn(async (_name: string, _text: string) => true);
  afterEach(() => {
    delete window.__JLM__;
    saved.mockClear();
  });
  const TEXT = 'jlm-playbook: 1';
  const pick = (...names: string[]) =>
    fireEvent.change(screen.getByLabelText('Playbook files'), { target: { files: (names.length ? names : ['release.md']).map((name) => new File([name === 'notes.md' ? 'my notes' : TEXT], name)) } });
  const found = (o: object = {}) => ({
    title: 'Release', covers: '', when: '', into: { id: 'release', title: 'Release' }, ids: [], skipped: [{ text: 'Thank users', why: 'have' }, { text: 'Tag by hand', why: 'project', project: 'acme/shop' }],
    add: [{ type: 'redline', scope: 'global', text: 'Never bump the version' }], ...o,
  });
  const posts = () => calls.filter((c) => c.url === '/api/playbooks/import').map((c) => c.body);

  it('export says what is left out and what to check, then saves the file', async () => {
    window.__JLM__ = { port: 1, token: 't', desktop: true, saveFile: saved } as unknown as typeof window.__JLM__;
    responses['GET /api/playbooks'] = [pb('release', 'Release', { rules: [rule('r1', 'release', 'Thank users')] })];
    responses['GET /api/playbooks/release/export'] = {
      fileName: 'release.md', markdown: '# Release', count: 1, left: [{ text: 'Only here', project: 'private-thing' }], check: [{ text: 'Look in ~/notes', why: 'folder' }],
    };
    render(<Playbooks target="release" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Export…' }));
    const box = screen.getByRole('dialog', { name: 'Export playbook' });
    expect(await within(box).findByText(/^1 rule in a text file/)).toBeTruthy();
    expect(within(box).getByText('Only here').textContent).toContain('private-thing');
    expect(within(box).getByText('Look in ~/notes').textContent).toContain('names a folder on this computer');
    // Cancelling the save dialog keeps the panel; saving closes it.
    saved.mockResolvedValueOnce(false);
    fireEvent.click(within(box).getByRole('button', { name: 'Save file' }));
    await waitFor(() => expect(saved).toHaveBeenCalledWith('release.md', '# Release'));
    expect(screen.getByRole('dialog', { name: 'Export playbook' })).toBeTruthy();
    await waitFor(() => expect((within(box).getByRole('button', { name: 'Save file' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(box).getByRole('button', { name: 'Save file' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Export playbook' })).toBeNull());
  });

  it('a rule deleted while the export is open is not in the file saved', async () => {
    window.__JLM__ = { port: 1, token: 't', desktop: true, saveFile: saved } as unknown as typeof window.__JLM__;
    const file = (texts: string[]) => ({ fileName: 'release.md', markdown: texts.join(), count: texts.length, left: [], check: texts.filter((x) => x.includes('~')).map((text) => ({ text, why: 'folder' })) });
    const keep = rule('r1', 'release', 'Thank users');
    responses['GET /api/playbooks'] = [pb('release', 'Release', { rules: [keep, rule('r2', 'release', 'Look in ~/notes')] })];
    responses['GET /api/playbooks/release/export'] = file(['Thank users', 'Look in ~/notes']);
    render(<Playbooks target="release" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Export…' }));
    const box = screen.getByRole('dialog', { name: 'Export playbook' });
    await within(box).findByText('Look in ~/notes');
    responses['GET /api/playbooks'] = [pb('release', 'Release', { rules: [keep] })];
    responses['GET /api/playbooks/release/export'] = file(['Thank users']);
    responses['POST /api/rules/r2/delete'] = { ok: true };
    const row = screen.getAllByText('Look in ~/notes').map((x) => x.closest('.rule-row')).find(Boolean) as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(row).getAllByRole('button', { name: /^Delete/ }).at(-1)!);
    await waitFor(() => expect(screen.queryByText('Look in ~/notes')).toBeNull());
    const save = within(box).getByRole('button', { name: 'Save file' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(saved).toHaveBeenCalledWith('release.md', 'Thank users'));
  });

  it('a playbook with no rules has nothing to export', async () => {
    responses['GET /api/playbooks'] = [pb('release', 'Release')];
    render(<Playbooks target="release" />);
    expect((await screen.findByRole('button', { name: 'Export…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('import shows what would be added and skipped, adds it to the playbook chosen, then opens the Inbox', async () => {
    setPlaybooks([{ id: 'release', title: 'Release', ownTitle: false }, { id: 'review', title: 'Review & audit', ownTitle: false }]);
    responses['GET /api/playbooks'] = [pb('release', 'Release'), pb('review', 'Review & audit')];
    responses['POST /api/playbooks/import'] = [found()];
    const open = vi.fn();
    render(<Playbooks onOpenInbox={open} />);
    await screen.findByRole('button', { name: 'Import playbook' });
    pick();
    expect(await screen.findByText('Never bump the version')).toBeTruthy();
    expect(screen.getByText('Thank users').textContent).toContain('You have it');
    expect(screen.getByText('Tag by hand').textContent).toContain('acme/shop is not on this computer');
    expect(posts()).toEqual([{ files: [{ text: TEXT, fileName: 'release.md' }], dryRun: true }]);
    choose(screen.getByLabelText('Add to'), 'Review & audit');
    responses['POST /api/playbooks/import'] = [found({ ids: ['i1'] })];
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 to Inbox' }));
    await waitFor(() => expect(open).toHaveBeenCalledWith('i1'));
    expect(posts()[1]).toEqual({ files: [{ text: TEXT, fileName: 'release.md', into: 'review' }] });
  });

  it('a playbook you do not have is created, with its descriptions shown first', async () => {
    responses['GET /api/playbooks'] = [pb('workstyle', 'Work style', { core: true })];
    responses['POST /api/playbooks/import'] = [found({ title: 'Desktop apps', into: null, when: 'building desktop apps' })];
    render(<Playbooks />);
    await screen.findByRole('button', { name: 'Import playbook' });
    pick('desktop-apps.md');
    expect((await screen.findByLabelText('Add to')).textContent).toBe('New playbook: Desktop apps');
    expect(screen.getByText('building desktop apps')).toBeTruthy();
  });

  it('a file with nothing new, or that is no playbook, says so and offers no add', async () => {
    responses['GET /api/playbooks'] = [pb('release', 'Release')];
    responses['POST /api/playbooks/import'] = [found({ add: [] })];
    render(<Playbooks />);
    await screen.findByRole('button', { name: 'Import playbook' });
    pick();
    expect(await screen.findByText('Nothing new for you in release.md.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /to Inbox$/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    responses['POST /api/playbooks/import'] = [{ error: 'not a playbook file' }];
    pick('notes.md');
    expect((await screen.findByRole('alert')).textContent).toBe('notes.md: not a playbook file');
    expect(screen.queryByText(/Nothing becomes a rule/)).toBeNull();
    // No playbook in the side list is marked as the open one.
    expect(within(screen.getByRole('navigation', { name: 'Playbooks' })).queryByRole('button', { current: true })).toBeNull();
  });

  it('several files are shown one by one: a wrong one stops no other, and all new rules are added together', async () => {
    setPlaybooks([{ id: 'release', title: 'Release', ownTitle: false }, { id: 'review', title: 'Review & audit', ownTitle: false }]);
    responses['GET /api/playbooks'] = [pb('release', 'Release'), pb('review', 'Review & audit')];
    responses['POST /api/playbooks/import'] = [
      found(),
      { error: 'not a playbook file' },
      found({ title: 'Desktop apps', into: null, add: [{ type: 'rule', scope: 'global', text: 'Sign builds' }], skipped: [{ text: 'Never bump the version', why: 'file' }] }),
    ];
    const open = vi.fn();
    render(<Playbooks onOpenInbox={open} />);
    await screen.findByRole('button', { name: 'Import playbook' });
    pick('release.md', 'notes.md', 'desktop-apps.md');
    expect(await screen.findByRole('heading', { name: 'Import 3 files' })).toBeTruthy();
    const part = (name: string) => within(screen.getByRole('region', { name }));
    expect((await screen.findByRole('alert')).textContent).toBe('not a playbook file');
    expect(part('notes.md').getByRole('alert')).toBeTruthy();
    expect(part('desktop-apps.md').getByText('Never bump the version').textContent).toContain('In another of these files');
    expect(part('desktop-apps.md').getByLabelText('Add to').textContent).toBe('New playbook: Desktop apps');
    choose(part('release.md').getByLabelText('Add to'), 'Review & audit');
    // The wrong file's text is not sent.
    expect(posts()[0]).toEqual({ files: [{ text: TEXT, fileName: 'release.md' }, { text: '', fileName: 'notes.md' }, { text: TEXT, fileName: 'desktop-apps.md' }], dryRun: true });
    responses['POST /api/playbooks/import'] = [found({ ids: ['i1'] }), found({ ids: ['i2'] })];
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 to Inbox' }));
    await waitFor(() => expect(open).toHaveBeenCalledWith('i1'));
    expect(posts()[1]).toEqual({ files: [{ text: TEXT, fileName: 'release.md', into: 'review' }, { text: TEXT, fileName: 'desktop-apps.md' }] });
  });

  describe('all of them', () => {
    const file = (id: string, o: object = {}) => ({ id, fileName: `${id}.md`, markdown: `# ${id}`, count: 1, left: [], check: [], ...o });
    const files = vi.fn<SaveFiles>(async () => ({ status: 'saved' }));
    afterEach(() => files.mockReset());
    const openBox = async () => {
      responses['GET /api/playbooks'] = [pb('release', 'Release', { rules: [rule('r1', 'release', 'Thank users')] }), pb('review', 'Review & audit', { rules: [rule('r2', 'review', 'Only here')] })];
      responses['GET /api/playbooks/export'] = [
        file('release', { check: [{ text: 'Look in ~/notes', why: 'folder' }] }),
        file('review', { count: 0, left: [{ text: 'Only in one repo', project: 'private-thing' }] }),
        file('design', { markdown: '# Design é' }),
      ];
      render(<Playbooks />);
      fireEvent.click(await screen.findByRole('button', { name: 'Export all…' }));
      const box = within(screen.getByRole('dialog', { name: 'Export all playbooks' }));
      await box.findByText(/^2 rules in 2 files/);
      return box;
    };
    const desktop = () => (window.__JLM__ = { port: 1, token: 't', desktop: true, saveFiles: files } as unknown as typeof window.__JLM__);
    const sent = [{ name: 'release.md', text: '# release' }, { name: 'design.md', text: '# Design é' }];

    it('shows each playbook\'s notes and files, and asks before it replaces a file', async () => {
      desktop();
      const box = await openBox();
      expect(box.getByText('Release').nextElementSibling?.textContent).toContain('Look in ~/notes');
      expect(box.getByText('Review & audit').nextElementSibling?.textContent).toContain('private-thing');
      expect(box.getByText('design.md').closest('details')!.textContent).toContain('# Design é');
      expect(box.queryByText('review.md')).toBeNull(); // nothing in it to save
      // Cancelling the folder picker keeps the box.
      files.mockResolvedValueOnce({ status: 'cancelled' });
      fireEvent.click(box.getByRole('button', { name: 'Save files…' }));
      await waitFor(() => expect(files).toHaveBeenLastCalledWith(sent, undefined));
      files.mockResolvedValueOnce({ status: 'exists', folder: 'Rules', files: ['release.md'] });
      await waitFor(() => expect((box.getByRole('button', { name: 'Save files…' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(box.getByRole('button', { name: 'Save files…' }));
      expect(await box.findByText('Nothing was saved yet. Already in Rules: release.md')).toBeTruthy();
      expect(box.getByRole('button', { name: 'Choose another folder' })).toBeTruthy();
      files.mockResolvedValueOnce({ status: 'saved' });
      await waitFor(() => expect((box.getByRole('button', { name: 'Replace 1 file' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(box.getByRole('button', { name: 'Replace 1 file' }));
      await waitFor(() => expect(files).toHaveBeenLastCalledWith(sent, ['release.md']));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Export all playbooks' })).toBeNull());
    });

    it('never saves files other than the ones shown', async () => {
      desktop();
      const box = await openBox();
      // Edited in another window since: shown again first, then saved.
      responses['GET /api/playbooks/export'] = [file('release', { markdown: '# newer' })];
      files.mockResolvedValue({ status: 'saved' });
      fireEvent.click(box.getByRole('button', { name: 'Save files…' }));
      expect(await box.findByText(/Your rules changed just now/)).toBeTruthy();
      expect(files).not.toHaveBeenCalled();
      expect(box.getByText('# newer')).toBeTruthy();
      fireEvent.click(box.getByRole('button', { name: 'Save files…' }));
      await waitFor(() => expect(files).toHaveBeenCalledWith([{ name: 'release.md', text: '# newer' }], undefined));
    });

    it('in a browser saves one .zip', async () => {
      const blobs: Blob[] = [];
      const names: string[] = [];
      Object.assign(URL, { createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'), revokeObjectURL: () => {} });
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
      const box = await openBox();
      fireEvent.click(box.getByRole('button', { name: 'Save as .zip' }));
      await waitFor(() => expect(names).toEqual(['justlikeme-playbooks.zip']));
      expect(blobs[0].type).toBe('application/zip');
      click.mockRestore();
    });

    it('is off while no playbook has rules', async () => {
      responses['GET /api/playbooks'] = [pb('release', 'Release')];
      render(<Playbooks />);
      expect((await screen.findByRole('button', { name: 'Export all…' }) as HTMLButtonElement).disabled).toBe(true);
    });
  });
});
