import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ObservationDesk, WatchSetup } from '../ObservationDesk';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Member monitoring controls', () => {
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
