import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AnalysisActionPanel } from '../AnalysisActionPanel';
import { ObservationDesk, WatchSetup } from '../ObservationDesk';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Member monitoring controls', () => {
  it('offers the two-hour deadline cadence and keeps tasks separate from evidence', async () => {
    const entries = ['overdue', 'arranged', 'fulfilled', 'changed'].map((status) => ({
      id: status,
      kind: 'watch',
      state: 'active',
      items: [{ label: status, status }],
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ code: '0', data: { entries } }),
      }),
    );
    render(
      <>
        <WatchSetup id="deadline" conditions="Dates" deadline />
        <ObservationDesk />
      </>,
    );
    fireEvent.click(screen.getByTestId('watch-open'));
    const interval = screen.getByTestId('watch-interval') as HTMLSelectElement;
    fireEvent.change(interval, { target: { value: '120' } });
    expect(interval.value).toBe('120');
    const jobs = await screen.findAllByTestId('observation-watch');
    expect(
      jobs.map((job: HTMLElement) => !!job.querySelector('[data-testid="watch-review"]')),
    ).toEqual([true, false, false, false]);
  });

  it('limits repair approval to actionable jobs and shows pending outcomes separately', async () => {
    const entries = ['passed', 'requested', 'rejected', 'uncertain', 'recurring', 'inspection'].map(
      (status) => ({
        id: status,
        kind: 'watch',
        state: 'active',
        items: [{ label: status, status }],
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ code: '0', data: { entries } }),
      }),
    );
    render(<ObservationDesk />);
    const jobs = await screen.findAllByTestId('observation-watch');
    expect(
      jobs.map((job: HTMLElement) => !!job.querySelector('[data-testid="watch-review"]')),
    ).toEqual([false, false, false, false, true, true]);
  });

  it('keeps progress available and explains a query limit without retrying a write', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 429 });
    vi.stubGlobal('fetch', fetch);
    render(<AnalysisActionPanel id="receipt" />);
    fireEvent.click(screen.getByTestId('analysis-preview'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/一分钟|one minute/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('analysis-confirm')).toBeNull();
    expect(screen.getByTestId('analysis-preview')).toBeTruthy();
  });

  it('only submits the reference and limits after explicit opt-in', async () => {
    const request = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: '0', data: { entries: [] } }),
    });
    vi.stubGlobal('fetch', request);
    render(<WatchSetup id="reference" conditions="Sales A" />);
    fireEvent.click(screen.getByTestId('watch-open'));
    expect(screen.getByText('Sales A')).toBeTruthy();
    const budget = screen.getByTestId('watch-budget');
    fireEvent.change(budget, { target: { value: '101' } });
    fireEvent.click(screen.getByTestId('watch-start'));
    expect(request).not.toHaveBeenCalled();
    fireEvent.change(budget, { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('watch-start'));
    await screen.findByRole('status');
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
      id: 'reference',
      op: 'start',
      checks: 3,
      minutes: 1440,
    });
  });

  it('offers review but no more scans at the budget limit', async () => {
    const request = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: '0',
        data: {
          entries: [
            {
              kind: 'watch',
              id: 'monitor',
              state: 'exhausted',
              revision: 7,
              items: [{ label: 'Sales A', status: 'attention' }],
            },
          ],
        },
      }),
    });
    vi.stubGlobal('fetch', request);
    render(<ObservationDesk />);
    await screen.findByText('Sales A');
    expect(screen.queryByTestId('watch-check')).toBeNull();
    expect(screen.queryByTestId('watch-resume')).toBeNull();
    fireEvent.click(screen.getByTestId('watch-review'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
      id: 'monitor',
      op: 'review',
      revision: 7,
    });
  });
});
