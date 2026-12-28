import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { CandidateCard } from '../src/components/CandidateCard';
import { EvidenceDrawer } from '../src/components/EvidenceDrawer';
import { tildify } from '../src/format';
import { Inbox } from '../src/pages/Inbox';
import { AgentCheck } from '../src/pages/Onboarding';
import { Apply } from '../src/pages/Apply';
import { Playbooks } from '../src/pages/Playbooks';
import { Runs } from '../src/pages/Runs';
import { NEXT_STEP } from '../src/messages';
import { playbookTitle, type Status } from '../src/types';
import { calls, choose, lastWrite, responses, useHarness } from './harness';

useHarness();

const cand = (over: object = {}) => ({
  id: 'c1', domain: 'release', type: 'rule', scope: 'global', text: 'Release notes are concise',
  evidenceIds: ['e1'], confidence: 0.6, status: 'pending', createdAt: '2026-11-20', ...over,
});

const status = (jobs: Status['jobs'] = [], unapplied?: number) =>
  ({
    agents: { claude: { installed: true, loggedIn: true }, codex: { installed: false }, gh: { installed: true, loggedIn: true } },
    jobs,
    counts: { evidence: 0, pending: 0, rules: 0, unapplied },
    onboarded: true,
  }) as Status;

function inbox(o: { pending?: unknown[]; jobs?: Status['jobs']; unapplied?: number; onOpenApply?: () => void } = {}) {
  responses['/api/candidates'] = { pending: o.pending ?? [], conflicts: [] };
  responses['/api/runs'] = [];
  render(<Inbox status={status(o.jobs, o.unapplied)} refreshStatus={() => {}} onOpenApply={o.onOpenApply} />);
}

describe('Inbox: the reminder to apply', () => {
  it('while accepted rules are not applied, says so above the list and opens the Apply page', async () => {
    const onOpenApply = vi.fn();
    inbox({ pending: [cand()], unapplied: 3, onOpenApply });
    const bar = (await screen.findByText('3 rules not applied yet')).closest('p')!;
    fireEvent.click(within(bar).getByRole('button', { name: 'Review and apply' }));
    expect(onOpenApply).toHaveBeenCalled();
  });

  it('caught up with changes not applied: Apply leads the all-clear instead of the bar', async () => {
    inbox({ unapplied: 2 });
    expect(await screen.findByText("You're all caught up")).toBeTruthy();
    expect(screen.getByText(/^2 rules not applied yet: your agents/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Review and apply' })).toHaveLength(1);
  });

  it('no reminder while what waits is about to be applied by itself, unless its files cannot be written', async () => {
    responses['/api/candidates'] = { pending: [], conflicts: [] };
    responses['/api/runs'] = [];
    const s = { ...status(undefined, 2), applySoon: true };
    const { rerender } = render(<Inbox status={s} refreshStatus={() => {}} />);
    expect(await screen.findByText("You're all caught up")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review and apply' })).toBeNull();
    rerender(<Inbox status={{ ...s, counts: { ...s.counts, unappliedFiles: 0 } }} refreshStatus={() => {}} />);
    expect(await screen.findByRole('button', { name: 'See why' })).toBeTruthy();
  });

  it('no reminder when everything is applied, or the count is unknown', async () => {
    inbox({ pending: [cand()], unapplied: 0 });
    await screen.findAllByText('Release notes are concise');
    expect(screen.queryByRole('button', { name: 'Review and apply' })).toBeNull();
  });
});

describe('Inbox: notices', () => {
  const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.url);

  it('says learning is off, with a way to turn it on; a failure to do so shows', async () => {
    inbox({ jobs: [{ name: 'learn', cron: '', paused: true, pauseReason: 'paused by user', running: false }] });
    expect(await screen.findByText('Learning is off')).toBeTruthy();
    responses['POST /api/jobs/learn/resume'] = { __status: 500, error: 'database is locked' };
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect((await screen.findByRole('alert')).textContent).toContain('database is locked');
    responses['POST /api/jobs/learn/resume'] = { ok: true };
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(posts()).toEqual(['/api/jobs/learn/resume', '/api/jobs/learn/resume']);
  });

  it("waits for the agent's usage limit in its own words, and can be tried before it ends", async () => {
    inbox({ jobs: [{ name: 'learn', cron: '', paused: true, pauseReason: 'quota: usage limit reached', pausedUntil: new Date(Date.now() + 3 * 3_600_000).toISOString(), running: false }] });
    expect(await screen.findByText(/^Waiting for your agent's usage limit, tries again /)).toBeTruthy();
    expect(screen.queryByText('Learning is off')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }));
    await waitFor(() => expect(posts()).toEqual(['/api/jobs/learn/resume', '/api/jobs/learn/run']));
  });

  it('tried before the limit ends: the limit again says nothing new, anything else says what to do', async () => {
    responses['POST /api/jobs/learn/resume'] = { ok: true };
    responses['POST /api/jobs/learn/run'] = { status: 'failed', error: 'quota: usage limit reached', problem: { kind: 'quota', message: 'usage limit reached', next: NEXT_STEP.quota } };
    inbox({ jobs: [{ name: 'learn', cron: '', paused: true, pauseReason: 'quota: usage limit reached', pausedUntil: new Date(Date.now() + 3 * 3_600_000).toISOString(), running: false }] });
    const again = await screen.findByRole('button', { name: 'Try now' }) as HTMLButtonElement;
    fireEvent.click(again);
    await waitFor(() => expect(posts()).toHaveLength(2));
    await waitFor(() => expect(again.disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    responses['POST /api/jobs/learn/run'] = { status: 'failed', error: 'not-logged-in: login expired', problem: { kind: 'not-logged-in', message: 'login expired', next: NEXT_STEP['not-logged-in'] } };
    fireEvent.click(again);
    expect((await screen.findByRole('alert')).textContent).toBe(`${NEXT_STEP['not-logged-in']} (login expired)`);
  });

  it("warns about the agent that learns, not always about Claude Code", async () => {
    responses['/api/candidates'] = { pending: [], conflicts: [] };
    const s = status();
    s.agents.claude.warnings = [{ code: 'anthropic-api-key', message: 'claude warning' }] as never;
    s.agents.codex.warnings = [{ code: 'x', message: 'codex warning' }] as never;
    render(<Inbox status={{ ...s, learner: 'codex' }} refreshStatus={() => {}} />);
    expect(await screen.findByText(/codex warning/)).toBeTruthy();
    expect(screen.queryByText(/claude warning/)).toBeNull();
  });
});

describe('CandidateCard keyboard review', () => {
  it('A accepts and R rejects when the row has focus', async () => {
    render(<CandidateCard c={cand() as never} onChanged={() => {}} />);
    const row = screen.getByRole('article');
    row.focus();
    fireEvent.keyDown(row, { key: 'a' });
    await waitFor(() => expect(calls.at(-1)?.body).toEqual({ kind: 'accept' }));
    fireEvent.keyDown(row, { key: 'R' });
    await waitFor(() => expect(calls.at(-1)?.body).toEqual({ kind: 'reject' }));
  });

  it('E opens the editor; typing in it does not trigger shortcuts', async () => {
    render(<CandidateCard c={cand() as never} onChanged={() => {}} />);
    fireEvent.keyDown(screen.getByRole('article'), { key: 'e' });
    const box = screen.getByLabelText('Rule text');
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(box, { key: 'a' });
    fireEvent.keyDown(box, { key: 'r' });
    expect(calls.filter((c) => c.url === '/api/candidates/c1')).toHaveLength(0);
  });

  it('J and K move focus between rows; modifier keys are left alone', () => {
    render(
      <>
        <CandidateCard c={cand() as never} onChanged={() => {}} />
        <CandidateCard c={cand({ id: 'c2', text: 'Second' }) as never} onChanged={() => {}} />
      </>,
    );
    const [first, second] = screen.getAllByRole('article');
    first.focus();
    fireEvent.keyDown(first, { key: 'j' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'k' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'a', metaKey: true });
    expect(calls.filter((c) => c.url.startsWith('/api/candidates/'))).toHaveLength(0);
  });

  it('after an action, focus moves to the row that takes its place', async () => {
    let shown = [cand(), cand({ id: 'c2', text: 'Second' })];
    const { rerender } = render(<List />);
    function List() {
      return <>{shown.map((c) => <CandidateCard key={c.id} c={c as never} onChanged={async () => { shown = shown.slice(1); rerender(<List />); }} />)}</>;
    }
    const first = screen.getAllByRole('article')[0];
    first.focus();
    fireEvent.keyDown(first, { key: 'a' });
    await waitFor(() => expect(document.activeElement?.textContent).toContain('Second'));
  });
});

describe('EvidenceDrawer', () => {
  it('shows the rule, moves focus to Close and gives it back on close', async () => {
    responses['/api/evidence/e1'] = { id: 'e1', kind: 'prompt', text: 'keep it short', project: '/p/app', ts: '2026-11-20', ref: '' };
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(<EvidenceDrawer ids={['e1']} rule="Release notes are concise" onClose={() => {}} />);
    expect(screen.getByText('Release notes are concise')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    await screen.findByText('keep it short');
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe('Onboarding AgentCheck', () => {
  it('with one agent ready, the missing ones are not mentioned', () => {
    render(<AgentCheck agents={{ claude: { installed: true, loggedIn: true }, codex: { installed: false, hint: 'brew install codex' }, gh: { installed: false } }} />);
    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.queryByText('Codex')).toBeNull();
    expect(screen.queryByText(/GitHub CLI/)).toBeNull();
  });
});

describe('Activity', () => {
  const run = (over: object) => ({ status: 'done', ...over });
  const learnLog = 'scan: 1 new sessions, 0 review comments\ndistill: 3 candidates, 0 dropped';
  const rule = (text: string, over: object = {}) => ({ id: text, domain: 'release', type: 'rule', scope: 'global', text, ...over });

  it('shows the rules a run learned: the first ones on its row, all of them in its panel, with those that gained evidence', async () => {
    const learned = { new: [rule('Bump the version first'), rule('Thank users in the notes'), rule('Build with the project scripts'), rule('Never push without approval', { type: 'redline' })], more: [rule('Keep release notes concise')] };
    // Three were found and one more came of combining: the log's count is not what reached the inbox.
    responses['/api/runs'] = [run({ id: 'r1', task: 'learn', startedAt: '2026-11-23T10:00:00Z', output: learnLog, learned })];
    responses['/api/runs/r1'] = { now: { 'Bump the version first': { state: 'accepted', domain: 'release' }, 'Thank users in the notes': { state: 'waiting' }, 'Never push without approval': { state: 'rejected' } } };
    const onOpenInbox = vi.fn();
    const onOpenPlaybook = vi.fn();
    render(<Runs onOpenInbox={onOpenInbox} onOpenPlaybook={onOpenPlaybook} />);
    const row = await screen.findByRole('button', { name: /Learning/ });
    expect(row.textContent).toContain('Read 1 new session · 4 new rules for your inbox');
    expect([...row.querySelectorAll('.arow-rule:not(.more)')].map((x) => x.textContent)).toEqual(['Bump the version first', 'Thank users in the notes', 'Build with the project scripts']);
    expect(row.textContent).toContain('1 more');
    fireEvent.click(row);
    const panel = await screen.findByRole('dialog', { name: 'Run' });
    const fresh = within(panel).getByRole('region', { name: 'New rules' });
    expect(within(fresh).getAllByRole('listitem')).toHaveLength(4);
    expect(within(fresh).getByText('Never push without approval')).toBeTruthy();
    // What became of each since, with a way to it.
    fireEvent.click(await within(fresh).findByRole('button', { name: 'Waiting for more evidence' }));
    expect(onOpenInbox).toHaveBeenCalledWith('Thank users in the notes');
    fireEvent.click(within(fresh).getByRole('button', { name: 'Accepted' }));
    expect(onOpenPlaybook).toHaveBeenCalledWith('release');
    expect(within(fresh).getByText('Rejected')).toBeTruthy();
    expect(within(within(panel).getByRole('region', { name: 'More evidence found' })).getByText('Keep release notes concise')).toBeTruthy();
  });

  it('says what learning started from the app found, though its log has no reading in it', async () => {
    responses['/api/runs'] = [run({ id: 'r1', task: 'learn', manual: true, startedAt: '2026-11-23T10:00:00Z', output: 'distill: 2 candidates, 0 dropped', learned: { new: [], more: [] } })];
    render(<Runs />);
    expect(await screen.findByText('No new rules')).toBeTruthy();
  });

  it('says what did not finish, and shows contradictions and playbooks to decide', async () => {
    const output = `scan: 1 new sessions, 0 review comments (GitHub fetch failed: timeout)\ndistill: 0 candidates\ndedupe skipped: all: timeout\n2 messages set aside after failing twice\n`;
    const learned = { new: [], more: [], clashes: [{ id: 'c1', text: 'Use tabs', againstId: 'c2', against: 'Use spaces' }], playbooks: [{ id: 'p1', title: 'Payments' }] };
    responses['/api/runs'] = [run({ id: 'r1', task: 'learn', startedAt: '2026-11-23T10:00:00Z', output, learned }), run({ id: 'r2', task: 'learn', startedAt: '2026-11-23T09:00:00Z', output: learnLog })];
    responses['/api/runs/r1'] = { now: { c1: { state: 'inbox' }, p1: { state: 'inbox' } } };
    render(<Runs />);
    const [row] = await screen.findAllByRole('button', { name: /Learning/ });
    expect(document.querySelectorAll('.arow-problem')).toHaveLength(3); // one line each
    fireEvent.click(row);
    const panel = await screen.findByRole('dialog', { name: 'Run' });
    expect([...panel.querySelectorAll('.run-problems p')].map((x) => x.textContent)).toEqual([
      "Couldn't read GitHub review comments. The next run tries again.", '2 messages set aside after failing twice.', "Combining similar rules didn't finish. A later run tries again.",
    ]);
    expect(within(within(panel).getByRole('region', { name: 'Contradictions' })).getByText('Use spaces')).toBeTruthy();
    expect(within(panel).getByText('Payments')).toBeTruthy();
    expect(await within(panel).findAllByRole('button', { name: 'In your Inbox' })).toHaveLength(2);
  });

  it('draws the new rules found on each of the last 7 days, and says what comparing the rules found', async () => {
    const d = new Date();
    const key = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-');
    responses['/api/activity'] = { runs: 1, failed: 0, quiet: 0, tokens: 10, found: { [key]: 3 } };
    responses['/api/runs'] = [run({ id: 'r1', task: 'compare-rules', output: '7 to merge, 1 contradictions\n' }), run({ id: 'r2', task: 'compare-rules', output: '0 to merge, 0 contradictions\n' })];
    render(<Runs />);
    const chart = await screen.findByRole('figure', { name: 'New rules found' });
    expect(within(chart).getAllByRole('listitem')).toHaveLength(7);
    expect(within(chart).getAllByRole('listitem').at(-1)!.title).toBe('Today: 3 new rules');
    expect(screen.getByText('7 possible merges · 1 contradiction')).toBeTruthy();
    expect(screen.getByText('No repeats or contradictions')).toBeTruthy();
  });

  it('a list that could not be read says why in place of the page, and Try again reads it', async () => {
    responses['/api/runs'] = { __status: 500, error: 'database is locked' };
    render(<Runs />);
    const box = await screen.findByText('database is locked');
    responses['/api/runs'] = [run({ id: 'r1', task: 'learn', startedAt: '2026-11-23T10:00:00Z', output: learnLog })];
    fireEvent.click(within(box.closest('[role=alert]') as HTMLElement).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: /Learning/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names the rules a run only found more evidence for', async () => {
    responses['/api/runs'] = [run({ id: 'r1', task: 'learn', startedAt: '2026-11-23T10:00:00Z', output: 'scan: 0 new sessions, 0 review comments\ndistill: 2 candidates', learned: { new: [], more: [rule('Keep release notes concise')] } })];
    render(<Runs />);
    expect(await screen.findByText('More evidence for 1 rule')).toBeTruthy();
    expect(document.querySelector('.arow-rule')?.textContent).toBe('Keep release notes concise');
  });

  it('lists runs by day, each named in words, and opens one in a panel with its log', async () => {
    responses['/api/runs'] = [run({ id: 'r1', task: 'learn', startedAt: '2026-11-23T10:00:00Z', output: learnLog })];
    render(<Runs />);
    fireEvent.click(await screen.findByRole('button', { name: /Learning/ }));
    const panel = await screen.findByRole('dialog', { name: 'Run' });
    expect(within(panel).getByText('Read 1 new session · 3 new rules for your inbox')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows how long each run took and what went wrong, and opens with its agent', async () => {
    responses['/api/runs'] = [
      run({ id: 'r1', task: 'learn', startedAt: '2026-11-23T10:00:00Z', endedAt: '2026-11-23T10:02:30Z', agent: 'claude', output: learnLog }),
      run({ id: 'r2', task: 'learn', startedAt: '2026-11-23T09:00:00Z', endedAt: '2026-11-23T09:00:40Z', status: 'failed', error: 'quota: usage limit reached', problem: { kind: 'quota', message: 'usage limit reached', next: NEXT_STEP.quota } }),
      // A run of a feature JustLikeMe no longer has keeps its task name.
      run({ id: 'r3', task: 'release', startedAt: '2026-11-23T08:00:00Z' }),
    ];
    render(<Runs />);
    expect(await screen.findByText('3 min')).toBeTruthy();
    expect(screen.getByText('40 s')).toBeTruthy();
    // What to do leads; what the agent said follows, without the kind of error.
    expect(document.querySelector('.arow-error')?.textContent).toBe(`${NEXT_STEP.quota} usage limit reached`);
    expect(screen.getByRole('button', { name: /release/ })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Learning/ })[0]);
    const panel = await screen.findByRole('dialog', { name: 'Run' });
    expect(within(panel).getByText('Claude Code')).toBeTruthy();
  });

  it('says when learning runs next, and its schedule has Run now and a way to its settings', async () => {
    responses['/api/runs'] = [];
    responses['/api/activity'] = { runs: 0, failed: 0, quiet: 0, tokens: 0 };
    responses['POST /api/jobs/learn/run'] = { id: 'r9' };
    const status = {
      jobs: [
        { name: 'scan', cron: '*/10 * * * *', paused: false, running: false, next: '2026-11-28T22:10:00Z' },
        { name: 'learn', cron: '15 * * * *', paused: false, running: false, next: '2026-11-28T22:15:00Z' },
      ],
    };
    const onOpenSettings = vi.fn();
    render(<Runs status={status as never} onOpenSettings={onOpenSettings} />);
    expect((await screen.findByText(/^Next: Learning/)).textContent).not.toMatch(/then/);
    expect(screen.queryByRole('group', { name: 'Learning' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    const learn = screen.getByRole('group', { name: 'Learning' });
    expect(learn.textContent).toContain('Every hour');
    // Run now says what the run found, from its log.
    responses['POST /api/jobs/learn/run'] = { id: 'r1', task: 'learn', status: 'done', learned: { new: [rule('a'), rule('b'), rule('c')], more: [] } };
    fireEvent.click(within(learn).getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/jobs/learn/run')).toBe(true));
    expect(await within(learn).findByText('Done: 3 suggestions found.')).toBeTruthy();
    fireEvent.click(within(learn).getByRole('button', { name: 'Settings' }));
    expect(onOpenSettings).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Hide schedule' }));
    expect(screen.queryByRole('group', { name: 'Learning' })).toBeNull();
  });

  it('leaves out checks that found nothing and filters to failures', async () => {
    responses['/api/runs'] = [run({ id: 'l1', task: 'learn', startedAt: '2026-11-23T10:00:00Z', agentCalled: true, output: learnLog })];
    responses['/api/activity'] = { runs: 26, failed: 1, quiet: 24, tokens: 182400 };
    render(<Runs />);
    expect(await screen.findByText('Read 1 new session · 3 new rules for your inbox')).toBeTruthy();
    const week = screen.getByRole('region', { name: 'Last 7 days' });
    expect([...week.querySelectorAll('dl > div')].map((d) => d.textContent)).toEqual(['Runs2', 'Tokens182k', 'Failures1']);
    expect(calls.some((c) => c.url === '/api/runs?limit=50&quiet=0')).toBe(true);
    expect(screen.queryByRole('group', { name: 'Type' })).toBeNull();
    fireEvent.click(screen.getByTitle('Show the failed runs'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/runs?limit=50&failed=1&quiet=0')).toBe(true));
  });

  it('searches runs as you type, marks the words found, and Clear filters empties the field', async () => {
    responses['/api/runs'] = [run({ id: 'u1', task: 'learn', startedAt: '2026-11-23T10:00:00Z', status: 'failed', error: 'keepic folder was refused' })];
    responses['/api/activity'] = { runs: 1, failed: 1, quiet: 0, tokens: 0 };
    render(<Runs />);
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search runs' }), { target: { value: 'keepic' } });
    await waitFor(() => expect(calls.some((c) => c.url.includes('q=keepic'))).toBe(true));
    expect(await screen.findByText('1 run with “keepic”')).toBeTruthy();
    expect(document.querySelector('.arow mark')?.textContent).toBe('keepic');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect((screen.getByRole('searchbox', { name: 'Search runs' }) as HTMLInputElement).value).toBe(''));
  });
});

describe('Apply page', () => {
  it('puts Apply at the top and keeps each diff folded until opened', async () => {
    responses['/api/applies'] = [];
    responses['/api/apply/plan'] = [
      { target: '/Users/dana/.claude/CLAUDE.md', kind: 'block', before: 'mine\n', after: 'mine\n<!-- justlikeme:start -->\n- rule\n<!-- justlikeme:end -->\n' },
      { target: '/Users/dana/.claude/skills/jlm-release', kind: 'skill-link', before: null, after: '/Users/dana/.justlikeme/skills/jlm-release' },
    ];
    responses['POST /api/apply'] = { applyId: 'a1', failed: [] };
    render(<Apply />);
    const apply = await screen.findByRole('button', { name: 'Apply 2 changes' });
    expect(screen.getByText('~/.claude/')).toBeTruthy();
    expect(screen.getByLabelText('3 lines added, 0 removed')).toBeTruthy();
    const details = document.querySelector('details.change') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    fireEvent.click(apply);
    expect(await screen.findByText(/Applied\. Your agents read these rules/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/apply')).toBe(true);
  });

  it('the same rule file in three or more projects is one row with their sum; an agent\'s own file is not folded in', async () => {
    responses['/api/applies'] = [];
    responses['/api/apply/plan'] = [
      ...['a', 'b', 'c'].map((x) => ({ target: `/Users/dana/${x}/CLAUDE.local.md`, kind: 'block', before: 'mine\n', after: 'mine\n- one\n- two\n' })),
      ...['a', 'b'].map((x) => ({ target: `/Users/dana/${x}/AGENTS.md`, kind: 'block', before: '', after: '- one\n' })),
      { target: '/Users/dana/.codex/AGENTS.md', kind: 'block', before: '', after: '- one\n' },
    ];
    render(<Apply />);
    const fold = (await screen.findByText('in 3 projects')).closest('details')!;
    expect(fold.open).toBe(false);
    expect(within(fold.querySelector('summary')!).getByLabelText('6 lines added, 0 removed')).toBeTruthy();
    expect(fold.querySelectorAll('details.change')).toHaveLength(3);
    expect(screen.queryByText(/in 2 projects/)).toBeNull();
    expect(screen.getByText('~/.codex/')).toBeTruthy();
  });

  it('Playbooks counts what is not applied yet on its button (the status), which opens the Apply page', async () => {
    responses['/api/playbooks'] = [];
    const refreshStatus = vi.fn();
    const onOpenApply = vi.fn();
    const { rerender } = render(<Playbooks waiting={{ n: 2, words: '2 rules' }} refreshStatus={refreshStatus} onOpenApply={onOpenApply} />);
    const button = screen.getByRole('button', { name: /^Apply to agents/ });
    fireEvent.click(button);
    expect(onOpenApply).toHaveBeenCalled();
    expect(button.getAttribute('title')).toBe('2 rules not applied yet');
    expect(button.querySelector('.count')!.textContent).toBe('2');
    // Applied: the status's event brings the count down.
    rerender(<Playbooks waiting={{ n: 0, words: '', known: true }} refreshStatus={refreshStatus} onOpenApply={onOpenApply} />);
    expect(button.querySelector('.count')).toBeNull();
    // Nothing to apply: disabled, saying why.
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('Your agents already have the latest rules.');
    // Not known yet (the status leaves the count out): left on.
    rerender(<Playbooks waiting={{ n: 0, words: '', known: false }} refreshStatus={refreshStatus} onOpenApply={onOpenApply} />);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button.getAttribute('title')).toBeNull();
  });
});

describe('Apply page: what goes out', () => {
  const rule = (id: string, text: string, type = 'rule') => ({ id, domain: 'workstyle', type, scope: 'global', text, evidenceIds: [], confidence: 0.9, updatedAt: 'x' });
  const plan = [
    { target: '/Users/dana/.claude/CLAUDE.md', kind: 'block', before: 'a', after: 'b', agent: 'claude' },
    { target: '/Users/dana/.copilot/copilot-instructions.md', kind: 'block', before: 'a', after: 'b', agent: 'copilot' },
    { target: '/Users/dana/.justlikeme/skills/jlm-workstyle', kind: 'file', before: 'a', after: 'b', agent: 'shared' },
  ];
  const going = (r: object, change: string, agents = ['claude', 'copilot']) => ({ rule: r, change, agents });
  const out = (o: { going?: object[]; removing?: object[]; held?: object[] }) => ({ going: [], removing: [], held: [], ...o });
  const setup = (outgoing: object = out({ going: [going(rule('r1', 'Ask before pushing', 'redline'), 'new'), going(rule('r2', 'Plan first'), 'changed', ['copilot'])] })) => {
    responses['/api/applies'] = [];
    responses['GET /api/apply/plan'] = plan;
    responses['GET /api/apply/rules'] = outgoing;
    responses['GET /api/config'] = { agents: { claude: { rules: true }, copilot: { rules: true }, codex: { rules: false } } };
    render(<Apply />);
  };

  it('lists the rules going out, new or changed; Delete asks, then deletes the rule and asks what goes out again', async () => {
    setup();
    const rules = await screen.findByRole('heading', { name: /Adding to your agents/ });
    expect(rules.textContent).toContain('2');
    expect(screen.getByText('Ask before pushing').closest('li')!.className).toContain('is-redline');
    expect(screen.getByText(/Changed since it reached your agents · To GitHub Copilot/)).toBeTruthy();
    expect(screen.getByText(/New · To Claude Code, GitHub Copilot/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete: Ask before pushing' }));
    expect(screen.getByRole('group', { name: 'Delete this rule?' })).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    const plans = calls.filter((c) => c.url === '/api/apply/rules').length;
    responses['GET /api/apply/rules'] = out({ going: [going(rule('r2', 'Plan first'), 'changed')] });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/rules/r1/delete')).toBe(true));
    await waitFor(() => expect(screen.queryByText('Ask before pushing')).toBeNull());
    expect(calls.filter((c) => c.url === '/api/apply/rules').length).toBe(plans + 1);
    // Cancel leaves the rule.
    fireEvent.click(screen.getByRole('button', { name: 'Delete: Plan first' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Delete: Plan first' })).toBeTruthy();
  });

  it('an error working out the changes goes away once they are worked out', async () => {
    responses['/api/applies'] = [];
    responses['GET /api/apply/plan'] = { __status: 409, error: 'macOS is asking about a folder' };
    const { rerender } = render(<Apply waiting={0} />);
    await screen.findByText('macOS is asking about a folder');
    responses['GET /api/apply/plan'] = plan;
    rerender(<Apply waiting={1} />);
    await waitFor(() => expect(screen.queryByText('macOS is asking about a folder')).toBeNull());
    expect(screen.getByRole('heading', { name: /Files/ })).toBeTruthy();
  });

  it('Edit rewords a rule in place and asks what goes out again', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: Plan first' }));
    const box = screen.getByRole('textbox', { name: 'Rule text' });
    fireEvent.change(box, { target: { value: 'Plan first, then build' } });
    responses['GET /api/apply/rules'] = out({ going: [going(rule('r2', 'Plan first, then build'), 'changed')] });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/rules/r2')?.body).toEqual({ text: 'Plan first, then build' }));
    expect(await screen.findByText('Plan first, then build')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Rule text' })).toBeNull();
  });

  it('Hold back keeps a rule out of the apply, listed as held back; Send to agents puts it back', async () => {
    setup();
    responses['GET /api/apply/rules'] = out({ going: [going(rule('r2', 'Plan first'), 'changed')], held: [{ ...rule('r1', 'Ask before pushing', 'redline'), held: true }] });
    fireEvent.click(await screen.findByRole('button', { name: 'Hold back: Ask before pushing' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/rules/r1')?.body).toEqual({ held: true }));
    const held = await screen.findByRole('heading', { name: /Held back/ });
    expect(held.textContent).toContain('1');
    expect(screen.getByRole('heading', { name: /Adding to your agents/ }).textContent).toContain('1');
    expect(screen.getByText('Ask before pushing').closest('li')!.className).toContain('is-held');
    responses['GET /api/apply/rules'] = out({ going: [going(rule('r1', 'Ask before pushing', 'redline'), 'new'), going(rule('r2', 'Plan first'), 'changed')] });
    fireEvent.click(screen.getByRole('button', { name: 'Send to agents: Ask before pushing' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT' && c.url === '/api/rules/r1').map((c) => c.body)).toEqual([{ held: true }, { held: false }]));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Held back/ })).toBeNull());
  });

  it('names the agents written for (not the shared skill source); stopping one asks, then turns its rules off', async () => {
    setup();
    await screen.findByText('Written for');
    expect(screen.getByRole('button', { name: 'Stop giving Claude Code your rules' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop giving Codex your rules' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop giving GitHub Copilot your rules' }));
    expect(screen.getByText('Stop giving GitHub Copilot your rules?')).toBeTruthy();
    responses['GET /api/config'] = { agents: { claude: { rules: true }, copilot: { rules: false } } };
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/config')?.body).toEqual({ agents: { copilot: { rules: false } } }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop giving GitHub Copilot your rules' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Stop giving Claude Code your rules' })).toBeTruthy();
  });

  it('with no rule changes (only skills or files) the rules list is left out; the files are listed', async () => {
    setup(out({}));
    await screen.findByText('Written for');
    expect(screen.queryByRole('heading', { name: /Adding to your agents/ })).toBeNull();
    expect(screen.getByRole('heading', { name: /Files/ }).textContent).toContain('3');
    expect(screen.getByRole('button', { name: 'Apply 3 changes' })).toBeTruthy();
  });

  it('counts the apply in rules, as the sidebar does, with a summary of what goes out, comes out and which files', async () => {
    setup(out({ going: [going(rule('r1', 'Ask before pushing'), 'new')], removing: [{ text: 'Plan', agents: ['claude'], why: [{ kind: 'old' }] }] }));
    expect(await screen.findByRole('button', { name: 'Apply 2 rules' })).toBeTruthy();
    const summary = screen.getByLabelText('What this apply changes');
    expect(summary.textContent).toBe('Adding: 1 rule · Removing: 1 rule · 3 files');
  });

  it('lists what comes out of which agents: a held rule, or an old wording', async () => {
    setup(out({ removing: [{ text: 'Ask before pushing', rule: { ...rule('r1', 'Ask before pushing'), held: true }, agents: ['copilot'], why: [{ kind: 'held' }] }, { text: 'Plan', agents: ['claude', 'copilot'], why: [{ kind: 'old' }] }, { text: 'Test on iOS', rule: rule('r2', 'Test on iOS'), agents: ['codex'], why: [{ kind: 'missing', projects: ['/Users/dana/code/shop'] }] }] }));
    const head = await screen.findByRole('heading', { name: /Removing from your agents/ });
    expect(head.textContent).toContain('3');
    expect(screen.getByText('Project folder not found: shop · From Codex').getAttribute('title')).toBe('~/code/shop');
    expect(screen.getByText('Held back · From GitHub Copilot')).toBeTruthy();
    expect(screen.getByText('Old wording or a deleted rule · From Claude Code, GitHub Copilot')).toBeTruthy();
  });
});

describe('Apply page: repeats and contradictions', () => {
  const rule = (id: string, text: string, type = 'rule') => ({ id, domain: 'workstyle', type, scope: 'global', text, evidenceIds: [], confidence: 0.9, updatedAt: 'x' });
  const merge = { id: 'm1', rules: [rule('r1', 'Audit the change'), rule('r2', 'Audit after a change')], text: 'After every change, audit it', type: 'procedure', scope: 'global' };
  const clash = { id: 'c1', rules: [rule('r3', 'Commit and push'), rule('r4', 'Never push unless told', 'redline')], why: 'One pushes on every commit.' };
  const setup = (o: object) => {
    responses['/api/applies'] = [];
    responses['GET /api/apply/plan'] = [];
    responses['GET /api/overlaps'] = { merges: [], clashes: [], uncompared: 0, ...o };
    render(<Apply />);
  };

  it('merges with the wording as edited, or keeps the rules separate', async () => {
    setup({ merges: [merge] });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merged rule' }), { target: { value: 'Audit it, then fix it' } });
    expect(screen.getByText('Audit after a change')).toBeTruthy();
    responses['POST /api/overlaps/m1/merge'] = { __status: 404, error: 'these rules have changed' };
    fireEvent.click(screen.getByRole('button', { name: 'Merge 2 rules' }));
    expect(await screen.findByText('these rules have changed')).toBeTruthy();
    responses['GET /api/overlaps'] = { merges: [], clashes: [], uncompared: 1 };
    responses['POST /api/overlaps/m1/merge'] = rule('r1', 'Audit it, then fix it');
    fireEvent.click(screen.getByRole('button', { name: 'Merge 2 rules' }));
    await waitFor(() => expect(lastWrite()).toMatchObject({ url: '/api/overlaps/m1/merge', body: { text: 'Audit it, then fix it' } }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Merged rule' })).toBeNull());
  });

  it('a contradiction says why; either rule can be changed there, or both kept', async () => {
    setup({ clashes: [clash] });
    expect(await screen.findByText('One pushes on every commit.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit: Commit and push' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep both as they are' }));
    await waitFor(() => expect(lastWrite()?.url).toBe('/api/overlaps/c1/keep'));
  });

  it('rules not checked yet: Check now compares them, and says why when it cannot', async () => {
    setup({ uncompared: 2 });
    expect(await screen.findByText('2 rules not checked yet for repeats and contradictions.')).toBeTruthy();
    responses['POST /api/overlaps/compare'] = { ok: false, reason: 'running' };
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('Learning is already running. Try again when it finishes.')).toBeTruthy();
    responses['POST /api/overlaps/compare'] = { ok: false, reason: 'failed', error: 'timeout: no answer in 300 s', problem: { kind: 'timeout', message: 'no answer in 300 s', next: NEXT_STEP.timeout } };
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(`${NEXT_STEP.timeout} no answer in 300 s`));
    responses['POST /api/overlaps/compare'] = { ok: true };
    responses['GET /api/overlaps'] = { merges: [merge], clashes: [], uncompared: 0 };
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByRole('textbox', { name: 'Merged rule' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
  });
});

describe('Playbooks: All', () => {
  it('opens on every rule, area by area, and the name in a heading opens that playbook', async () => {
    const rule = (id: string, domain: string, text: string) => ({ id, domain, type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x' });
    responses['/api/playbooks'] = [
      { domain: 'release', title: 'Release', markdown: '', rules: [rule('r1', 'release', 'Release notes are concise')] },
      { domain: 'ai', title: 'AI features', markdown: '', rules: [] },
      { domain: 'workstyle', title: 'Work style', markdown: '', rules: [rule('r2', 'workstyle', 'Ask before pushing'), rule('r3', 'workstyle', 'Plan first')] },
    ];
    render(<Playbooks />);
    const nav = await screen.findByRole('navigation', { name: 'Playbooks' });
    expect(within(nav).getByRole('button', { name: /All/ }).getAttribute('aria-current')).toBe('true');
    expect(within(nav).getByRole('button', { name: /All/ }).textContent).toContain('3');
    expect(screen.getByText('Release notes are concise')).toBeTruthy();
    expect(screen.getByText('Plan first')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /AI features/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    const heading = screen.getByRole('heading', { name: 'Work style 2' });
    fireEvent.click(within(heading).getByRole('button', { name: 'Work style' }));
    expect(await screen.findByRole('button', { name: 'Edit all Rules' })).toBeTruthy();
    expect(screen.queryByText('Release notes are concise')).toBeNull();
  });
});

describe('Playbooks: holding a rule back', () => {
  it('a held rule says so and can be sent again; any other can be held back', async () => {
    const rule = (id: string, text: string, held?: true) => ({ id, domain: 'workstyle', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...(held ? { held } : {}) });
    responses['/api/playbooks'] = [{ domain: 'workstyle', title: 'Work style', markdown: '', rules: [rule('r1', 'Ask before pushing', true), rule('r2', 'Plan first')] }];
    render(<Playbooks />);
    const row = (await screen.findByText('Ask before pushing')).closest('li')!;
    expect(row.className).toContain('is-held');
    expect(within(row).getByText('Held back')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Send to agents' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/rules/r1')?.body).toEqual({ held: false }));
    fireEvent.click(within(screen.getByText('Plan first').closest('li')!).getByRole('button', { name: 'Hold back' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/rules/r2')?.body).toEqual({ held: true }));
  });
});

describe('Playbooks: editing one section', () => {
  const r = (id: string, type: string, text: string, scope = 'global') => ({ id, domain: 'release', type, scope, text, evidenceIds: [], confidence: 0.9, updatedAt: 'x' });
  const pb = {
    domain: 'release', title: 'Release', covers: '', when: '', core: true, markdown: '',
    rules: [r('r1', 'rule', 'Notes are concise'), r('r2', 'rule', 'Thank users'), r('p1', 'procedure', 'Bump the version'), r('p2', 'procedure', 'Build with the script')],
  };
  const open = async () => {
    responses['/api/playbooks'] = [pb];
    render(<Playbooks />);
    fireEvent.click(await screen.findByRole('button', { name: /^Release \d/ }));
  };
  const saved = () => calls.find((c) => c.method === 'PUT')?.body as { rules: { id?: string; text: string; scope: string }[] } | undefined;

  it('shows each rule as its own row with no ids or notes, and saves text and scope as data', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Edit all Rules' }));
    const group = screen.getByRole('group', { name: 'Editing Rules' });
    const first = within(group).getByLabelText('Rule 1') as HTMLTextAreaElement;
    expect(first.value).toBe('Notes are concise');
    expect(group.textContent).not.toMatch(/jlm:|<!--|r1/);
    fireEvent.change(first, { target: { value: 'Notes are short' } });
    fireEvent.click(within(group).getByRole('button', { name: 'Remove rule 2' }));
    fireEvent.click(within(group).getByRole('button', { name: 'Add a rule' }));
    fireEvent.change(within(group).getByLabelText('Rule 2'), { target: { value: 'Mention the main fix first' } });
    fireEvent.click(within(group).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved()).toBeTruthy());
    expect(calls.find((c) => c.method === 'PUT')!.url).toMatch(/\/api\/playbooks\/release\/sections\/rule$/);
    // The kept rule carries its id (out of sight) so its history stays; the new one has none.
    expect(saved()!.rules).toEqual([{ id: 'r1', text: 'Notes are short', scope: 'global' }, { text: 'Mention the main fix first', scope: 'global' }]);
  });

  it("keeps a rule's path patterns when saving, and shows them on its chip", async () => {
    responses['/api/playbooks'] = [{ ...pb, rules: [{ ...r('r1', 'rule', 'Notes are concise'), paths: ['docs/**'] }] }];
    render(<Playbooks />);
    fireEvent.click(await screen.findByRole('button', { name: /^Release \d/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit all Rules' }));
    const group = screen.getByRole('group', { name: 'Editing Rules' });
    expect(within(group).getByRole('button', { name: /Applies to/ }).textContent).toContain('docs/**');
    fireEvent.click(within(group).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved()).toBeTruthy());
    expect(saved()!.rules).toEqual([{ id: 'r1', text: 'Notes are concise', scope: 'global', paths: ['docs/**'] }]);
  });

  it('procedures are numbered steps that can be reordered', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Edit all Procedures' }));
    const group = screen.getByRole('group', { name: 'Editing Procedures' });
    expect((within(group).getByLabelText('Step 1') as HTMLTextAreaElement).value).toBe('Bump the version');
    expect((within(group).getByRole('button', { name: 'Move step 1 up' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(group).getByRole('button', { name: 'Move step 2 up' }));
    expect((within(group).getByLabelText('Step 1') as HTMLTextAreaElement).value).toBe('Build with the script');
    fireEvent.click(within(group).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved()!.rules.map((x) => x.id)).toEqual(['p2', 'p1']));
  });

  it('an empty section is offered as Add and opens with one blank row; blank rows are not saved', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Red lines' }));
    const group = screen.getByRole('group', { name: 'Editing Red lines' });
    fireEvent.change(within(group).getByLabelText('Rule 1'), { target: { value: 'Never push without asking' } });
    fireEvent.click(within(group).getByRole('button', { name: 'Add a rule' }));
    fireEvent.click(within(group).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved()!.rules).toEqual([{ text: 'Never push without asking', scope: 'global' }]));
    expect(calls.find((c) => c.method === 'PUT')!.url).toMatch(/sections\/redline$/);
  });

  it('removing a row moves focus to the row now in its place; Escape in a scope panel closes only the panel', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Edit all Rules' }));
    const group = screen.getByRole('group', { name: 'Editing Rules' });
    fireEvent.click(within(group).getByRole('button', { name: 'Remove rule 1' }));
    await waitFor(() => expect(document.activeElement).toBe(within(group).getByLabelText('Rule 1')));
    expect((document.activeElement as HTMLTextAreaElement).value).toBe('Thank users');
    fireEvent.click(within(group).getByRole('button', { name: /Applies to/ }));
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Applies to' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('group', { name: 'Editing Rules' })).toBeTruthy();
  });

  it('Escape in the editor cancels without saving', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Edit all Rules' }));
    fireEvent.keyDown(screen.getByLabelText('Rule 1'), { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Editing Rules' })).toBeNull();
    expect(saved()).toBeUndefined();
  });
});

describe('Playbooks: one rule at a time', () => {
  const rule = (id: string, text: string) => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: ['e1'], confidence: 0.8, updatedAt: 'x' });
  const setup = () => {
    responses['/api/playbooks'] = [{ domain: 'release', title: 'Release', markdown: '', rules: [rule('r1', 'Release notes are concise'), rule('r2', 'Bump the build number')] }];
    render(<Playbooks />);
  };

  it('edits a rule in place and saves only its text', async () => {
    setup();
    const row = (await screen.findByText('Release notes are concise')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const box = within(row).getByLabelText('Rule text');
    expect((within(row).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'Release notes are concise and thank users' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/rules/r1')!.body).toEqual({ text: 'Release notes are concise and thank users' }));
    // The list reloads after the save.
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/playbooks').length).toBeGreaterThan(1));
  });

  it('editing shows scope and playbook above Save; moving to another playbook saves with the rest', async () => {
    setup();
    const row = (await screen.findByText('Release notes are concise')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const edit = row.querySelector('.edit') as HTMLElement;
    // Scope and playbook sit inside the edit area, before its buttons; the read-only line is hidden meanwhile.
    const fields = edit.querySelector('.edit-fields')!;
    expect(fields.compareDocumentPosition(within(edit).getByRole('button', { name: 'Save' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.querySelector('.rule-meta')).toBeNull();
    const pick = within(edit).getByRole('combobox', { name: 'Playbook' });
    expect(pick.textContent).toBe(playbookTitle('release'));
    choose(pick, playbookTitle('voice'));
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/rules/r1')!.body).toEqual({ domain: 'voice' }));
  });

  it('asks in place before deleting, and Cancel keeps the rule', async () => {
    setup();
    const row = (await screen.findByText('Bump the build number')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    const ask = within(row).getByRole('group', { name: 'Delete this rule?' });
    expect(ask.textContent).toMatch(/won't be suggested again/);
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(within(row).queryByRole('group', { name: 'Delete this rule?' })).toBeNull();
    expect(calls.some((c) => c.url.endsWith('/delete'))).toBe(false);
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(within(row).getByRole('group', { name: 'Delete this rule?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/rules/r2/delete')).toBe(true));
  });
});

describe('tildify', () => {
  it('shows the home folder as ~ and leaves other paths alone', () => {
    expect(tildify('/Users/dana/code/app')).toBe('~/code/app');
    expect(tildify('/home/dana')).toBe('~');
    expect(tildify('/private/tmp/x')).toBe('/private/tmp/x');
    expect(tildify('/Users')).toBe('/Users');
  });
});

describe('Onboarding learn step', () => {
  it('says it is combining rules once every message is read, instead of looking stuck at N of N', async () => {
    const { Onboarding } = await import('../src/pages/Onboarding');
    const learning = { done: 1378, total: 1378, running: true };
    responses['POST /api/distill'] = { busy: true };
    responses['/api/status'] = { ...status(), onboarded: false, learning };
    render(<Onboarding agents={status().agents} learning={learning} onDone={() => {}} recheck={() => {}} />);
    expect(await screen.findByText('Read all 1378 messages. Combining similar rules…')).toBeTruthy();
    expect(screen.queryByText('Read 1378 of 1378 messages')).toBeNull();
  });
});

describe('Onboarding last step: your playbooks', () => {
  it('Finish ends setup: nothing is reviewed or written into agent files there', async () => {
    const { Onboarding } = await import('../src/pages/Onboarding');
    responses['/api/playbooks/starting'] = { suggestions: [], playbooks: [] };
    const onDone = vi.fn();
    render(<Onboarding agents={status().agents} learning={{ done: 10, total: 10, running: false }} onDone={onDone} recheck={() => {}} />);
    expect(await screen.findByText('Step 3 of 3')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.url)).toEqual(['/api/playbooks/starting', '/api/onboarded']);
  });

  it('stays open with the error when setup could not be finished, and Finish works again', async () => {
    const { Onboarding } = await import('../src/pages/Onboarding');
    responses['/api/playbooks/starting'] = { suggestions: [], playbooks: [] };
    responses['POST /api/onboarded'] = { __status: 500, error: 'disk full' };
    const onDone = vi.fn();
    render(<Onboarding agents={status().agents} learning={{ done: 1, total: 1, running: false }} onDone={onDone} recheck={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(await screen.findByText('disk full')).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    delete responses['POST /api/onboarded'];
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});

describe('QuoteList', () => {
  it('a quote that is gone is left out, but any other failure is shown, not passed off as no quotes', async () => {
    const { QuoteList } = await import('../src/components/EvidenceDrawer');
    responses['/api/evidence/e1'] = { __status: 404, error: 'not found' };
    const { unmount } = render(<QuoteList ids={['e1']} />);
    expect(await screen.findByText(/No quotes left/)).toBeTruthy();
    unmount();
    responses['/api/evidence/e1'] = { __status: 500, error: 'database is locked' };
    render(<QuoteList ids={['e1']} />);
    expect(await screen.findByText('database is locked')).toBeTruthy();
  });
});

describe('EvidenceDrawer pasted text', () => {
  it('highlights only what the user typed and folds what they pasted', async () => {
    const { EvidenceDrawer } = await import('../src/components/EvidenceDrawer');
    responses['/api/evidence/e1'] = {
      id: 'e1', kind: 'prompt', project: '/p/keepic', ts: '2026-11-20T00:00:00Z', ref: '',
      text: 'keep this short\n\n<pasted_content id="474a">\nDONE this session:\n- 70 vision tokens\n</pasted_content id="474a">',
    };
    render(<EvidenceDrawer ids={['e1']} rule="Keep it short" onClose={() => {}} />);
    const mark = await screen.findByText('keep this short');
    expect(mark.tagName).toBe('MARK');
    expect(screen.getByText('Pasted text, 2 lines')).toBeTruthy();
    expect(document.body.textContent).not.toContain('<pasted_content');
  });
});

describe('Sessions: a timeline with search and filters', () => {
  const row = (over: object) => ({ agent: 'claude-code', project: '/w/app', startedAt: '2026-11-20T10:00:00Z', endedAt: '2026-11-20T11:00:00Z', prompts: 2, firstPrompt: null, title: null, leftOut: null, hit: null, ...over });
  const page = (sessions: object[], over: object = {}) => ({
    sessions,
    total: sessions.length,
    projects: [{ project: '/w/app', sessions: 2, leftOut: false, lastAt: '' }, { project: '/w/site', sessions: 1, leftOut: false, lastAt: '' }],
    agents: ['claude', 'codex'],
    exclusions: [],
    ...over,
  });

  it("names each session by Claude Code's title or its first words, and opens one to show everything said", async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([
      row({ id: 's1', firstPrompt: '<pasted_content id="a">\nlog\n</pasted_content id="a">\nfix the release build\nmore' }),
      row({ id: 's2', agent: 'codex', startedAt: '2026-11-19T10:00:00Z', endedAt: '', prompts: 0 }),
      row({ id: 's3', project: '/w/site', title: 'Landing page copy', startedAt: '2026-11-18T10:00:00Z', endedAt: '' }),
    ]);
    responses['/api/sessions/s1'] = {
      id: 's1', agent: 'claude-code', project: '/w/app', startedAt: '2026-11-20T10:00:00Z', endedAt: '2026-11-20T11:00:00Z', title: 'Release build fix',
      prompts: [{ id: 'e1', ts: '2026-11-20T10:00:00Z', text: 'fix the release build' }, { id: 'e2', ts: '2026-11-20T10:05:00Z', text: 'then ship it', context: '…Build passed. Want me to ship?' }],
    };
    render(<Sessions />);
    expect(await screen.findByText('Untitled session')).toBeTruthy();
    expect(screen.getByText('Landing page copy')).toBeTruthy();
    expect(screen.getByText('3 sessions')).toBeTruthy();
    fireEvent.click(screen.getByText('fix the release build'));
    const drawer = await screen.findByRole('dialog', { name: 'Session' });
    expect(await within(drawer).findByRole('heading', { name: 'Release build fix' })).toBeTruthy();
    expect(within(drawer).getByText('then ship it')).toBeTruthy();
    expect(within(drawer).getByText('cd "/w/app" && claude --resume s1')).toBeTruthy();
    const agentSaid = within(drawer).getByRole('button', { expanded: false });
    expect(agentSaid.textContent).toContain('Build passed. Want me to ship?');
    fireEvent.click(agentSaid);
    expect(agentSaid.getAttribute('aria-expanded')).toBe('true');
    expect(within(drawer).getByText(/2 things you said/)).toBeTruthy();
  });

  it('filters by several agents from one dropdown, and All agents clears it', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([row({ id: 's1' }), row({ id: 's2', agent: 'copilot' })], { agents: ['claude-code', 'codex', 'copilot', 'opencode'] });
    render(<Sessions />);
    const button = await screen.findByRole('button', { name: /Agents: All agents/ });
    expect(screen.queryByRole('radiogroup', { name: 'Agent' })).toBeNull();
    fireEvent.click(button);
    const menu = screen.getByRole('group', { name: 'Agents' });
    expect(within(menu).getAllByRole('checkbox').map((c) => c.closest('label')!.textContent)).toEqual(['All agents', 'Claude Code', 'Codex', 'GitHub Copilot', 'OpenCode']);
    fireEvent.click(within(menu).getByLabelText('Claude Code'));
    fireEvent.click(within(menu).getByLabelText('GitHub Copilot'));
    await waitFor(() => expect(calls.at(-1)!.url).toContain(`agent=${encodeURIComponent('claude-code,copilot')}`));
    expect(screen.getByRole('button', { name: /Agents: Claude Code, GitHub Copilot/ })).toBeTruthy();
    fireEvent.click(within(menu).getByLabelText('All agents'));
    await waitFor(() => expect(calls.at(-1)!.url).not.toContain('agent='));
    expect((within(menu).getByLabelText('All agents') as HTMLInputElement).checked).toBe(true);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Agents' })).toBeNull();
  });

  it('filters by several projects from the same kind of dropdown', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([row({ id: 's1' }), row({ id: 's2', project: '/w/site' })]);
    render(<Sessions />);
    fireEvent.click(await screen.findByRole('button', { name: /Projects: All projects/ }));
    const menu = screen.getByRole('group', { name: 'Projects' });
    expect(within(menu).getAllByRole('checkbox').map((c) => c.closest('label')!.textContent)).toEqual(['All projects', 'app (2)', 'site (1)']);
    fireEvent.click(within(menu).getByLabelText('app (2)'));
    await waitFor(() => expect(calls.at(-1)!.url).toContain(`project=${encodeURIComponent('/w/app')}`));
    // One project chosen: its bar (where it is, leave it out) shows.
    expect(await screen.findByRole('button', { name: 'Leave this project out' })).toBeTruthy();
    // Choosing every project is the same as all of them.
    fireEvent.click(within(menu).getByLabelText('site (1)'));
    const lastList = () => [...calls].reverse().find((c) => c.url.startsWith('/api/sessions?'))!.url;
    await waitFor(() => expect(new URL(lastList(), 'http://x').searchParams.getAll('project')).toEqual([]));
    expect((within(menu).getByLabelText('All projects') as HTMLInputElement).checked).toBe(true);
  });

  it('a repository is one entry: choosing it, or leaving it out, covers every folder its sessions ran in', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    const paths = ['/w/keepic', '/w/keepic/docs', '/old/keepic'];
    responses['/api/sessions'] = page([row({ id: 's1', project: '/w/keepic/docs' })], {
      projects: [{ project: '/w/keepic', paths, sessions: 4, leftOut: false, lastAt: '' }, { project: '/w/site', paths: ['/w/site'], sessions: 1, leftOut: false, lastAt: '' }],
    });
    render(<Sessions />);
    fireEvent.click(await screen.findByRole('button', { name: /Projects: All projects/ }));
    const menu = screen.getByRole('group', { name: 'Projects' });
    expect(within(menu).getAllByRole('checkbox').map((c) => c.closest('label')!.textContent)).toEqual(['All projects', 'keepic (4)', 'site (1)']);
    fireEvent.click(within(menu).getByLabelText('keepic (4)'));
    const lastList = () => [...calls].reverse().find((c) => c.url.startsWith('/api/sessions?'))!.url;
    await waitFor(() => expect(new URL(lastList(), 'http://x').searchParams.getAll('project')).toEqual(paths));
    // Leaving out says first what it does, counting the rules only for this project (they stop reaching it).
    responses['/api/playbooks'] = [{ rules: [{ scope: 'project:/w/keepic' }, { scope: 'project:/w/site|/old/keepic' }, { scope: 'global' }] }];
    fireEvent.click(await screen.findByRole('button', { name: 'Leave this project out' }));
    expect(await screen.findByText(/2 rules only for this project stay in your playbooks, but stop reaching it/)).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/exclusions')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Leave it out' }));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/exclusions').map((c) => (c.body as { value: string }).value)).toEqual(paths));
  });

  it('a Cursor session has no terminal resume command', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([row({ id: 'c1', agent: 'cursor', firstPrompt: 'never force-push' })]);
    responses['/api/sessions/c1'] = { id: 'c1', agent: 'cursor', project: '/w/app', startedAt: '2026-11-20T10:00:00Z', endedAt: '', title: null, prompts: [{ id: 'e1', ts: '2026-11-20T10:00:00Z', text: 'never force-push' }] };
    render(<Sessions />);
    fireEvent.click(await screen.findByText('never force-push'));
    const drawer = await screen.findByRole('dialog', { name: 'Session' });
    expect(await within(drawer).findByText(/Cursor, /)).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: 'Copy resume command' })).toBeNull();
  });

  it('searches as you type and marks the words in what matched', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([row({ id: 's1', firstPrompt: 'debug it' })]);
    responses['/api/sessions?q=auto+log&offset=0&limit=50'] = page([row({ id: 's1', firstPrompt: 'debug it', hit: 'right now the auto log still does not work' })]);
    render(<Sessions />);
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search sessions' }), { target: { value: 'auto log' } });
    await waitFor(() => expect(screen.getByText(/1 session with/)).toBeTruthy());
    const marks = [...document.querySelectorAll('.srow-hit mark')].map((m) => m.textContent);
    expect(marks).toEqual(['auto', 'log']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.queryByText(/with “/)).toBeNull());
  });

  it('leaves a session out with an undo in place, and filters to a project with its own leave-out control', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([row({ id: 's1', firstPrompt: 'ship it' }), row({ id: 's3', project: '/w/site', firstPrompt: 'copy' })]);
    responses['/api/sessions?project=%2Fw%2Fsite&offset=0&limit=50'] = page([row({ id: 's3', project: '/w/site', firstPrompt: 'copy' })]);
    responses['/api/sessions/s1'] = { id: 's1', agent: 'claude', project: '/w/app', startedAt: '', endedAt: '', title: null, prompts: [{ id: 'e1', ts: '', text: 'ship it' }] };
    render(<Sessions />);
    await screen.findByText('ship it');
    fireEvent.click(screen.getAllByRole('button', { name: 'Leave out' })[0]);
    const undo = await screen.findByRole('button', { name: 'Add back' });
    expect(calls.some((c) => c.url === '/api/exclusions' && JSON.stringify(c.body) === JSON.stringify({ kind: 'session', value: 's1', on: true }))).toBe(true);
    fireEvent.click(undo);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add back' })).toBeNull());
    expect(calls.some((c) => c.url === '/api/sessions/s1')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'site' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave this project out' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave it out' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/exclusions' && (c.body as { kind: string }).kind === 'project')).toBe(true));
  });

  it('a session in a left-out project offers adding the project back', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([row({ id: 's9', project: '/w/site', leftOut: 'project', prompts: 0 })], {
      projects: [{ project: '/w/site', sessions: 1, leftOut: true, lastAt: '' }],
    });
    render(<Sessions />);
    expect(await screen.findByText('Project left out')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add project back' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/exclusions' && JSON.stringify(c.body) === JSON.stringify({ kind: 'project', value: '/w/site', on: false }))).toBe(true));
  });

  it('leaving out a folder that holds other projects warns, naming them', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([row({ id: 's1', project: '/w/client' })], {
      projects: [
        { project: '/w/client', sessions: 2, leftOut: false, lastAt: '' },
        { project: '/w/client/api', sessions: 3, leftOut: false, lastAt: '' },
        { project: '/w/client/web', paths: ['/w/client/web', '/w/client/web/docs'], sessions: 1, leftOut: false, lastAt: '' },
        { project: '/w/clientele', sessions: 1, leftOut: false, lastAt: '' },
      ],
    });
    render(<Sessions />);
    fireEvent.click(await screen.findByRole('button', { name: /Projects: All projects/ }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Projects' })).getByLabelText(/^client \(2\)/));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave this project out' }));
    // A folder beside it whose name only starts the same (clientele) is not inside it.
    expect((await screen.findByRole('alert')).textContent).toMatch(/2 projects inside this folder are left out with it: api, web\./);
  });

  it('a project left out with the folder it is in says so, and adding it back names that folder', async () => {
    const { Sessions } = await import('../src/pages/Sessions');
    responses['/api/sessions'] = page([row({ id: 's9', project: '/w/client/site', leftOut: 'project', prompts: 0 })], {
      projects: [{ project: '/w/client/site', sessions: 1, leftOut: true, leftOutWith: '/w/client', lastAt: '' }, { project: '/w/app', sessions: 2, leftOut: false, lastAt: '' }],
    });
    render(<Sessions />);
    fireEvent.click(await screen.findByRole('button', { name: /Projects: All projects/ }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Projects' })).getByLabelText(/site \(left out\)/));
    expect(await screen.findByText('Left out with /w/client, the folder it is in: nothing in it is learned or written into.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add /w/client back' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/exclusions' && (c.body as { on: boolean }).on === false)).toBe(true));
  });
});

describe('Sidebar', () => {
  it('has Inbox, Playbooks and Apply, then Agents, Activity and Sessions, with no group titles; no Updates, Done for you or task pages', async () => {
    const { App } = await import('../src/App');
    responses['/api/status'] = status();
    responses['/api/config'] = { agent: 'claude', learnEveryHours: 4, catchUp: true };
    responses['/api/candidates'] = { pending: [], conflicts: [] };
    render(<App />);
    const rail = await screen.findByRole('navigation', { name: 'Main' });
    const names = within(rail).getAllByRole('button').map((b) => b.getAttribute('title'));
    expect(names).toEqual(['Inbox', 'Playbooks', 'Apply', 'Agents', 'Activity', 'Sessions', 'Settings']);
  });

  it('Learning settings live in Settings; Activity links there, and the sidebar opens Settings at General', async () => {
    const { App } = await import('../src/App');
    responses['/api/status'] = status();
    responses['/api/config'] = { agent: 'claude', scan: { since: '30d' }, github: { enabled: true, limit: 500 }, learnEveryHours: 4, catchUp: true, writeTrackedFiles: false, minConfidence: 0.5 };
    responses['/api/candidates'] = { pending: [], conflicts: [] };
    responses['/api/runs'] = [];
    render(<App />);
    const rail = await screen.findByRole('navigation', { name: 'Main' });
    fireEvent.click(within(rail).getByRole('button', { name: /Activity/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Schedule' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Learning' })).getByRole('button', { name: 'Settings' }));
    expect((await screen.findByRole('button', { name: 'Learning' })).getAttribute('aria-current')).toBe('page');
    expect(await screen.findByRole('radiogroup', { name: 'Review suggestions' })).toBeTruthy();
    fireEvent.click(within(rail).getByRole('button', { name: /Settings/ }));
    expect((await screen.findByRole('button', { name: 'General' })).getAttribute('aria-current')).toBe('page');
  });
  it('Apply carries the count of changes not applied yet and opens its page', async () => {
    const { App } = await import('../src/App');
    responses['/api/status'] = status([], 4);
    responses['/api/config'] = { agent: 'claude', learnEveryHours: 4, catchUp: true };
    responses['/api/candidates'] = { pending: [], conflicts: [] };
    responses['/api/apply/plan'] = [];
    render(<App />);
    const rail = await screen.findByRole('navigation', { name: 'Main' });
    const apply = within(rail).getByRole('button', { name: /Apply/ });
    expect(apply.querySelector('.count')?.textContent).toBe('4');
    expect(within(rail).getByRole('button', { name: /Playbooks/ }).querySelector('.count')).toBeNull();
    fireEvent.click(apply);
    expect(await screen.findByRole('heading', { name: 'Apply to your agents' })).toBeTruthy();
  });
  it('the Inbox badge counts decisions: suggestions plus rules not followed (stale ones sit folded, like covered)', async () => {
    const { App } = await import('../src/App');
    responses['/api/status'] = { ...status(), counts: { evidence: 0, pending: 2, rules: 5, notFollowed: 3, stale: 4 } };
    responses['/api/config'] = { agent: 'claude', learnEveryHours: 4, catchUp: true };
    responses['/api/candidates'] = { pending: [], conflicts: [] };
    render(<App />);
    const inbox = await within(await screen.findByRole('navigation', { name: 'Main' })).findByRole('button', { name: /Inbox/ });
    expect(inbox.querySelector('.count')?.textContent).toBe('5');
  });
});

describe('Drawer focus', () => {
  it('keeps Tab inside the drawer and gives focus back to what opened it', async () => {
    const { Drawer } = await import('../src/components/ui');
    const opener = document.createElement('button');
    opener.textContent = 'open';
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(<Drawer label="D" head={<h2>D</h2>} onClose={() => {}}><button>inside</button></Drawer>);
    const close = screen.getByRole('button', { name: 'Close' });
    const inside = screen.getByRole('button', { name: 'inside' });
    expect(document.activeElement).toBe(close);
    inside.focus();
    fireEvent.keyDown(inside, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(inside);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe('CandidateCard quotes from the Inbox list', () => {
  it('shows the count it was sent and asks for the quote ids only for the card shown', async () => {
    responses['/api/candidates/c1/evidence-ids'] = { ids: ['e1', 'e2'] };
    responses['/api/evidence/e1'] = { id: 'e1', kind: 'prompt', text: 'first thing said', project: '/p', ts: '2026-11-01', ref: 'x' };
    responses['/api/evidence/e2'] = { id: 'e2', kind: 'prompt', text: 'second thing said', project: '/p', ts: '2026-11-02', ref: 'x' };
    const { evidenceIds: _, ...c } = cand({ evidenceCount: 2 });
    render(<CandidateCard c={c as never} onChanged={() => {}} />);
    const chip = screen.getByRole('button', { name: /2 quotes/ });
    if (chip.getAttribute('aria-expanded') !== 'true') fireEvent.click(chip);
    expect(await screen.findByText(/second thing said/)).toBeTruthy();
    expect(calls.filter((x) => x.url === '/api/candidates/c1/evidence-ids')).toHaveLength(1);
  });
});

describe('Onboarding before learning', () => {
  it('says that secrets are taken out, and where to see and limit what it costs', async () => {
    const { LearnNotice } = await import('../src/pages/Onboarding');
    render(<LearnNotice />);
    expect(screen.getByRole('note').textContent).toMatch(/Secrets are taken out before.*Activity.*Settings → Learning/);
  });
});
