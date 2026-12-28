import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { About, VERSION } from '../src/components/About';
import type { UpdaterState } from '../src/api';
import type { Config } from '../src/types';
import { calls, responses, useHarness } from './harness';

useHarness();
const put = vi.fn(async () => true);
const about = (cfg: Partial<Config> = {}) => render(<About cfg={cfg as Config} put={put} />);
afterEach(() => {
  delete window.__JLM__;
});

describe('About: is this the newest version?', () => {
  it('in the browser, asks npm only when clicked, and says what to run when there is a newer one', async () => {
    about();
    expect(screen.getByTestId('app-version').textContent).toBe(VERSION);
    expect(calls.some((c) => c.url.includes('latest-version'))).toBe(false);
    responses['/api/latest-version'] = { version: '99.0.0', newer: true };
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(/Version 99\.0\.0 is available\. To update, run jlm upgrade/)).toBeTruthy();
  });

  it('says so when it is the newest, and why when it cannot tell', async () => {
    responses['/api/latest-version'] = { version: VERSION, newer: false };
    about();
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText('You have the newest version.')).toBeTruthy();
    responses['/api/latest-version'] = { __status: 502, error: 'could not reach npm' };
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText("Couldn't check for updates: could not reach npm")).toBeTruthy();
  });

  it('in the desktop app, shows what its updater found and installs from here', async () => {
    let state: UpdaterState = { state: 'checking' };
    const install = vi.fn(async () => {});
    window.__JLM__ = { port: 1, token: 'x', desktop: true, update: { status: async () => state, check: async () => state, install } };
    about();
    expect(await screen.findByText('Checking…')).toBeTruthy();
    state = { state: 'ready', version: '0.9.0' };
    expect(await screen.findByText('Version 0.9.0 is downloaded and ready to install.', {}, { timeout: 3000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restart to install' }));
    expect(install).toHaveBeenCalled();
  });

  it('a desktop build that cannot update itself asks npm, and points to the download', async () => {
    window.__JLM__ = { port: 1, token: 'x', desktop: true, update: { status: async () => ({ state: 'unavailable' }), check: async () => ({ state: 'unavailable' }), install: async () => {} } };
    responses['/api/latest-version'] = { version: '99.0.0', newer: true };
    about();
    await waitFor(() => expect(screen.getByText('Check for updates to see whether a newer version is out.')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(/Version 99\.0\.0 is available\. Download the new version/)).toBeTruthy();
    expect((screen.getByRole('link', { name: 'Download' }) as HTMLAnchorElement).href).toMatch(/releases\/latest$/);
  });

  it('the daily check is a setting of the desktop app, on unless turned off; Check for updates still uses its updater', async () => {
    about();
    expect(screen.queryByRole('checkbox', { name: 'Check for updates once a day' })).toBeNull();
    document.body.replaceChildren();
    const check = vi.fn(async (): Promise<UpdaterState> => ({ state: 'checking' }));
    window.__JLM__ = { port: 1, token: 'x', desktop: true, update: { status: async () => ({ state: 'idle' }), check, install: async () => {} } };
    about();
    const box = (await screen.findByRole('checkbox', { name: 'Check for updates once a day' })) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(put).toHaveBeenCalledWith({ updateCheck: false }, expect.any(Function));
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(check).toHaveBeenCalled();
  });
});
