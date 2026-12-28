import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { clearDrafts } from '../src/components/PromptSettings';
import { Settings } from '../src/pages/Settings';
import { calls, lastWrite, responses, useHarness } from './harness';

useHarness();
beforeEach(clearDrafts);

const sec = (id: string, text: string, over: object = {}) => ({ id, text, default: text, edited: false, ...over });
const prompts = (over: object = {}, related: object = {}) => [
  { id: 'reading', sections: [sec('reading.learn', '- Learn this', over), sec('reading.skip', '- Skip that', { empty: 'nothing' })], parts: [{ text: 'You are distilling\n' }, { section: 'reading.learn' }, { text: '\n[your messages]' }] },
  { id: 'combining', sections: [sec('combining.same', '- Same'), sec('combining.related', 'items where…', { empty: 'off', ...related })], parts: [{ text: 'x' }] },
];
const open = async (name: RegExp, p = prompts()) => {
  responses['GET /api/config'] = { agent: 'claude', scan: { since: '90d' }, github: { enabled: true, limit: 1 } };
  responses['GET /api/prompts'] = p;
  const r = render(<Settings section="prompts" />);
  fireEvent.click(await screen.findByRole('button', { name }));
  return r;
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('Settings: Prompts', () => {
  it('lists the prompts, edited or default, and saves only what changed', async () => {
    await open(/Reading history.*Default/);
    expect(save().disabled).toBe(true);
    type('What to learn', '- Only testing');
    fireEvent.click(save());
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(lastWrite()).toMatchObject({ method: 'PUT', url: expect.stringContaining('/api/config'), body: { prompts: { 'reading.learn': '- Only testing' } } });
  });

  it('keeps unsaved text when leaving and says so in the list; Discard drops it', async () => {
    const { unmount } = await open(/Reading history/);
    type('What to learn', '- Half done');
    unmount();
    await open(/Reading history.*Not saved/);
    expect((screen.getByLabelText('What to learn') as HTMLTextAreaElement).value).toBe('- Half done');
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect((screen.getByLabelText('What to learn') as HTMLTextAreaElement).value).toBe('- Learn this');
  });

  it('a part that needs text cannot be saved empty; one that may be says what that does', async () => {
    await open(/Reading history/);
    type('What to learn', ' ');
    expect(screen.getByText('This part needs text.')).toBeTruthy();
    expect(save().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Try it' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    type('What to skip', '');
    expect(screen.getByText('Nothing is skipped.')).toBeTruthy();
    expect(save().disabled).toBe(false);
  });

  it('a check can be turned off, and what is there looked at again', async () => {
    responses['POST /api/prompts/combining/again'] = { ok: true };
    await open(/Combining rules/);
    type('Related rules', '');
    expect(screen.getByText('Off: JustLikeMe no longer checks for this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try it' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Look again on the next run' }));
    expect(await screen.findByText('The next learning run looks again with this prompt.')).toBeTruthy();
  });

  it('has a box for anything else, empty until used', async () => {
    const p = prompts();
    p[0].sections.push(sec('reading.extra', '', { empty: 'extra' }));
    await open(/Reading history.*Default/, p);
    expect((screen.getByLabelText('Anything else') as HTMLTextAreaElement).placeholder).toContain('For example');
    type('Anything else', 'Mostly games');
    fireEvent.click(save());
    await waitFor(() => expect(lastWrite()?.body).toEqual({ prompts: { 'reading.extra': 'Mostly games' } }));
  });

  it('when the default changed, shows how and lets them choose', async () => {
    await open(/Reading history.*Default changed/, prompts({ text: '- Mine', edited: true, changedFrom: '- Old default' }));
    expect(document.querySelector('.diff .del')!.textContent).toContain('- Old default');
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(lastWrite()?.body).toEqual({ prompts: { 'reading.learn': { keep: true } } }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Use the new default' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Use the new default' }));
    await waitFor(() => expect(lastWrite()?.body).toEqual({ prompts: { 'reading.learn': null } }));
  });

  it('Keep mine leaves unsaved typing alone', async () => {
    await open(/Reading history/, prompts({ text: '- Mine', edited: true, changedFrom: '- Old default' }));
    type('What to learn', '- Mine, and more');
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(lastWrite()?.body).toEqual({ prompts: { 'reading.learn': { keep: true } } }));
    await waitFor(() => expect(save().disabled).toBe(false));
    expect((screen.getByLabelText('What to learn') as HTMLTextAreaElement).value).toBe('- Mine, and more');
  });

  it('Use the new default and rebuilding wait until typing is saved or discarded: they would lose it, or not use it', async () => {
    await open(/Reading history/, prompts({ text: '- Mine', edited: true, changedFrom: '- Old default' }));
    const useNew = () => screen.getByRole('button', { name: 'Use the new default' }) as HTMLButtonElement;
    expect(useNew().disabled).toBe(false);
    type('What to learn', '- Mine, and more');
    expect(useNew().disabled).toBe(true);
    expect((document.querySelector('.prompt-again fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    expect(screen.getByText('Save or discard your changes first: this uses the saved prompt.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(useNew().disabled).toBe(false);
    expect((document.querySelector('.prompt-again fieldset') as HTMLFieldSetElement).disabled).toBe(false);
  });

  it('when the page cannot refresh after saving, says so and keeps the text', async () => {
    await open(/Reading history/);
    type('What to learn', '- Mine');
    const real = globalThis.fetch;
    globalThis.fetch = ((u: string, o?: RequestInit) => (String(u).endsWith('/api/prompts') ? Promise.reject(new Error('gone')) : real(u, o))) as typeof fetch;
    fireEvent.click(save());
    expect(await screen.findByText(/service is not answering/)).toBeTruthy();
    globalThis.fetch = real;
    expect(screen.queryByText('Saved.')).toBeNull();
    expect((screen.getByLabelText('What to learn') as HTMLTextAreaElement).value).toBe('- Mine');
  });

  it('The whole prompt shows the text on screen, and no line for an emptied part', async () => {
    const p = prompts();
    p[0].parts = [{ text: 'Start\n' }, { section: 'reading.learn' }, { text: '\n' }, { section: 'reading.skip' }, { text: '\nEnd' }] as never;
    await open(/Reading history/, p);
    const whole = () => document.querySelector('.prompt-full pre')!.textContent;
    expect(whole()).toBe('Start\n- Learn this\n- Skip that\nEnd');
    type('What to skip', '');
    expect(whole()).toBe('Start\n- Learn this\nEnd');
  });

  it('Try sends the text on screen, unsaved, and shows what it found', async () => {
    responses['POST /api/prompts/try'] = { ok: true, messages: 12, dropped: 0, usage: { calls: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, byModel: {} }, rules: [{ text: 'Keep notes short', type: 'rule', scope: 'global', domain: 'release', quotes: ['shorter please'], quoteCount: 1 }] };
    await open(/Reading history/);
    type('What to learn', '- Draft');
    fireEvent.click(screen.getByRole('button', { name: 'Try it' }));
    const row = (await screen.findByText('Keep notes short')).closest('li')!;
    expect(within(row).getByText('shorter please')).toBeTruthy();
    expect(screen.getByText(/1 rule found in 12 messages/)).toBeTruthy();
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(1);
    expect(lastWrite()?.body).toEqual({ sections: { 'reading.learn': '- Draft', 'reading.skip': '- Skip that' } });
  });

  it('leaving during a Try stops the call', async () => {
    const { unmount } = await open(/Reading history/);
    const real = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = ((u: string, o?: RequestInit) => (String(u).endsWith('/api/prompts/try') ? (asked++, new Promise(() => {})) : real(u, o))) as typeof fetch;
    fireEvent.click(screen.getByRole('button', { name: 'Try it' }));
    await screen.findByRole('button', { name: 'Cancel' });
    unmount();
    globalThis.fetch = real;
    expect(asked).toBe(1);
    await waitFor(() => expect(lastWrite()?.url).toContain('/api/prompts/try/cancel'));
  });

  it('Try says why it did not run', async () => {
    responses['POST /api/prompts/try'] = { ok: false, reason: 'budget' };
    await open(/Reading history/);
    fireEvent.click(screen.getByRole('button', { name: 'Try it' }));
    expect(await screen.findByText("This month's learning budget is used up.")).toBeTruthy();
  });
});
