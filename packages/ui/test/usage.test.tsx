import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { UsageSummary, tokens } from '../src/components/Usage';
import { LearningExtras } from '../src/components/LearningExtras';
import { calls, responses, useHarness } from './harness';

useHarness();

const usage = {
  calls: 3, inputTokens: 150_000, outputTokens: 9_000, cacheReadTokens: 20_000, cacheWriteTokens: 3_000, costUsd: 0.4123,
  byModel: {
    'claude-sonnet-5-5': { calls: 3, inputTokens: 140_000, outputTokens: 8_000, cacheReadTokens: 20_000, cacheWriteTokens: 3_000, costUsd: 0.4 },
    'claude-haiku-5-5': { calls: 2, inputTokens: 10_000, outputTokens: 1_000, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.0123 },
  },
};

describe('usage', () => {
  it('formats token counts short', () => {
    expect([tokens(950), tokens(1_250), tokens(182_400), tokens(1_250_000)]).toEqual(['950', '1.3k', '182k', '1.3M']);
  });

  it('counts input + output tokens, the cache apart, shows an estimated cost, and breaks it down by model, biggest first', () => {
    render(<UsageSummary usage={usage} />);
    expect(screen.getByText('3 model calls')).toBeTruthy();
    expect(screen.getByText('159k tokens')).toBeTruthy();
    expect(screen.getByText('23k cached')).toBeTruthy();
    expect(screen.getByText('≈$0.412')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'By model' }));
    const rows = screen.getAllByRole('row').slice(1).map((r) => r.querySelector('td')!.textContent);
    expect(rows).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5']);
  });

  it('leaves the price out when asked', () => {
    render(<UsageSummary usage={usage} open cost={false} />);
    expect(screen.queryByText('≈$0.412')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Cost' })).toBeNull();
  });
});

describe('Learning: last run and rebuild', () => {
  it('shows the last run that used the model, and rebuilds only after the estimate is confirmed', async () => {
    responses['/api/runs'] = [
      { id: 'r2', task: 'learn', startedAt: '2026-11-25T06:15:00Z', status: 'done', output: 'scan: 0 new' },
      { id: 'r1', task: 'learn', startedAt: '2026-11-25T05:15:00Z', endedAt: '2026-11-25T05:16:00Z', status: 'done', modelUsage: usage, agentCalled: true },
    ];
    responses['GET /api/learn/rebuild'] = { since: '90d', messages: 1500, modelCalls: 14 };
    responses['POST /api/learn/rebuild'] = { ok: true, run: { id: 'r3', task: 'learn', startedAt: 't', status: 'done', modelUsage: usage } };
    render(<LearningExtras tick={0} onDone={() => {}} />);
    expect(await screen.findByText('159k tokens')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild from scratch…' }));
    expect(await screen.findByText('Relearn everything from the last 90 days?')).toBeTruthy();
    expect(screen.getByText(/Reads 1500 messages in about 14 model calls\./)).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/learn/rebuild')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
    expect(await screen.findByText('Rebuilt. New suggestions wait in the inbox.')).toBeTruthy();
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.url === '/api/learn/rebuild')).toHaveLength(1));
  });

  it('says why a rebuild could not start', async () => {
    responses['/api/runs'] = [];
    responses['GET /api/learn/rebuild'] = { since: '90d', messages: 10, modelCalls: 2 };
    responses['POST /api/learn/rebuild'] = { ok: false, reason: 'running' };
    render(<LearningExtras tick={0} onDone={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rebuild from scratch…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rebuild' }));
    expect(await screen.findByText('Learning is already running. Try again when it finishes.')).toBeTruthy();
  });
});
