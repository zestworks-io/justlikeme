import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { About, VERSION, newer } from '../src/components/About';
import type { UpdaterState } from '../src/api';
import { calls, responses, useHarness } from './harness';

useHarness();
afterEach(() => {
  delete window.__JLM__;
});

describe('newer', () => {
  it('compares versions, a prerelease below its release', () => {
    expect(newer('0.2.0', '0.1.9')).toBe(true);
    expect(newer('0.10.0', '0.9.0')).toBe(true);
    expect(newer('0.1.0', '0.1.0')).toBe(false);
    expect(newer('0.2.0', '0.2.0-beta.1')).toBe(true);
    expect(newer('0.2.0-beta.2', '0.2.0-beta.10')).toBe(false);
    expect(newer('0.1.0', '0.2.0')).toBe(false);
  });
});

describe('About: is this the newest version?', () => {
  it('in the browser, asks npm only when clicked, and says what to run when there is a newer one', async () => {
    render(<About />);
    expect(screen.getByTestId('app-version').textContent).toBe(VERSION);
    expect(calls.some((c) => c.url.includes('latest-version'))).toBe(false);
    responses['/api/latest-version'] = { version: '99.0.0' };
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(/Version 99\.0\.0 is available\. To update, run npm install -g justlikeme@latest/)).toBeTruthy();
  });

  it('says so when it is the newest, and why when it cannot tell', async () => {
    responses['/api/latest-version'] = { version: VERSION };
    render(<About />);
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
    render(<About />);
    expect(await screen.findByText('Checking…')).toBeTruthy();
    state = { state: 'ready', version: '0.9.0' };
    expect(await screen.findByText('Version 0.9.0 is downloaded and ready to install.', {}, { timeout: 3000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restart to install' }));
    expect(install).toHaveBeenCalled();
  });

  it('a desktop build that cannot update itself asks npm, and points to the download', async () => {
    window.__JLM__ = { port: 1, token: 'x', desktop: true, update: { status: async () => ({ state: 'unavailable' }), check: async () => ({ state: 'unavailable' }), install: async () => {} } };
    responses['/api/latest-version'] = { version: '99.0.0' };
    render(<About />);
    await waitFor(() => expect(screen.getByText('Check for updates to see whether a newer version is out.')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(/Version 99\.0\.0 is available\. Download the new version/)).toBeTruthy();
    expect((screen.getByRole('link', { name: 'Download' }) as HTMLAnchorElement).href).toMatch(/releases\/latest$/);
  });
});
