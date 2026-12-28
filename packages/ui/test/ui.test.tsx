import { beforeEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { CandidateCard, ConflictPair } from '../src/components/CandidateCard';
import { EvidenceDrawer } from '../src/components/EvidenceDrawer';
import { Settings } from '../src/pages/Settings';
import { LearningSettings } from '../src/components/LearningSettings';
import { forgetAgents } from '../src/components/AgentsSettings';
import { Agents } from '../src/pages/Agents';
import { AgentCheck, pickLearner } from '../src/pages/Onboarding';
import { calls, choose, lastWrite, responses, useHarness } from './harness';
import { playbookTitle } from '../src/types';

useHarness();

const cand = {
  id: 'c1', domain: 'release', type: 'rule', scope: 'global', text: 'Release notes are concise and thank users',
  evidenceIds: ['e1'], confidence: 0.62, status: 'pending', createdAt: '2026-11-20',
};

describe('CandidateCard', () => {
  it('accept, reject, scope and edit call the review endpoint with the token', async () => {
    (await import('../src/components/ScopePicker')).resetRepos();
    responses['/api/repos'] = { repos: [{ root: '/r/app', name: 'app', traits: ['mobile', 'ios'], sessions: 3 }] };
    const changed = vi.fn();
    render(<CandidateCard c={cand as never} onChanged={changed} />);
    // The buttons are off until the decision before is saved: a click on one then does nothing.
    const free = (name: string | RegExp) => waitFor(() => {
      const b = screen.getByRole<HTMLButtonElement>('button', { name });
      expect(b.disabled).toBe(false);
      return b;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(lastWrite()).toEqual({ url: '/api/candidates/c1', method: 'POST', body: { kind: 'accept' }, token: 'tok' }));
    fireEvent.click(await free('Reject'));
    await waitFor(() => expect(lastWrite()!.body).toEqual({ kind: 'reject' }));
    fireEvent.click(await free(/Applies to/));
    fireEvent.click(screen.getByRole('radio', { name: /Projects that use/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^iOS/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(lastWrite()!.body).toEqual({ kind: 'scope', scope: 'has:ios' }));
    fireEvent.click(await free('Edit'));
    fireEvent.change(screen.getByLabelText('Rule text'), { target: { value: 'Release notes are short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and accept' }));
    await waitFor(() => expect(lastWrite()!.body).toEqual({ kind: 'edit', text: 'Release notes are short' }));
    expect(changed).toHaveBeenCalled();
  });

  it('while editing, ⌘↵ saves and Escape gives up the edit, but not an Escape that ends a word being composed', async () => {
    responses['POST /api/candidates/c1'] = { ok: true };
    render(<CandidateCard c={{ ...cand, id: 'c1' } as never} onChanged={() => {}} />);
    const edit = () => (fireEvent.click(screen.getByRole('button', { name: 'Edit' })), screen.getByRole('textbox', { name: 'Rule text' }));
    fireEvent.change(edit(), { target: { value: 'ルール' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rule text' }), { key: 'Escape', isComposing: true });
    expect((screen.getByRole('textbox', { name: 'Rule text' }) as HTMLTextAreaElement).value).toBe('ルール');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rule text' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Rule text' })).toBeNull();
    fireEvent.change(edit(), { target: { value: 'New wording' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rule text' }), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ kind: 'edit', text: 'New wording' }]));
  });

  it('offers an accepted rule it looks like: merge into it (editing the wording), or not the same', async () => {
    const similar = { id: 'r9', domain: 'testing-mobile', type: 'rule', text: 'Verify features end to end in the iOS simulator' };
    render(<CandidateCard c={{ ...cand, similar } as never} onChanged={() => {}} />);
    expect(screen.getByText(similar.text)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Merge into this rule' }));
    const box = screen.getByLabelText(/Merged rule/) as HTMLTextAreaElement;
    expect(box.value).toBe(similar.text);
    // Unchanged wording: only the quotes move.
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ kind: 'attach', ruleId: 'r9' }));
    fireEvent.change(box, { target: { value: 'Verify features end to end in the iOS simulator and on a real phone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ kind: 'attach', ruleId: 'r9', text: 'Verify features end to end in the iOS simulator and on a real phone' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not the same' }));
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ kind: 'not-similar', ruleId: 'r9' }));
  });

  it('shows no accepted-rule note when there is none', () => {
    render(<CandidateCard c={cand as never} onChanged={() => {}} />);
    expect(screen.queryByText('Looks like a rule you already accepted')).toBeNull();
  });

  it('marks red lines', () => {
    render(<CandidateCard c={{ ...cand, type: 'redline', text: 'Never delete photos' } as never} onChanged={() => {}} />);
    expect(screen.getByText('Red line')).toBeTruthy();
  });
});

describe('ConflictPair', () => {
  it('shows both texts side by side, newer first', () => {
    render(<ConflictPair newer={{ ...cand, id: 'n', text: 'Never test on a real device' } as never} older={{ ...cand, id: 'o', text: 'Test on a real device' } as never} onChanged={() => {}} />);
    const texts = screen.getAllByTestId('rule-text').map((e) => e.textContent);
    expect(texts).toEqual(['Never test on a real device', 'Test on a real device']);
  });
});

describe('Moving a suggestion', () => {
  it('the playbook chip beside Applies to files it under another playbook', async () => {
    render(<CandidateCard c={cand as never} onChanged={() => {}} />);
    const pick = screen.getByRole('combobox', { name: 'Playbook' });
    expect(pick.textContent).toBe(playbookTitle('release'));
    choose(pick, playbookTitle('review'));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/candidates/c1')?.body).toEqual({ kind: 'domain', domain: 'review' }));
  });
});

describe('Inline quotes on a rule', () => {
  it('open under the rule with the buttons still in view, no dialog, and stay open for the next rule', async () => {
    responses['/api/evidence/e1'] = { id: 'e1', kind: 'prompt', text: 'keep release notes short', project: '/Users/me/keepic', ts: '2026-11-20T10:00:00Z', ref: '' };
    const { unmount } = render(<CandidateCard c={cand as never} onChanged={() => {}} />);
    const chip = screen.getByRole('button', { name: /1 quote/ });
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    const section = screen.getByRole('region', { name: 'Where this came from' });
    expect(await within(section).findByText('keep release notes short')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
    unmount();
    // The next rule opens with its quotes showing; closing them is remembered.
    render(<CandidateCard c={{ ...cand, id: 'c2' } as never} onChanged={() => {}} />);
    expect(screen.getByRole('region', { name: 'Where this came from' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /1 quote/ }));
    expect(screen.queryByRole('region', { name: 'Where this came from' })).toBeNull();
    expect(localStorage.getItem('jlm-quotes-open')).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: /1 quote/ }));
  });
});

describe('EvidenceDrawer', () => {
  it('shows each quote with where it came from', async () => {
    responses['/api/evidence/e1'] = { id: 'e1', kind: 'prompt', text: '不要删照片', project: '/Users/me/keepic', ts: '2026-11-20T10:00:00Z', ref: '/x.jsonl#s1:u1', context: 'I will clear the gallery' };
    render(<EvidenceDrawer ids={['e1']} onClose={() => {}} />);
    expect(await screen.findByText('不要删照片')).toBeTruthy();
    expect(screen.getByText(/keepic/)).toBeTruthy();
    expect(screen.getByText(/I will clear the gallery/)).toBeTruthy();
  });
});

describe('Settings', () => {
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const base = { learn: true, rules: true, problems: [], targets: [], lastAppliedAt: null, sessions: 0, lastSessionAt: null, runsLearning: false, installed: true };
  const agentsList = [
    { ...base, key: 'claude', name: 'Claude Code', version: '2.1.332', loggedIn: true, runsLearning: true, sessions: 175, lastSessionAt: ago(2), lastAppliedAt: ago(1), readsFrom: '/Users/me/.claude/projects',
      targets: [{ path: '/Users/me/.claude/CLAUDE.md', kind: 'block', rules: 23, pending: false }, { path: '/Users/me/.claude/rules/jlm-release.md', kind: 'rule-file', rules: 2, paths: ['**/*.test.ts'], pending: true }],
      problems: [{ id: 'changes-waiting', fixes: ['apply'] }] },
    { ...base, key: 'codex', name: 'Codex', installed: false, hint: 'npm install -g @openai/codex', runsLearning: true, readsFrom: '/Users/me/.codex' },
    { ...base, key: 'gemini', name: 'Gemini CLI', version: '0.71.1', sessions: 3, lastSessionAt: ago(24), readsFrom: '/Users/me/.gemini' },
    { ...base, key: 'cursor', name: 'Cursor', readsFrom: '/Users/me/.cursor', targets: [{ path: '/Users/me/.claude/CLAUDE.md', kind: 'block', rules: 23, via: 'claude', pending: false }] },
    { ...base, key: 'copilot', name: 'GitHub Copilot', readsFrom: '/Users/me/.copilot/session-state', sessions: 41, lastSessionAt: ago(5),
      targets: [{ path: '/Users/me/.copilot/copilot-instructions.md', kind: 'block', rules: 23, pending: false }, { path: '/Users/me/.copilot/instructions/jlm-release.instructions.md', kind: 'rule-file', rules: 1, paths: ['packages/ui/**'], pending: false }, { path: '/Users/me/.claude/skills', kind: 'skills', rules: 8, via: 'claude', pending: false }],
      problems: [{ id: 'skills-twice', fixes: ['claude-only'], target: '/Users/me/.copilot/skills' }] },
    { ...base, key: 'opencode', name: 'OpenCode', readsFrom: '/Users/me/.local/share/opencode/opencode.db', problems: [{ id: 'opencode-fallback', fixes: ['keep', 'own'] }] },
  ];
  const cfg = { agent: 'claude', scan: { since: '90d' }, github: { enabled: true, limit: 500 }, learnEveryHours: 4, catchUp: true, writeTrackedFiles: false, minConfidence: 0.5, model: 'sonnet' };
  beforeEach(() => (window.history.replaceState(null, '', '/'), forgetAgents()));
  const openAgents = async (list: object[] = agentsList) => {
    responses['/api/config'] = cfg;
    responses['/api/agents'] = list;
    render(<Agents />);
    return screen.findByRole('navigation', { name: 'Your agents' });
  };

  it('lists every agent with a status dot, the ones not installed last; the learning agent is selected first', async () => {
    const list = await openAgents();
    const rows = within(list).getAllByRole('button');
    expect(rows.map((b) => b.getAttribute('data-name'))).toEqual(['Claude Code', 'Gemini CLI', 'Cursor', 'GitHub Copilot', 'OpenCode', 'Codex']);
    expect(rows.map((b) => b.getAttribute('data-status'))).toEqual(['warn', 'ok', 'ok', 'warn', 'warn', 'off']);
    expect(rows.map((b) => b.title)).toEqual(['Changes waiting', 'Ready', 'Ready', 'Needs you', 'Needs you', 'Not installed']);
    expect(within(list).getByText('Not installed').nextElementSibling).toBe(rows[5]);
    const claude = screen.getByRole('region', { name: 'Claude Code' });
    expect(within(claude).getByText(/^Version 2\.1\.332 · /)).toBeTruthy();
    expect(within(claude).getByText(/175 sessions read/)).toBeTruthy();
    expect(within(claude).getByText('Changes waiting')).toBeTruthy();
    expect(within(claude).queryByLabelText('Learning runs on')).toBeNull();
    // Writing into the files git tracks: on the two agents whose project file it writes, one switch for both.
    responses['PUT /api/config'] = { ...cfg, writeTrackedFiles: true };
    fireEvent.click(within(claude).getByLabelText("Also write each project's CLAUDE.md"));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ writeTrackedFiles: true }));
    expect((await within(screen.getByRole('region', { name: 'Claude Code' })).findByRole('alert')).textContent).toMatch(/tracked by git/);
    expect(within(claude).getByText('~/.claude/rules/jlm-release.md')).toBeTruthy();
    expect(within(claude).getByText('**/*.test.ts')).toBeTruthy();
    // Changes waiting: reviewed as a diff first, then applied for this agent only.
    responses['/api/agents/claude/previews'] = { '/Users/me/.claude/rules/jlm-release.md': { before: 'old line', after: 'new line' } };
    fireEvent.click(within(claude).getByRole('button', { name: 'Review changes' }));
    expect(await within(claude).findByText(/\+ new line/)).toBeTruthy();
    expect(calls.some((c) => c.url.startsWith('/api/agents/claude/fix'))).toBe(false);
    fireEvent.click(within(claude).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: '/api/agents/claude/fix', method: 'POST', body: { problem: 'changes-waiting', fix: 'apply' } }));
  });

  it("says when Claude Code's files stay written for other agents, and refreshes after a switch", async () => {
    const list = await openAgents();
    responses['/api/agents'] = agentsList.map((a) => (a.key === 'claude' ? { ...a, rules: false, keptBy: ['Cursor', 'OpenCode'] } : a));
    const claude = screen.getByRole('region', { name: 'Claude Code' });
    const gets = () => calls.filter((c) => c.url === '/api/agents' && c.method === 'GET').length;
    const before = gets();
    fireEvent.click(within(claude).getByLabelText('Give it my rules'));
    await waitFor(() => expect(gets()).toBeGreaterThan(before));
    expect(await within(screen.getByRole('region', { name: 'Claude Code' })).findByText(/stay written: Cursor and OpenCode read them/)).toBeTruthy();
    expect(list).toBeTruthy();
  });

  it('OpenCode: where it reads your rules can be changed any time, and keep mode says what does not reach it', async () => {
    const list = await openAgents(agentsList.map((a) => (a.key === 'opencode' ? { ...a, problems: [], opencodeMode: 'keep' } : a)));
    fireEvent.click(within(list).getByRole('button', { name: /OpenCode/ }));
    const oc = screen.getByRole('region', { name: 'OpenCode' });
    expect(within(oc).getByText(/Rules for one project, or for some files, do not reach it/)).toBeTruthy();
    choose(within(oc).getByLabelText('Where it reads your rules'), 'Its own AGENTS.md');
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ agents: { opencode: { claudeFallback: 'own' } } }));
  });

  it('a selected agent shows what it gets (borrowed files marked) and fixes its problems in one click', async () => {
    const list = await openAgents();
    fireEvent.click(within(list).getByRole('button', { name: /GitHub Copilot/ }));
    const copilot = screen.getByRole('region', { name: 'GitHub Copilot' });
    expect(window.location.search).toBe('?agent=copilot');
    expect(within(copilot).queryByLabelText('Learning runs on')).toBeNull();
    expect(within(copilot).getByText('~/.copilot/copilot-instructions.md')).toBeTruthy();
    expect(within(copilot).getByText('packages/ui/**')).toBeTruthy();
    expect(within(copilot).getByText('via Claude Code')).toBeTruthy();
    expect(within(copilot).getByText(/would see each playbook twice/)).toBeTruthy();
    fireEvent.click(within(copilot).getByRole('button', { name: "Use Claude Code's skills only" }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: '/api/agents/copilot/fix', method: 'POST', body: { problem: 'skills-twice', fix: 'claude-only' } }));
  });

  it('skills skipped for the same reason are one notice, not one each', async () => {
    const bad = ['a', 'b', 'c'].map((n) => ({ id: 'cannot-write', detail: 'not-managed', target: `/Users/me/.copilot/skills/jlm-${n}`, fixes: [] }));
    const list = await openAgents(agentsList.map((a) => (a.key === 'copilot' ? { ...a, problems: bad as never } : a)));
    fireEvent.click(within(list).getByRole('button', { name: /GitHub Copilot/ }));
    const copilot = screen.getByRole('region', { name: 'GitHub Copilot' });
    expect(within(copilot).getAllByText(/skipped: another skill has that name/).map((x) => x.textContent)).toEqual(['3 skills skipped: another skill has that name, maybe from an earlier install.']);
    expect(copilot.textContent).not.toMatch(/not-managed/);
  });

  it("OpenCode's CLAUDE.md choice, and Preview shows a file's exact text", async () => {
    responses['/api/agents/copilot/preview'] = { before: 'old', after: "---\napplyTo: 'packages/ui/**'\n---\nUse the design tokens" };
    const list = await openAgents();
    fireEvent.click(within(list).getByRole('button', { name: /OpenCode/ }));
    const oc = screen.getByRole('region', { name: 'OpenCode' });
    expect(within(oc).getByText(/would stop reading your CLAUDE.md/)).toBeTruthy();
    fireEvent.click(within(oc).getByRole('button', { name: 'Give OpenCode its own file' }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: '/api/agents/opencode/fix', body: { problem: 'opencode-fallback', fix: 'own' } }));
    fireEvent.click(within(list).getByRole('button', { name: /GitHub Copilot/ }));
    const copilot = screen.getByRole('region', { name: 'GitHub Copilot' });
    fireEvent.click(within(copilot).getAllByRole('button', { name: 'Preview' })[1]);
    expect(await within(copilot).findByText(/Use the design tokens/)).toBeTruthy();
    expect(calls.at(-1)!.url).toBe(`/api/agents/copilot/preview?path=${encodeURIComponent('/Users/me/.copilot/instructions/jlm-release.instructions.md')}`);
  });

  it('J and K move through the agents; a missing agent shows how to install it; a narrow window can go back to the list', async () => {
    const list = await openAgents();
    fireEvent.keyDown(list, { key: 'j' });
    expect(screen.getByRole('region', { name: 'Gemini CLI' })).toBeTruthy();
    fireEvent.keyDown(list, { key: 'k' });
    expect(screen.getByRole('region', { name: 'Claude Code' })).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: /Codex/ }));
    expect(screen.getByText('npm install -g @openai/codex')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Codex' })).queryByLabelText('Give it my rules')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'All agents' }));
    expect(document.querySelector('.agents')!.classList.contains('show-list')).toBe(true);
  });

  it('About shows this version, its licenses, and where the code and issues are', async () => {
    responses['/api/config'] = cfg;
    render(<Settings />);
    await screen.findByRole('radiogroup', { name: 'Theme' });
    fireEvent.click(screen.getByRole('button', { name: 'About' }));
    const { version } = (await import('../package.json')).default;
    expect(screen.getByTestId('app-version').textContent).toBe(version);
    expect(screen.getByRole('button', { name: 'View' })).toBeTruthy(); // the licenses
    expect((screen.getByRole('link', { name: 'Open an issue' }) as HTMLAnchorElement).href).toMatch(/zestworks-io\/justlikeme\/issues\/new/);
    expect(screen.getByText(/To update, run jlm upgrade/)).toBeTruthy(); // not the desktop app
  });

  it('learning runs on a schedule chosen in hours, with no daily limit to set', async () => {
    responses['/api/config'] = cfg;
    responses['/api/agents'] = agentsList;
    render(<Settings />);
    await screen.findByRole('radiogroup', { name: 'Theme' });
    fireEvent.click(screen.getByRole('button', { name: 'Learning' }));
    const every = await screen.findByRole('combobox', { name: 'Learn every' });
    expect(every.textContent).toBe('4 hours');
    fireEvent.click(every);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Hour', '2 hours', '4 hours', '6 hours', '12 hours', 'Day']);
    fireEvent.click(screen.getByRole('option', { name: 'Hour' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ learnEveryHours: 1 }));
    expect(screen.queryByLabelText('Learning runs per day')).toBeNull();
  });

  it('the monthly budget saves a number, and empty clears it', async () => {
    // The fake service answers every save with this config, so each step starts from a budget of 5.
    responses['/api/config'] = { ...cfg, monthlyBudgetUsd: 5 };
    responses['/api/agents'] = agentsList;
    render(<Settings />);
    await screen.findByRole('radiogroup', { name: 'Theme' });
    fireEvent.click(screen.getByRole('button', { name: 'Learning' }));
    const budget = (await screen.findByLabelText('Monthly learning budget (USD)')) as HTMLInputElement;
    expect(budget.value).toBe('5');
    fireEvent.change(budget, { target: { value: '12.345' } });
    fireEvent.blur(budget);
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ monthlyBudgetUsd: 12.35 }));
    await waitFor(() => expect(budget.value).toBe('5'));
    fireEvent.change(budget, { target: { value: '' } });
    fireEvent.blur(budget);
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ monthlyBudgetUsd: null }));
    expect(screen.getByLabelText('Model for reading history')).toBeTruthy();
  });

  it('a switch saves only that agent and that switch', async () => {
    responses['/api/config'] = cfg;
    responses['/api/agents'] = agentsList;
    render(<Settings />);
    await screen.findByRole('radiogroup', { name: 'Theme' });
    // Catch-up is a learning setting: under Learning, not General.
    expect(screen.queryByLabelText('Catch up on learning when the computer wakes up')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Learning' }));
    fireEvent.click(await screen.findByLabelText('Catch up on learning when the computer wakes up'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ catchUp: false }));
    // A model name belongs to one agent: switching the learner clears it.
    choose(await screen.findByLabelText('Learning runs on'), /^Gemini CLI/);
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ agent: 'gemini', model: null, extractModel: null }));
    const model = await screen.findByLabelText('Model for combining and reviewing');
    fireEvent.change(model, { target: { value: '' } });
    fireEvent.blur(model);
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ model: null }));
    cleanup();
    render(<Agents />);
    fireEvent.click(within(await screen.findByRole('navigation', { name: 'Your agents' })).getByRole('button', { name: /Gemini CLI/ }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Gemini CLI' })).getByLabelText('Give it my rules'));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ agents: { gemini: { rules: false } } }));
  });
});

describe('Learning settings', () => {
  it('says whether the GitHub CLI can read your review comments', () => {
    const cfg = { agent: 'claude', scan: { since: '90d' }, github: { enabled: true, limit: 500 }, writeTrackedFiles: false, minConfidence: 0.5 };
    const status = (gh: object) => ({ agents: { claude: { installed: true }, codex: { installed: false }, gh }, jobs: [] });
    const { rerender } = render(<LearningSettings cfg={cfg as never} put={async () => null} status={status({ installed: true, loggedIn: false }) as never} refreshStatus={() => {}} />);
    expect(screen.getByText(/not signed in: run gh auth login/)).toBeTruthy();
    rerender(<LearningSettings cfg={cfg as never} put={async () => null} status={status({ installed: false }) as never} refreshStatus={() => {}} />);
    expect(screen.getByText(/Needs the GitHub CLI/)).toBeTruthy();
    rerender(<LearningSettings cfg={cfg as never} put={async () => null} status={status({ installed: true, loggedIn: true }) as never} refreshStatus={() => {}} />);
    expect(screen.getByText(/signed in on this computer/)).toBeTruthy();
  });

  it('"Review suggestions" switches to Decide for me and says what that does', () => {
    const cfg = { agent: 'claude', scan: { since: '90d' }, github: { enabled: true, limit: 500 }, writeTrackedFiles: false, minConfidence: 0.5 };
    const put = vi.fn(async () => null);
    const status = { agents: { claude: { installed: true }, codex: { installed: false }, gh: { installed: true, loggedIn: true } }, jobs: [] };
    const { rerender } = render(<LearningSettings cfg={cfg as never} put={put} status={status as never} refreshStatus={() => {}} />);
    expect(screen.getByText('Suggestions wait in your inbox for a yes or no.')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Review suggestions' })).getByRole('radio', { name: 'Decide for me' }));
    expect(put).toHaveBeenCalledWith({ review: 'auto' }, expect.any(Function));
    rerender(<LearningSettings cfg={{ ...cfg, review: 'auto' } as never} put={put} status={status as never} refreshStatus={() => {}} />);
    expect(screen.getByText(/Contradictions and stale rules still wait for you/)).toBeTruthy();
  });

  it('skips what agents wrote as you: the switch saves, and markers save as a list when the field is left', () => {
    const cfg = { agent: 'claude', scan: { since: '90d' }, github: { enabled: true, limit: 500 }, agentWritten: { skip: true, markers: ['🤖', 'Generated with'] } };
    const put = vi.fn(async () => null);
    const status = { agents: { claude: { installed: true }, gh: { installed: true, loggedIn: true } }, jobs: [] };
    const { rerender } = render(<LearningSettings cfg={cfg as never} put={put} status={status as never} refreshStatus={() => {}} />);
    const field = screen.getByLabelText('Agent markers') as HTMLInputElement;
    expect(field.value).toBe('🤖, Generated with');
    fireEvent.change(field, { target: { value: '🤖, Generated with, , Reviewed by AI, 🤖' } });
    fireEvent.blur(field);
    expect(put).toHaveBeenCalledWith({ agentWritten: { skip: true, markers: ['🤖', 'Generated with', 'Reviewed by AI'] } }, expect.any(Function));
    fireEvent.click(screen.getByLabelText('Skip what agents wrote as me'));
    expect(put).toHaveBeenCalledWith({ agentWritten: { skip: false, markers: ['🤖', 'Generated with'] } }, expect.any(Function));
    rerender(<LearningSettings cfg={{ ...cfg, agentWritten: { ...cfg.agentWritten, skip: false } } as never} put={put} status={status as never} refreshStatus={() => {}} />);
    expect(screen.queryByLabelText('Agent markers')).toBeNull();
  });
});

describe('Settings theme', () => {
  it('applies and saves the theme at once, sending only the theme', async () => {
    responses['/api/config'] = { agent: 'claude', scan: { since: '90d' }, github: { enabled: true, limit: 500 }, learnEveryHours: 4, catchUp: true, writeTrackedFiles: false, minConfidence: 0.5, ui: { theme: 'system' } };
    responses['PUT /api/config'] = { ...(responses['/api/config'] as object), ui: { theme: 'dark' } };
    render(<Settings />);
    const dark = await screen.findByRole('radio', { name: 'Dark' });
    fireEvent.click(dark);
    expect(document.documentElement.dataset.theme).toBe('dark');
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/config')?.body).toEqual({ ui: { theme: 'dark' } }));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Theme' })).getByRole('radio', { name: 'System' }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('switches the language at once, saves only the language, and names each language in itself', async () => {
    responses['/api/config'] = { agent: 'claude', scan: { since: '90d' }, github: { enabled: true, limit: 500 }, learnEveryHours: 4, catchUp: true, writeTrackedFiles: false, minConfidence: 0.5, ui: { theme: 'system', language: 'en' } };
    responses['PUT /api/config'] = { ...(responses['/api/config'] as object), ui: { theme: 'system', language: 'zh' } };
    const { setLanguage, useLang } = await import('../src/i18n');
    // As in App: the tree re-renders when the language (or its dictionary, loaded on demand) changes.
    const Lang = () => (useLang(), <Settings />);
    try {
      render(<Lang />);
      const pick = await screen.findByRole('combobox', { name: 'Language' });
      // The app's own dropdown, its menu listing each language in itself.
      fireEvent.click(pick);
      expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['System', 'English', '简体中文', '繁體中文', '日本語', '한국어', 'Español']);
      fireEvent.click(screen.getByRole('option', { name: '简体中文' }));
      await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/config')?.body).toEqual({ ui: { language: 'zh' } }));
      expect(document.documentElement.lang).toBe('zh-CN');
      expect(await screen.findByRole('heading', { name: '设置' })).toBeTruthy();
      choose(screen.getByRole('combobox', { name: '语言' }), 'English');
      expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
    } finally {
      setLanguage('en');
    }
  });

});

describe('Onboarding AgentCheck', () => {
  it('shows the install hint when claude is missing', () => {
    render(<AgentCheck agents={{ claude: { installed: false, hint: 'npm install -g @anthropic-ai/claude-code' }, codex: { installed: false, hint: 'npm install -g @openai/codex' }, gh: { installed: true, loggedIn: true } }} />);
    expect(screen.getByText('npm install -g @anthropic-ai/claude-code')).toBeTruthy();
    expect(screen.getByText(/needs Claude Code, Codex or Gemini CLI/)).toBeTruthy();
    // Gemini CLI is listed only when it is here.
    expect(screen.queryByText('Gemini CLI')).toBeNull();
  });

  it('Gemini CLI alone is enough: only it is shown, with nothing to install', () => {
    const { container } = render(<AgentCheck agents={{ claude: { installed: false, hint: 'h1' }, codex: { installed: false, hint: 'h2' }, gemini: { installed: true, loggedIn: true, version: '0.71.1' }, gh: { installed: false } }} />);
    expect(screen.getByText('Gemini CLI')).toBeTruthy();
    expect(screen.queryByText(/needs Claude Code, Codex or Gemini CLI/)).toBeNull();
    expect(container.querySelectorAll('li.missing')).toHaveLength(0);
  });
});

describe('pickLearner', () => {
  const ok = { installed: true, loggedIn: true };
  const no = { installed: false };
  it('keeps the chosen agent when it can run, else takes the first that can', () => {
    expect(pickLearner({ claude: ok, codex: ok, gemini: ok, gh: no }, 'codex')).toBe('codex');
    expect(pickLearner({ claude: no, codex: { installed: true, loggedIn: false }, gemini: ok, gh: no }, 'claude')).toBe('gemini');
    expect(pickLearner({ claude: no, codex: ok, gh: no })).toBe('codex');
    expect(pickLearner({ claude: no, codex: no, gemini: no, gh: ok })).toBeNull();
    // Used here, but its command is not found: it cannot run learning.
    expect(pickLearner({ claude: no, codex: no, gemini: { installed: true, noCli: true }, gh: no })).toBeNull();
  });
});

import { Onboarding } from '../src/pages/Onboarding';

describe('Onboarding setup step', () => {
  const ok = { installed: true, loggedIn: true };
  const no = { installed: false };
  const found = () => {
    responses['GET /api/config'] = { scan: { since: '90d' } };
    responses['/api/estimate'] = { sessions: 15, prompts: 120, chars: 9000 };
    responses['/api/sessions'] = { projects: [{ project: '/Users/me/keepic', sessions: 12 }, { project: '/Users/me/secret-client', sessions: 3 }] };
    responses['/api/playbooks/starting'] = { suggestions: [], playbooks: [] };
  };
  const writes = () => calls.filter((c) => c.method !== 'GET').map((c) => c.url);

  it('reads the history on its own, sends nothing before Start learning, and leaves out unticked projects first', async () => {
    found();
    render(<Onboarding agents={{ claude: no, codex: ok }} onDone={() => {}} recheck={() => {}} />);
    expect(await screen.findByText(/Found 120 things you said across 15 sessions/)).toBeTruthy();
    expect(screen.getByText('Step 1 of 3')).toBeTruthy();
    expect(writes()).toEqual(['/api/scan']);
    const secret = screen.getByLabelText(/secret-client/) as HTMLInputElement;
    expect(secret.checked).toBe(true);
    fireEvent.click(secret);
    expect(screen.getByText('Projects to learn from: 1 of 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start learning' }));
    expect(await screen.findByText('Step 3 of 3')).toBeTruthy();
    // Claude Code is missing: learning is switched to Codex. The project is left out before anything is learned.
    expect(writes().slice(1)).toEqual(['/api/config', '/api/exclusions', '/api/distill']);
    expect(calls.filter((c) => c.url === '/api/config').at(-1)!.body).toEqual({ agent: 'codex' });
    expect(calls.find((c) => c.url === '/api/exclusions')!.body).toEqual({ kind: 'project', value: '/Users/me/secret-client', on: true });
  });

  it('another range reads again', async () => {
    found();
    render(<Onboarding agents={{ claude: ok, codex: no }} onDone={() => {}} recheck={() => {}} />);
    await screen.findByText(/Found 120/);
    fireEvent.click(screen.getByLabelText('Last year'));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/scan')).toHaveLength(2));
    expect(calls.filter((c) => c.url === '/api/config').at(-1)!.body).toEqual({ scan: { since: '365d' } });
    expect(await screen.findByText(/Found 120/)).toBeTruthy();
  });

  it('opens on the range already chosen, and changes no setting by opening', async () => {
    found();
    responses['GET /api/config'] = { scan: { since: '365d' } };
    render(<Onboarding agents={{ claude: ok, codex: no }} onDone={() => {}} recheck={() => {}} />);
    await screen.findByText(/Found 120/);
    expect((screen.getByLabelText('Last year') as HTMLInputElement).checked).toBe(true);
    expect(writes()).toEqual(['/api/scan']);
  });

  it('a project left out earlier starts unticked, and ticking it adds it back', async () => {
    found();
    responses['/api/sessions'] = { projects: [{ project: '/Users/me/keepic', sessions: 12 }, { project: '/Users/me/secret-client', sessions: 0, leftOut: true }] };
    render(<Onboarding agents={{ claude: ok, codex: no }} onDone={() => {}} recheck={() => {}} />);
    const secret = (await screen.findByLabelText(/secret-client/)) as HTMLInputElement;
    expect(secret.checked).toBe(false);
    fireEvent.click(secret);
    fireEvent.click(screen.getByRole('button', { name: 'Start learning' }));
    await screen.findByText('Step 3 of 3');
    expect(calls.filter((c) => c.url === '/api/exclusions').map((c) => c.body)).toEqual([{ kind: 'project', value: '/Users/me/secret-client', on: false }]);
  });

  it('learning that stops early stays there, to try again or go on', async () => {
    found();
    responses['POST /api/distill'] = { error: 'quota: usage limit reached', problem: { kind: 'quota', message: 'usage limit reached', next: 'Your agent is out of usage. Try again after it resets, or add credits.' } };
    render(<Onboarding agents={{ claude: ok, codex: no }} onDone={() => {}} recheck={() => {}} />);
    await screen.findByText(/Found 120/);
    fireEvent.click(screen.getByRole('button', { name: 'Start learning' }));
    expect(await screen.findByText(/Stopped early: usage limit reached\. .* Your agent is out of usage\. Try again after it resets/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Step 3 of 3')).toBeTruthy();
    expect(screen.queryByText(/Stopped early/)).toBeNull();
  });

  it('never learns when leaving a project out could not be saved', async () => {
    found();
    responses['POST /api/exclusions'] = { __status: 500, error: 'disk full' };
    render(<Onboarding agents={{ claude: ok, codex: no }} onDone={() => {}} recheck={() => {}} />);
    fireEvent.click(await screen.findByLabelText(/secret-client/));
    fireEvent.click(screen.getByRole('button', { name: 'Start learning' }));
    expect(await screen.findByText('disk full')).toBeTruthy();
    expect(writes()).not.toContain('/api/distill');
  });

  it('a failed read offers Try again', async () => {
    found();
    responses['POST /api/scan'] = { __status: 500, error: 'database is locked' };
    render(<Onboarding agents={{ claude: ok, codex: no }} onDone={() => {}} recheck={() => {}} />);
    expect(await screen.findByText('database is locked')).toBeTruthy();
    delete responses['POST /api/scan'];
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Found 120/)).toBeTruthy();
  });

  it('without an agent it only says how to get one, and reads nothing', async () => {
    const recheck = vi.fn();
    render(<Onboarding agents={{ claude: no, codex: no }} onDone={() => {}} recheck={recheck} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(recheck).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Start learning' })).toBeNull();
    expect(writes()).toEqual([]);
  });
});

describe('API key warning', () => {
  it('shows the warning when Claude Code would bill an API key', () => {
    render(
      <AgentCheck
        agents={{
          claude: { installed: true, loggedIn: true, version: '2', warnings: [{ code: 'anthropic-api-key', message: 'Claude Code will use ANTHROPIC_API_KEY', hint: 'unset it' }] },
          codex: { installed: false },
          gh: { installed: false },
        }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toMatch(/ANTHROPIC_API_KEY/);
  });
});

import { resumeStep } from '../src/pages/Onboarding';

describe('Onboarding resumes from saved learning progress', () => {
  it('starts at the beginning when nothing was read or learned yet', () => {
    expect(resumeStep(undefined)).toBe('setup');
    expect(resumeStep({ done: 0, total: 0, running: false })).toBe('setup');
    expect(resumeStep({ done: 0, total: 120, running: false })).toBe('setup');
  });
  it('continues a run cut off by a quit, or follows one still going', () => {
    expect(resumeStep({ done: 45, total: 120, running: false })).toBe('learn');
    expect(resumeStep({ done: 0, total: 120, running: true })).toBe('learn');
  });
  it('goes to choosing playbooks once everything is learned', () => {
    expect(resumeStep({ done: 120, total: 120, running: false })).toBe('playbooks');
  });
});

describe('scopeLabel', () => {
  it('phrases every scope as which projects a rule covers', async () => {
    const { scopeLabel } = await import('../src/types');
    expect(scopeLabel('global')).toBe('All projects');
    expect(scopeLabel('has:ios')).toBe('iOS projects');
    expect(scopeLabel('has:web')).toBe('Web projects');
    expect(scopeLabel('has:supabase,firebase')).toBe('Supabase or Firebase projects');
    expect(scopeLabel('project:/Users/me/code/shop/')).toBe('Only shop');
    expect(scopeLabel('project:github:acme/shop')).toBe('Only shop');
    expect(scopeLabel('project:/a/one|/a/two|/a/three')).toBe('one + 2 more');
  });

  it('adds the parent folder when two repos on screen share a name, and gives the full paths for a tooltip', async () => {
    const { noteProjectScopes, scopeDetail, scopeLabel } = await import('../src/types');
    noteProjectScopes(['project:/Users/me/work/app', 'project:/Users/me/side/app', 'global']);
    expect(scopeLabel('project:/Users/me/work/app')).toBe('Only work/app');
    expect(scopeLabel('project:/Users/me/side/app')).toBe('Only side/app');
    expect(scopeDetail('project:/Users/me/work/app|/x/y')).toBe('/Users/me/work/app\n/x/y');
    expect(scopeDetail('global')).toBeUndefined();
  });
});

describe('ScopePicker', () => {
  const repos = [
    { root: '/r/keepic', name: 'keepic', traits: ['mobile', 'ios', 'backend', 'supabase'], sessions: 9 },
    { root: '/r/site', name: 'site', traits: ['web', 'nextjs'], sessions: 4 },
    { root: '/r/api', name: 'api', traits: ['backend', 'go'], sessions: 2 },
  ];

  it('shows which repos a trait reaches, offers only traits some repo has, and saves specific projects', async () => {
    const { ScopePicker, resetRepos } = await import('../src/components/ScopePicker');
    resetRepos();
    responses['/api/repos'] = { repos };
    const onChange = vi.fn();
    render(<ScopePicker scope="global" domain="review" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Applies to/ }));
    const panel = await screen.findByRole('dialog', { name: 'Applies to' });
    fireEvent.click(within(panel).getByRole('radio', { name: /Projects that use/ }));
    fireEvent.click(await within(panel).findByRole('button', { name: /^Backend/ }));
    expect(panel.textContent).toContain('Matches 2: keepic, api.');
    expect(within(panel).queryByRole('button', { name: /^Rust/ })).toBeNull();

    fireEvent.click(within(panel).getByRole('radio', { name: /Specific projects/ }));
    fireEvent.click(within(panel).getByRole('checkbox', { name: /site/ }));
    fireEvent.click(within(panel).getByRole('checkbox', { name: /api/ }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith('project:/r/site|/r/api');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not offer platforms on a testing rule, and Escape closes without saving', async () => {
    const { ScopePicker, resetRepos } = await import('../src/components/ScopePicker');
    resetRepos();
    responses['/api/repos'] = { repos };
    const onChange = vi.fn();
    render(<ScopePicker scope="has:supabase" domain="testing-web" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Applies to/ }));
    const panel = await screen.findByRole('dialog');
    await within(panel).findByRole('button', { name: /^Supabase/ });
    expect(within(panel).queryByRole('button', { name: /^iOS/ })).toBeNull();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('focuses the kind already chosen, and Tab past the end closes it back onto the chip', async () => {
    const { ScopePicker, resetRepos } = await import('../src/components/ScopePicker');
    resetRepos();
    responses['/api/repos'] = { repos };
    render(<ScopePicker scope="project:/r/site" domain="review" onChange={() => {}} />);
    const chip = screen.getByRole('button', { name: /Applies to/ });
    fireEvent.click(chip);
    const panel = await screen.findByRole('dialog');
    expect(document.activeElement).toBe(within(panel).getByRole('radio', { name: /Specific projects/ }));
    const done = within(panel).getByRole('button', { name: 'Done' });
    done.focus();
    fireEvent.keyDown(done, { key: 'Tab' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it('on Testing — Mobile offers only iOS and Android, to keep a rule to one of them', async () => {
    const { ScopePicker, resetRepos } = await import('../src/components/ScopePicker');
    resetRepos();
    responses['/api/repos'] = { repos };
    const onChange = vi.fn();
    render(<ScopePicker scope="global" domain="testing-mobile" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Applies to/ }));
    const panel = await screen.findByRole('dialog');
    fireEvent.click(within(panel).getByRole('radio', { name: /Projects that use/ }));
    fireEvent.click(await within(panel).findByRole('button', { name: /^iOS/ }));
    expect(within(panel).queryByRole('button', { name: /^Web/ })).toBeNull();
    expect(within(panel).queryByRole('button', { name: /^Mobile/ })).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith('has:ios');
  });
});

import { FolderNotice } from '../src/components/FolderNotice';

describe('FolderNotice', () => {
  it('says what to click while macOS asks, and how to turn a refused folder on', () => {
    const { container, rerender } = render(<FolderNotice folders={[]} recheck={() => {}} />);
    expect(container.textContent).toBe('');
    rerender(<FolderNotice folders={[{ folder: '/Users/me/Documents', state: 'asking' }, { folder: '/Volumes/Work', state: 'denied' }]} recheck={() => {}} />);
    expect(screen.getByText(/asking whether JustLikeMe may open: Documents\./)).toBeTruthy();
    expect(screen.getByText(/can't open: Work\..*Files & Folders/)).toBeTruthy();
    expect(screen.getByText(/Already on\? Turn it off and on again/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open System Settings' }));
    expect(calls.some((c) => c.url === '/api/folders/open-settings' && c.method === 'POST')).toBe(true);
  });

  it('a refused folder is one notice; closed, it comes back only for another folder', () => {
    const refused = (...paths: string[]) => <FolderNotice folders={paths.map((folder) => ({ folder, state: 'denied' as const }))} recheck={() => {}} />;
    const { container, rerender } = render(refused('/Users/me/Desktop'));
    expect(container.children).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    rerender(refused('/Users/me/Desktop'));
    expect(container.textContent).toBe('');
    rerender(refused('/Users/me/Desktop', '/Volumes/Work'));
    expect(screen.getByText(/can't open: Desktop, Work\./)).toBeTruthy();
  });

  it('offers System Settings only for a refused folder', () => {
    render(<FolderNotice folders={[{ folder: '/Users/me/Documents', state: 'asking' }]} recheck={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Open System Settings' })).toBeNull();
  });

  it('re-checks a refused folder until it is turned on', () => {
    vi.useFakeTimers();
    const recheck = vi.fn();
    render(<FolderNotice folders={[{ folder: '/Users/me/Desktop', state: 'denied' }]} recheck={recheck} />);
    vi.advanceTimersByTime(31_000);
    expect(recheck).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});

describe('ScopePicker: only when working on', () => {
  it('adds a pattern (suggested or typed), shows what it matches, refuses a bad one, and saves scope with paths', async () => {
    const { ScopePicker, resetRepos } = await import('../src/components/ScopePicker');
    resetRepos();
    responses['/api/repos'] = { repos: [{ root: '/r/app', name: 'app', traits: ['ios'], sessions: 3 }] };
    responses['/api/paths'] = { files: 214, projects: [{ root: '/r/app', name: 'app', files: 214 }], suggestions: ['ios/**'] };
    const onChange = vi.fn();
    render(<ScopePicker scope="has:ios" domain="design" evidenceIds={['e1']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Applies to/ }));
    const panel = await screen.findByRole('dialog', { name: 'Applies to' });
    fireEvent.click(await within(panel).findByRole('button', { name: 'Add ios/**' }));
    const box = within(panel).getByLabelText('Only when working on');
    fireEvent.change(box, { target: { value: '../x' } });
    expect(within(panel).getByText(/Use a pattern inside the project/)).toBeTruthy();
    expect((within(panel).getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: '**/*.swift' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await within(panel).findByText(/Matches 214 files in 1 project: app/)).toBeTruthy();
    expect(calls.some((c) => c.url.startsWith('/api/paths?') && c.url.includes(encodeURIComponent('**/*.swift')))).toBe(true);
    fireEvent.click(within(panel).getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith('has:ios', ['**/*.swift', 'ios/**']);
  });

  it('the chip names the first pattern; removing every pattern saves no limit', async () => {
    const { ScopePicker } = await import('../src/components/ScopePicker');
    responses['/api/paths'] = { files: 0, projects: [], suggestions: [] };
    const onChange = vi.fn();
    render(<ScopePicker scope="has:ios" paths={['**/*.swift', 'ios/**']} domain="design" onChange={onChange} />);
    const chip = screen.getByRole('button', { name: /Applies to/ });
    expect(chip.textContent).toContain('iOS projects · **/*.swift +1');
    fireEvent.click(chip);
    const panel = await screen.findByRole('dialog', { name: 'Applies to' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove **/*.swift' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove ios/**' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith('has:ios', null);
  });
});
