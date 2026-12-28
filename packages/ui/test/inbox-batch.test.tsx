import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Inbox } from '../src/pages/Inbox';
import { badgeCount, composeBatch, currentBatch, setBatch } from '../src/inboxBatch';
import { calls, responses, useHarness } from './harness';

useHarness();

const c = (id: string, confidence: number) =>
  ({ id, domain: 'design', type: 'rule', scope: 'global', text: `Rule ${id}`, evidenceIds: ['e1', 'e2'], confidence, status: 'pending' });
/** n rules, surest first: n1 is asked first. */
const many = (n: number) => Array.from({ length: n }, (_, i) => c(`n${i + 1}`, 0.99 - i / 100));
const serve = (pending: object[]) => {
  responses['/api/candidates'] = { pending, waiting: [], conflicts: [] };
  responses['/api/playbook-suggestions'] = [];
};
const list = () => screen.getByRole('region', { name: 'Inbox items' });
const rows = () => within(list()).queryAllByRole('listitem').map((li) => li.querySelector('.inbox-row-text')!.textContent);

/** Accepts a rule from its row, the Inbox then answering without it. */
async function accept(id: string, rest: object[]) {
  const button = await screen.findByRole('button', { name: `Accept: Rule ${id}` });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  serve(rest);
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByRole('button', { name: `Accept: Rule ${id}` })).toBeNull());
}

describe('Inbox: ten at a time', () => {
  it('opens on the suggestion a link names, though it is not in the batch or its group starts folded', async () => {
    serve(many(13));
    const { unmount } = render(<Inbox target="n13" status={null} refreshStatus={() => {}} />);
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(rows()).toHaveLength(11);
    await waitFor(() => expect(list().querySelector('[aria-current]')?.getAttribute('data-key')).toBe('n13'));
    // The batch itself is as it was.
    expect(screen.getByText('0 of 10')).toBeTruthy();
    unmount();
    responses['/api/candidates'] = { pending: many(2), waiting: [c('w1', 0.4)], conflicts: [] };
    render(<Inbox target="w1" status={null} refreshStatus={() => {}} />);
    await waitFor(() => expect(document.querySelector('[data-key="w1"]')?.getAttribute('aria-current')).toBeTruthy());
  });

  it('asks the ten most important of a long Inbox; what arrives meanwhile waits; then done, next, or done for now', async () => {
    let pending = many(13);
    serve(pending);
    render(<Inbox status={null} refreshStatus={() => {}} />);
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(rows()).toEqual(pending.slice(0, 10).map((x) => x.text));
    expect(screen.getByText('0 of 10')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show all 13' })).toBeTruthy();
    // The sidebar counts the batch, not all thirteen.
    expect(badgeCount(currentBatch(), 13)).toBe(10);

    // A surer rule learned meanwhile is not slipped into this batch.
    pending = [c('late', 1), ...pending.slice(1)];
    await accept('n1', pending);
    expect(rows()).not.toContain('Rule late');
    expect(screen.getByText('1 of 10')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show all 13' })).toBeTruthy();
    await waitFor(() => expect(badgeCount(currentBatch(), 13)).toBe(9));

    for (let i = 2; i <= 10; i++) {
      pending = pending.filter((x) => (x as { id: string }).id !== `n${i}`);
      await accept(`n${i}`, pending);
    }
    expect(await screen.findByRole('heading', { name: 'Batch done' })).toBeTruthy();
    expect(screen.getByText('4 more are waiting, the most important first.')).toBeTruthy();
    // Nothing is left to sort or to look at beside the list.
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Selected item' })).toBeNull();
    await waitFor(() => expect(badgeCount(currentBatch(), 4)).toBe(0));

    fireEvent.click(screen.getByRole('button', { name: 'Done for now' }));
    expect(screen.getByRole('heading', { name: 'Done for now' })).toBeTruthy();
    // Resting: only what arrives after counts on the badge.
    expect(badgeCount(currentBatch(), 4)).toBe(0);
    expect(badgeCount(currentBatch(), 6)).toBe(2);

    fireEvent.click(screen.getByRole('button', { name: 'Review the next 4' }));
    // The last batch: what is left, the surest first.
    expect(rows()).toEqual(['Rule late', 'Rule n11', 'Rule n12', 'Rule n13']);
    expect(screen.getByText('0 of 4')).toBeTruthy();
    expect(badgeCount(currentBatch(), 4)).toBe(4);
    // Ten decisions, each a reload: longer than the usual limit on a busy machine.
  }, 60_000);

  it('a finished batch with changes not applied leads with Apply, then Next; done for now too', async () => {
    serve(many(3));
    setBatch({ keys: ['decided-already'], left: 1 });
    const status = { agents: { claude: { installed: true } }, jobs: [], counts: { evidence: 0, pending: 3, rules: 1, unapplied: 2 }, onboarded: true } as never;
    render(<Inbox status={status} refreshStatus={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'Batch done' })).toBeTruthy();
    expect(screen.getByText(/^2 rules not applied yet: your agents/)).toBeTruthy();
    const actions = screen.getAllByRole('button').filter((b) => b.closest('.batch-done')).map((b) => b.textContent);
    expect(actions).toEqual(['Apply 2 rules', 'Next 3', 'Done for now']);
    // The bar above the list steps aside: the done screen carries it.
    expect(screen.queryByRole('button', { name: 'Review and apply' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done for now' }));
    expect(screen.getAllByRole('button').filter((b) => b.closest('.batch-done')).map((b) => b.textContent)).toEqual(['Apply 2 rules', 'Review the next 3']);
  });

  it('Show all lists everything and the badge counts it all; 10 at a time goes back', async () => {
    serve(many(12));
    render(<Inbox status={null} refreshStatus={() => {}} />);
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(rows()).toHaveLength(10);
    expect(badgeCount(currentBatch(), 12)).toBe(10);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }));
    // Everything listed, so the badge counts everything too.
    expect(badgeCount(currentBatch(), 12)).toBe(12);
    expect(rows()).toHaveLength(12);
    expect(screen.getByText(/^12 decisions/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '10 at a time' }));
    expect(rows()).toHaveLength(10);
    expect(badgeCount(currentBatch(), 12)).toBe(10);
  });

  it('a combined rule still waiting for quotes keeps its members: they are not listed as new rules', async () => {
    const combo = { ...c('combo', 0.5), combines: ['m1', 'm2'] };
    responses['/api/candidates'] = { pending: [c('solo', 0.9), { ...c('m1', 0.4), relatedTo: 'combo' }, { ...c('m2', 0.4), relatedTo: 'combo' }], waiting: [combo], conflicts: [] };
    responses['/api/playbook-suggestions'] = [];
    render(<Inbox status={null} refreshStatus={() => {}} />);
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(rows()).toEqual(['Rule solo']);
    expect(screen.getByText(/^1 decision/)).toBeTruthy();
  });

  it('an Inbox of ten or fewer is not split', async () => {
    serve(many(7));
    render(<Inbox status={null} refreshStatus={() => {}} />);
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(rows()).toHaveLength(7);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(badgeCount(currentBatch(), 7)).toBe(7);
  });
});

describe('composeBatch', () => {
  const of = (kind: 'clash' | 'unfollowed' | 'playbook' | 'rule', n: number) => Array.from({ length: n }, (_, i) => ({ key: `${kind}${i}`, kind }));
  it('mixes hard calls with new rules: at most 3 contradictions and 2 playbooks, in priority order', () => {
    expect(composeBatch([...of('clash', 6), ...of('playbook', 2), ...of('rule', 20)])).toEqual(['clash0', 'clash1', 'clash2', 'playbook0', 'playbook1', 'rule0', 'rule1', 'rule2', 'rule3', 'rule4']);
  });
  it('fills a batch with the rest when there are too few new rules', () => {
    expect(composeBatch([...of('clash', 6), ...of('playbook', 3), ...of('rule', 2)])).toEqual(['clash0', 'clash1', 'clash2', 'playbook0', 'playbook1', 'rule0', 'rule1', 'clash3', 'clash4', 'clash5']);
  });
});

describe('Inbox keys', () => {
  const pb = { id: 's1', title: 'Desktop apps', covers: '', when: 'building desktop apps', items: [{ kind: 'rule', id: 'a', text: 'A', domain: 'design' }, { kind: 'rule', id: 'b', text: 'B', domain: 'design' }] };
  const selected = () => document.querySelector('.inbox-row.on .inbox-row-text')?.textContent;
  const hint = () => document.querySelector('.keys-hint')?.textContent;

  it('work as soon as the Inbox opens, before anything is clicked; A / R also decide a suggested playbook', async () => {
    responses['/api/candidates'] = { pending: [c('n1', 0.9)], waiting: [], conflicts: [] };
    responses['/api/playbook-suggestions'] = [pb];
    render(<Inbox status={null} refreshStatus={() => {}} />);
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(selected()).toBe('Desktop apps');
    expect(hint()).toBe('J/K move · A create · R no thanks');
    fireEvent.keyDown(document.body, { key: 'a' });
    await waitFor(() => expect(calls.some((x) => x.method === 'POST' && x.url === '/api/playbook-suggestions/s1' && (x.body as { kind: string }).kind === 'accept')).toBe(true));
    await waitFor(() => expect(document.querySelector('.inbox-row-main:disabled, .act-accept:disabled')).toBeNull());
    fireEvent.keyDown(document.body, { key: 'j' });
    await waitFor(() => expect(selected()).toBe('Rule n1'));
    expect(hint()).toBe('J/K move · A accept · S not now · R reject · X select');
  });

  it('S sets a rule aside ("Not now"), not a rejection; the Skipped group brings it back', async () => {
    responses['/api/candidates'] = { pending: [c('n1', 0.9), c('n2', 0.8)], waiting: [], conflicts: [] };
    responses['/api/playbook-suggestions'] = [];
    render(<Inbox status={null} refreshStatus={() => {}} />);
    await screen.findByRole('region', { name: 'Inbox items' });
    expect(selected()).toBe('Rule n1');
    responses['/api/candidates'] = { pending: [c('n2', 0.8)], waiting: [], conflicts: [], dismissed: [{ ...c('n1', 0.9), status: 'dismissed', dismissedAt: new Date().toISOString() }] };
    fireEvent.keyDown(document.body, { key: 's' });
    await waitFor(() => expect(calls.some((x) => x.method === 'POST' && x.url === '/api/candidates/n1' && (x.body as { kind: string }).kind === 'dismiss')).toBe(true));
    expect(calls.some((x) => (x.body as { kind?: string } | undefined)?.kind === 'reject')).toBe(false);
    // Folded at the bottom, out of the decisions.
    const skipped = await screen.findByRole('button', { name: /Skipped/ });
    expect(skipped.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText(/^1 decision/)).toBeTruthy();
    fireEvent.click(skipped);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore: Rule n1' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'POST' && x.url === '/api/candidates/n1/restore')).toBe(true));
  });
});

describe('the badge after a batch', () => {
  it('counts only what arrives after a finished batch, even if neither Next nor Done for now is chosen, and its baseline comes down with the total', () => {
    setBatch({ keys: ['a'], left: 0, quietAt: 25 });
    expect(badgeCount(currentBatch(), 25)).toBe(0);
    expect(badgeCount(currentBatch(), 32)).toBe(7);
    // Decided elsewhere down to 2 (App lowers the baseline), then 7 arrive: they show.
    setBatch({ quietAt: 2 });
    expect(badgeCount(currentBatch(), 9)).toBe(7);
  });
});
