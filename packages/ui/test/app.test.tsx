import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../src/App';
import { ErrorBoundary } from '../src/components/ui';
import { FakeEventSource, calls, responses, useHarness } from './harness';

useHarness();

const status = (o: object = {}) => ({
  agents: { claude: { installed: true, loggedIn: true }, codex: { installed: false }, gh: { installed: true, loggedIn: true } },
  jobs: [{ name: 'learn', cron: '15 * * * *', paused: false, running: false }],
  counts: { evidence: 0, pending: 1, rules: 0, unapplied: 0 },
  onboarded: true,
  ...o,
});
const asked = (url: string) => calls.filter((c) => c.method === 'GET' && c.url === url).length;
const sidebar = () => screen.findByRole('navigation', { name: 'Main' });

beforeEach(() => {
  responses['/api/status'] = status();
  responses['/api/config'] = { ui: {} };
  responses['/api/candidates'] = { pending: [], conflicts: [] };
  responses['/api/playbook-suggestions'] = [];
});
afterEach(() => {
  delete window.__JLM__;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('App: when the service does not answer', () => {
  it('a first try that fails can be tried again', async () => {
    responses['/api/status'] = { __status: 500, error: 'database is locked' };
    render(<App />);
    expect(await screen.findByText('database is locked')).toBeTruthy();
    responses['/api/status'] = status();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await sidebar()).toBeTruthy();
  });

  it('shows one banner over the page, which stays as it was, and takes it away once the service is back', async () => {
    render(<App />);
    fireEvent.click(within(await sidebar()).getByRole('button', { name: /Settings/ }));
    const theme = await screen.findByRole('radio', { name: 'Dark' });
    const real = globalThis.fetch;
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')));
    act(() => FakeEventSource.failAll());
    await act(() => vi.advanceTimersByTimeAsync(3500));
    expect(screen.getAllByText("JustLikeMe's service is not answering.")).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toMatch(/run jlm ui in a terminal/);
    vi.stubGlobal('fetch', real);
    const before = asked('/api/status');
    FakeEventSource.emit({ type: 'scan' });
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(300));
    // Asked again for what it missed; the page was never built anew.
    expect(asked('/api/status')).toBe(before + 1);
    expect(screen.getByRole('radio', { name: 'Dark' })).toBe(theme);
  });
});

describe('App: notices', () => {
  it('names the settings that went back to their default until closed, and again only for others', async () => {
    responses['/api/status'] = status({ configProblem: ['learnEveryHours', 'ui.theme'] });
    render(<App />);
    expect((await screen.findByText(/^Back to the default/)).textContent).toBe('Back to the default, as what was saved could not be read: Learn every, Theme.');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/^Back to the default/)).toBeNull();
    const again = async () => {
      const n = asked('/api/status');
      FakeEventSource.emit({ type: 'counts' });
      await waitFor(() => expect(asked('/api/status')).toBeGreaterThan(n));
    };
    await again();
    expect(screen.queryByText(/^Back to the default/)).toBeNull();
    responses['/api/status'] = status({ configProblem: ['remind'] });
    await again();
    expect(await screen.findByText(/^Back to the default/)).toBeTruthy();
  });

  it('the reminder is not shown while the window is in front; other notifications are', async () => {
    const notify = vi.fn(async () => {});
    window.__JLM__ = { port: 1, token: 'tok', desktop: true, notify };
    const front = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    render(<App />);
    await sidebar();
    FakeEventSource.emit({ type: 'notify', kind: 'waiting', decisions: 2, unapplied: 0 });
    expect(notify).not.toHaveBeenCalled();
    FakeEventSource.emit({ type: 'notify', kind: 'signed-out', agent: 'claude', reason: 'not-logged-in' });
    expect(notify).toHaveBeenCalledTimes(1);
    front.mockReturnValue(false);
    FakeEventSource.emit({ type: 'notify', kind: 'waiting', decisions: 2, unapplied: 0 });
    expect(notify).toHaveBeenLastCalledWith('Waiting for you in JustLikeMe', '2 decisions waiting');
  });

  it('a page that breaks leaves the sidebar, and another page opens', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // An answer of the wrong shape: the page throws while it renders.
    responses['/api/sessions'] = { sessions: [null], total: 1, projects: [], agents: [] };
    render(<App />);
    fireEvent.click(within(await sidebar()).getByRole('button', { name: /Sessions/ }));
    expect(await screen.findByText('This page could not be shown')).toBeTruthy();
    fireEvent.click(within(await sidebar()).getByRole('button', { name: /Settings/ }));
    expect(await screen.findByRole('radio', { name: 'Dark' })).toBeTruthy();
    expect(screen.queryByText('This page could not be shown')).toBeNull();
  });

  it('when the whole window breaks, says why with a way to load it again', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = () => { throw new Error('boom'); };
    render(<ErrorBoundary whole><Broken /></ErrorBoundary>);
    expect(screen.getByText('JustLikeMe could not show this: boom')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});
