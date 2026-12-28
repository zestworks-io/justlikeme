/** Pages that stay open while things change elsewhere: what is shown follows, what was typed is kept. */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Rebuild } from '../src/components/LearningExtras';
import { LearningSettings } from '../src/components/LearningSettings';
import { MultiSelect } from '../src/components/MultiSelect';
import { forgetAgents } from '../src/components/AgentsSettings';
import { useConfig } from '../src/hooks/useConfig';
import { Apply } from '../src/pages/Apply';
import { Inbox } from '../src/pages/Inbox';
import { Agents } from '../src/pages/Agents';
import { Playbooks } from '../src/pages/Playbooks';
import { Runs } from '../src/pages/Runs';
import { Sessions } from '../src/pages/Sessions';
import { Settings } from '../src/pages/Settings';
import { FakeEventSource, calls, responses, useHarness } from './harness';

useHarness();

const cand = (id: string, over: object = {}) => ({ id, domain: 'design', type: 'rule', scope: 'global', text: `Rule ${id}`, evidenceIds: [], confidence: 1, status: 'pending', ...over });
const rule = (id: string, text: string) => ({ id, domain: 'workstyle', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.9, updatedAt: 'x' });
const book = (rules: object[], markdown = '') => ({ domain: 'workstyle', id: 'workstyle', title: 'Work style', covers: '', when: '', core: true, builtin: true, ownTitle: false, markdown, rules });
const writes = (method = 'POST') => calls.filter((c) => c.method === method);
/** Holds back every answer to `match` until its release is called, in any order. */
function hold(match: (url: string, method: string) => boolean) {
  const real = globalThis.fetch;
  const release: (() => void)[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const answer = await real(url, init);
    if (match(String(url), init.method ?? 'GET')) await new Promise<void>((done) => release.push(done));
    return answer;
  });
  return release;
}

describe('Inbox', () => {
  const open = (pending: object[]) => {
    responses['/api/candidates'] = { pending, conflicts: [] };
    responses['/api/playbook-suggestions'] = [];
    render(<Inbox status={null} refreshStatus={() => {}} />);
    return screen.findByRole('region', { name: 'Inbox items' });
  };
  const rows = () => [...screen.getByRole('region', { name: 'Inbox items' }).querySelectorAll('.inbox-row-text')].map((x) => x.textContent);
  const detail = () => screen.getByRole('complementary', { name: 'Selected item' });

  it('follows what is decided and learned elsewhere', async () => {
    await open([cand('a'), cand('b')]);
    responses['/api/candidates'] = { pending: [cand('b'), cand('c')], conflicts: [] };
    FakeEventSource.emit({ type: 'candidates' });
    await waitFor(() => expect(rows()).toEqual(['Rule b', 'Rule c']));
  });

  it('keeps the suggestion being edited, and its text, when it was decided elsewhere; saving then says so', async () => {
    await open([cand('a'), cand('b')]);
    fireEvent.click(within(detail()).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(detail()).getByLabelText('Rule text'), { target: { value: 'My wording' } });
    responses['/api/candidates'] = { pending: [cand('b')], conflicts: [] };
    FakeEventSource.emit({ type: 'candidates' });
    await waitFor(() => expect(rows()).toEqual(['Rule b']));
    expect((within(detail()).getByLabelText('Rule text') as HTMLTextAreaElement).value).toBe('My wording');
    responses['POST /api/candidates/a'] = { __status: 409, error: 'already decided' };
    fireEvent.click(within(detail()).getByRole('button', { name: 'Save and accept' }));
    expect(await screen.findByText('Already decided somewhere else, so nothing changed here.')).toBeTruthy();
    expect((within(detail()).getByLabelText('Rule text') as HTMLTextAreaElement).value).toBe('My wording');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(within(detail()).getByTestId('rule-text').textContent).toBe('Rule b'));
  });

  it('a suggestion refused for another reason says that reason', async () => {
    await open([cand('a')]);
    responses['POST /api/candidates/a'] = { __status: 409, error: 'contradicts an accepted rule: Use tabs' };
    fireEvent.click(within(detail()).getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('contradicts an accepted rule: Use tabs')).toBeTruthy();
  });

  it('rules no file can take now: says so and leads to why, without offering to apply', async () => {
    responses['/api/candidates'] = { pending: [], conflicts: [] };
    render(<Inbox status={{ agents: { claude: {} }, jobs: [], counts: { unapplied: 2, unappliedFiles: 0 } } as never} refreshStatus={() => {}} />);
    expect(await screen.findByText("The files they go into can't be written.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'See why' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /[Aa]pply/ })).toBeNull();
  });

  it('a key held down decides one suggestion, not every one after it', async () => {
    const list = await open([cand('a'), cand('b')]);
    const row = within(list).getByRole('button', { name: 'Rule a' });
    fireEvent.keyDown(row, { key: 'a', repeat: true });
    expect(writes()).toHaveLength(0);
    fireEvent.keyDown(row, { key: 'a' });
    await waitFor(() => expect(writes().map((c) => c.url)).toEqual(['/api/candidates/a']));
  });
});

describe('Playbooks: saving over a change made elsewhere', () => {
  const editSection = async () => {
    responses['GET /api/playbooks'] = [book([rule('r1', 'Plan first'), rule('r2', 'Ask first')])];
    render(<Playbooks target="workstyle" />);
    fireEvent.click(await screen.findByRole('button', { name: /^Edit all/ }));
    return screen.findByRole('group', { name: /^Editing/ });
  };

  it('a section says what it was opened with; a rule changed meanwhile is taken over, what was typed stays', async () => {
    const editor = await editSection();
    const [first] = within(editor).getAllByRole('textbox') as HTMLTextAreaElement[];
    fireEvent.change(first, { target: { value: 'Plan before building' } });
    responses['PUT /api/playbooks/workstyle/sections/rule'] = { __status: 409, error: 'changed' };
    responses['GET /api/playbooks'] = [book([rule('r1', 'Plan first'), rule('r2', 'Ask before pushing')])];
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
    expect((await within(editor).findByRole('alert')).textContent).toMatch(/^Not saved: a rule here changed/);
    expect(writes('PUT')[0].body).toMatchObject({ seen: ['r1', 'r2'], was: { r1: 'Plan first', r2: 'Ask first' } });
    expect((within(editor).getAllByRole('textbox') as HTMLTextAreaElement[]).map((x) => x.value)).toEqual(['Plan before building', 'Ask before pushing']);
    responses['PUT /api/playbooks/workstyle/sections/rule'] = { ok: true };
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: /^Editing/ })).toBeNull());
    expect(writes('PUT')[1].body).toMatchObject({ was: { r1: 'Plan first', r2: 'Ask before pushing' } });
  });

  it('a whole file changed meanwhile is refused, and the text stays', async () => {
    responses['GET /api/playbooks'] = [book([rule('r1', 'Plan first')], '- Plan first')];
    render(<Playbooks target="workstyle" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the whole file as text' }));
    const box = (await screen.findByLabelText('Playbook Markdown')) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '- Plan first, always' } });
    responses['PUT /api/playbooks/workstyle'] = { __status: 409, error: 'changed' };
    responses['GET /api/playbooks'] = [book([rule('r1', 'Plan first'), rule('r2', 'New')], '- Plan first\n- New')];
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Not saved: this file changed/)).toBeTruthy();
    expect(writes('PUT')[0].body).toEqual({ markdown: '- Plan first, always', was: '- Plan first' });
    expect(box.isConnected).toBe(true);
    expect(box.value).toBe('- Plan first, always');
  });
});

describe('Sessions', () => {
  const row = (id: string) => ({ id, agent: 'claude-code', project: '/w/app', startedAt: '2026-11-20T10:00:00Z', endedAt: '', prompts: 2, firstPrompt: null, title: `Session ${id}`, leftOut: null, hit: null });
  const app = { project: '/w/app', paths: ['/w/app', '/w/app/docs', '/old/app'], sessions: 2, leftOut: false };
  const lists = () => calls.filter((c) => c.url.startsWith('/api/sessions?')).map((c) => c.url);
  /** The page with one project chosen, asked to leave it out. */
  const leaveOut = async () => {
    responses['/api/sessions'] = { sessions: [row('s1')], total: 1, projects: [app, { project: '/w/site', sessions: 1, leftOut: false }], agents: ['claude-code'] };
    render(<Sessions />);
    fireEvent.click(await screen.findByRole('button', { name: /Projects: All projects/ }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Projects' })).getByLabelText('app (2)'));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave this project out' }));
    const ask = screen.getByRole('dialog', { name: 'Leave this project out' });
    const yes = within(ask).getByRole('button', { name: 'Leave it out' }) as HTMLButtonElement;
    await waitFor(() => expect(yes.disabled).toBe(false));
    return { ask, yes };
  };

  it('says when the last read of the sessions failed', async () => {
    responses['/api/sessions'] = { sessions: [], total: 0, projects: [], agents: [] };
    render(<Sessions scanError="disk full." />);
    expect(await screen.findByText('The last read of your sessions failed: disk full. It is tried again every 10 minutes.')).toBeTruthy();
  });

  it('leaving a project out reloads with the filters as they are by then', async () => {
    const { ask, yes } = await leaveOut();
    // Keyboard: the question takes the focus.
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Cancel' }));
    const release = hold((_u, m) => m === 'POST');
    fireEvent.click(yes);
    await waitFor(() => expect(release).toHaveLength(1));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'build' } });
    await waitFor(() => expect(lists().at(-1)).toContain('q=build'));
    const n = lists().length;
    for (let i = 0; i < app.paths.length; i++) {
      await waitFor(() => expect(release.length).toBeGreaterThan(i));
      await act(async () => release[i]());
    }
    await waitFor(() => expect(lists().length).toBeGreaterThan(n));
    expect(lists().at(-1)).toContain('q=build');
  });

  it('stops at the folder that fails, says which, and shows the list as it is now', async () => {
    const { yes } = await leaveOut();
    responses['POST /api/exclusions'] = { __status: 500, error: 'database is locked' };
    const n = lists().length;
    fireEvent.click(yes);
    expect(await screen.findByText('Stopped at /w/app: database is locked')).toBeTruthy();
    expect(writes()).toHaveLength(1);
    expect(lists().length).toBeGreaterThan(n);
  });
});

describe('Activity', () => {
  const run = (i: number, over: object = {}) => ({ id: `r${i}`, task: 'learn', status: 'done', startedAt: new Date(Date.UTC(2026, 10, 20, 12) - i * 60_000).toISOString(), ...over });
  const listed = () => document.querySelectorAll('.arow').length;
  const status = (lastRunAt: string) => ({ agents: { claude: {} }, counts: {}, jobs: [{ name: 'learn', cron: '15 * * * *', paused: false, running: false, lastRunAt }] }) as never;

  it('a run that ended elsewhere shows, and the older pages and the open run stay', async () => {
    responses['/api/activity'] = { runs: 0, failed: 0, quiet: 0, tokens: 0 };
    const all = Array.from({ length: 80 }, (_, i) => run(i + 1));
    responses['/api/runs'] = all.slice(0, 50);
    const { rerender } = render(<Runs status={status('a')} />);
    await waitFor(() => expect(listed()).toBe(50));
    responses['/api/runs'] = all.slice(50);
    fireEvent.click(screen.getByRole('button', { name: 'Show older runs' }));
    await waitFor(() => expect(listed()).toBe(80));
    fireEvent.click([...document.querySelectorAll('.arow-open')].at(-1)!);
    expect(await screen.findByRole('dialog', { name: 'Run' })).toBeTruthy();
    responses['/api/runs'] = [run(0), ...all.slice(0, 49)];
    rerender(<Runs status={status('b')} />);
    await waitFor(() => expect(listed()).toBe(81));
    expect(screen.getByRole('dialog', { name: 'Run' })).toBeTruthy();
  });
});

describe('Agents', () => {
  it("one agent's open review does not carry over to the next", async () => {
    forgetAgents();
    const agent = (key: string, name: string) => ({
      key, name, installed: true, learn: true, rules: true, targets: [{ path: '/h/CLAUDE.md', kind: 'block', rules: 1, pending: true }], lastAppliedAt: null, sessions: 0, lastSessionAt: null, runsLearning: false, readsFrom: '/x',
      problems: [{ id: 'changes-waiting', fixes: ['apply'] }],
    });
    responses['/api/config'] = { agent: 'claude', github: {}, scan: {} };
    responses['/api/agents'] = [agent('claude', 'Claude Code'), agent('cursor', 'Cursor')];
    responses['/api/agents/claude/previews'] = { '/h/CLAUDE.md': { before: 'old line', after: 'new line' } };
    render(<Agents />);
    const list = await screen.findByRole('navigation', { name: 'Your agents' });
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByText(/\+ new line/)).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: /Cursor/ }));
    expect(screen.queryByText(/\+ new line/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeTruthy();
  });
});

describe('Settings', () => {
  const cfg = { ui: {}, scan: { since: '90d' }, github: { enabled: false }, minConfidence: 0.5, agent: 'claude', review: 'ask', prompts: {} };

  it('a refused change says so wherever the page is scrolled, can be closed, and is undone', async () => {
    window.__JLM__ = { port: 1, token: 'tok', desktop: true };
    try {
      responses['GET /api/config'] = { ...cfg, remind: true };
      responses['PUT /api/config'] = { __status: 500, error: 'disk full' };
      render(<Settings />);
      const remind = (await screen.findByRole('checkbox', { name: 'Remind me when something waits for me' })) as HTMLInputElement;
      fireEvent.click(remind);
      expect((await screen.findByRole('alert')).textContent).toContain('Not saved: disk full');
      expect(remind.checked).toBe(true);
      expect(writes('PUT')[0].body).toEqual({ remind: false });
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      delete window.__JLM__;
    }
  });

  it('the reminder setting is only in the desktop app', async () => {
    responses['/api/config'] = cfg;
    render(<Settings />);
    await screen.findByRole('radio', { name: 'Dark' });
    expect(screen.queryByText('Remind me when something waits for me')).toBeNull();
  });

  it('of two quick changes, the first answer arriving last does not undo the second', async () => {
    responses['GET /api/config'] = { a: 0 };
    function Probe() {
      const c = useConfig();
      return <><output>{JSON.stringify(c.cfg)}</output><button onClick={() => void c.put({ a: 1 })}>one</button><button onClick={() => void c.put({ a: 2 })}>two</button></>;
    }
    render(<Probe />);
    await screen.findByText('{"a":0}');
    const release = hold((_u, m) => m === 'PUT');
    responses['PUT /api/config'] = { a: 1 };
    fireEvent.click(screen.getByText('one'));
    await waitFor(() => expect(release).toHaveLength(1));
    responses['PUT /api/config'] = { a: 2 };
    fireEvent.click(screen.getByText('two'));
    await waitFor(() => expect(release).toHaveLength(2));
    await act(async () => release[1]());
    await act(async () => release[0]());
    expect(await screen.findByText('{"a":2}')).toBeTruthy();
  });

  it('the sureness slider saves its last value when the page is left at once', async () => {
    const put = vi.fn(async () => null);
    const { unmount } = render(<LearningSettings cfg={cfg as never} put={put} status={null} refreshStatus={() => {}} />);
    fireEvent.change(document.getElementById('set-confidence')!, { target: { value: '0.8' } });
    expect(put).not.toHaveBeenCalled();
    unmount();
    expect(put).toHaveBeenCalledWith({ minConfidence: 0.8 }, expect.anything());
  });

  it('learning waiting for a usage limit is still on, and can be tried now; turned off, it cannot', async () => {
    const status = (o: object) => ({ agents: { claude: {}, codex: {} }, counts: {}, jobs: [{ name: 'learn', cron: '15 * * * *', running: false, ...o }] }) as never;
    const until = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const { rerender } = render(<LearningSettings cfg={cfg as never} put={async () => null} status={status({ paused: true, pausedUntil: until })} refreshStatus={() => {}} />);
    const on = () => (document.getElementById('set-learn') as HTMLInputElement).checked;
    expect(on()).toBe(true);
    expect(screen.getByText(/Waiting for your agent's usage limit, tries again/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Try now' }) as HTMLButtonElement).disabled).toBe(false);
    rerender(<LearningSettings cfg={cfg as never} put={async () => null} status={status({ paused: true, pauseReason: 'paused by user' })} refreshStatus={() => {}} />);
    expect(on()).toBe(false);
    expect((screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Rebuild from scratch', () => {
  it('refused while learning waits for a usage limit, says that and not that learning is off', async () => {
    responses['GET /api/learn/rebuild'] = { since: '30d', messages: 5, modelCalls: 1 };
    responses['POST /api/learn/rebuild'] = { ok: false, reason: 'paused' };
    responses['/api/status'] = { jobs: [{ name: 'learn', cron: '', paused: true, running: false, pausedUntil: new Date(Date.now() + 3_600_000).toISOString() }] };
    render(<Rebuild onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /^Rebuild from scratch/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rebuild' }));
    expect(await screen.findByText(/^Waiting for your agent's usage limit/)).toBeTruthy();
    expect(screen.queryByText(/Learning is off/)).toBeNull();
  });
});

describe('Apply', () => {
  const change = (target: string, kind = 'rule-file') => ({ target, kind, before: null, after: 'x', agent: 'claude' });
  const open = async () => {
    responses['/api/apply/plan'] = [change('/h/.claude/rules/a.md')];
    responses['/api/applies'] = [{ applyId: 'a1', at: '2026-11-20T10:00:00Z', entries: 1, added: 1, removed: 0 }];
    responses['/api/config'] = { agents: {} };
    render(<Apply />);
    await screen.findByRole('button', { name: /^Apply / });
  };

  it('nothing could be written: says so, file by file and why, never "Applied"', async () => {
    await open();
    responses['POST /api/apply'] = { applyId: '', failed: [{ target: '/h/CLAUDE.md', reason: 'not-utf8' }, { target: '/h/AGENTS.md', reason: 'cannot-read' }] };
    fireEvent.click(screen.getByRole('button', { name: /^Apply / }));
    const said = await screen.findByRole('status');
    expect(said.textContent).toMatch(/^Nothing was written\. Skipped: 2 files/);
    expect(said.textContent).toMatch(/CLAUDE\.md.*not saved as UTF-8.*AGENTS\.md.*can't read it/);
    expect(screen.queryByText(/^Applied/)).toBeNull();
  });

  const stuck = { target: '/h/.codex/AGENTS.md', kind: 'block', before: null, after: '', agent: 'codex', error: 'not-utf8' };

  it('rules whose file cannot be written are listed apart, and are no reason to offer an apply', async () => {
    const mine = { target: '/h/.claude/CLAUDE.md', kind: 'block', before: '- Old', after: '- Old\n- Plan first\n  then build', agent: 'claude' };
    responses['/api/config'] = { agents: {} };
    responses['/api/apply/plan'] = [mine, stuck];
    responses['GET /api/apply/rules'] = {
      going: [{ rule: rule('r1', 'Plan first\nthen build'), change: 'new', agents: ['claude'] }, { rule: rule('r2', 'Ask first'), change: 'new', agents: ['codex'], blocked: true }],
      removing: [], held: [],
    };
    const { unmount } = render(<Apply />);
    // Only what this apply does is counted.
    expect(await screen.findByRole('button', { name: 'Apply 1 rule' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Adding to your agents' })).getByText(/Plan first/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: "Can't be written yet" })).getByText('Ask first')).toBeTruthy();
    unmount();
    responses['/api/apply/plan'] = [stuck];
    responses['GET /api/apply/rules'] = { going: [{ rule: rule('r2', 'Ask first'), change: 'new', agents: ['codex'], blocked: true }], removing: [], held: [] };
    render(<Apply />);
    expect(await screen.findByText(/not saved as UTF-8/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Apply / })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Adding to your agents' })).toBeNull();
  });

  it('in Playbooks such a rule does not claim to go out on the next apply', async () => {
    responses['/api/apply/plan'] = [stuck];
    responses['GET /api/apply/rules'] = { going: [{ rule: rule('r2', 'Ask first'), change: 'new', agents: ['codex'], blocked: true }], removing: [], held: [] };
    responses['GET /api/playbooks'] = [book([rule('r2', 'Ask first')])];
    render(<Playbooks waiting={{ n: 1, words: '1 rule' }} />);
    expect((await screen.findByText('Not applied yet')).getAttribute('title')).toBe("A file for Codex can't be written. Apply says which.");
  });

  it('an undo says which files it left and which rules it held back', async () => {
    await open();
    responses['POST /api/apply/a1/undo'] = { ok: true, skipped: ['/h/CLAUDE.md'], held: 2 };
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Undo this apply?' })).getByRole('button', { name: 'Undo' }));
    const said = await screen.findByText(/^Undone, except/);
    expect(said.textContent).toContain('Held back, so they are not written again until you send them: 2 rules.');
  });

  it('rules that cannot be read are an error to try again, not an empty list', async () => {
    responses['GET /api/apply/rules'] = { __status: 500, error: 'database is locked' };
    await open();
    expect(await screen.findByText(/^Couldn't read which rules this changes: database is locked/)).toBeTruthy();
    responses['GET /api/apply/rules'] = { going: [], removing: [], held: [] };
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/^Couldn't read which rules/)).toBeNull());
  });
});

describe('MultiSelect', () => {
  it('closes when the keyboard moves on to something else', () => {
    render(<><MultiSelect label="Agents" allLabel="All agents" options={[['a', 'A'], ['b', 'B']]} value={[]} onChange={() => {}} /><button>next</button></>);
    fireEvent.click(screen.getByRole('button', { name: /Agents/ }));
    const menu = screen.getByRole('group', { name: 'Agents' });
    fireEvent.blur(within(menu).getAllByRole('checkbox')[0], { relatedTarget: within(menu).getAllByRole('checkbox')[1] });
    expect(screen.queryByRole('group', { name: 'Agents' })).toBeTruthy();
    fireEvent.blur(within(menu).getAllByRole('checkbox')[1], { relatedTarget: screen.getByText('next') });
    expect(screen.queryByRole('group', { name: 'Agents' })).toBeNull();
  });
});
