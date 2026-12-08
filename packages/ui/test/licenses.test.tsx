import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LicensesRow, NOTICES_PATH } from '../src/components/Licenses';
import { responses, useHarness } from './harness';

useHarness();

describe('Open-source licenses', () => {
  it('opens the notices file the build put next to the app', async () => {
    responses[NOTICES_PATH] = 'Third-party notices\n\n  react 19.3.1 (MIT)\n';
    render(<LicensesRow />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect((await screen.findByLabelText('License texts')).textContent).toContain('react 19.3.1 (MIT)');
    expect(screen.getByRole('dialog', { name: 'Open-source licenses' })).toBeTruthy();
  });

  it('says so when the build has no notices (a dev server answers with the app page instead)', async () => {
    responses[NOTICES_PATH] = '<!doctype html><html></html>';
    render(<LicensesRow />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(await screen.findByText(/doesn't include the license list/)).toBeTruthy();
    expect(screen.queryByLabelText('License texts')).toBeNull();
  });
});
