import { act, render } from '@testing-library/react';
import { it, vi, expect, afterEach } from 'vitest';
import { ReportTile } from './ReportTile';
import { createTile } from './deck';

const request = vi.hoisted(() => vi.fn());
vi.mock(
  '~/plugins/core-designer/components/report-designer/services/reportDesignerService',
  () => ({ request }),
);
vi.mock('~/plugins/core-designer/components/report-designer/contract/grid/GridSetup', () => ({
  useLabel: () => (zh: string) => zh,
}));
vi.mock('~/plugins/core-designer/components/report-designer/contract/grid/PaperPanel', () => ({
  Sheet: () => null,
}));
vi.mock('~/plugins/core-designer/components/report-designer/contract/EmbeddedReader', () => {
  const parameters = {};
  return {
    EmbeddedReader: ({ children }: { children: (v: object) => unknown }) => children(parameters),
  };
});

afterEach(() => {
  vi.useRealTimers();
  request.mockReset();
});
it('keeps polling one slow run across ticks and retries a terminal failure on the next refresh', async () => {
  vi.useFakeTimers();
  const item = createTile('report', 'orders', 'Orders');
  const view = (generation: number) => <ReportTile generation={generation} item={item} value="" />;
  const published = [{ pid: 'orders', revision: 1, generation: 2 }];
  request
    .mockResolvedValueOnce(published)
    .mockResolvedValueOnce({ runId: 'one', state: 'QUEUED' })
    .mockResolvedValueOnce({ runId: 'one', state: 'WAIT_RETRY' })
    .mockResolvedValueOnce({ runId: 'one', state: 'FAILED' })
    .mockResolvedValueOnce(published)
    .mockResolvedValueOnce({ runId: 'two', state: 'RUNNING' });
  const page = render(view(0));
  await act(() => vi.advanceTimersByTimeAsync(1001));
  page.rerender(view(1));
  await act(() => vi.advanceTimersByTimeAsync(1001));
  expect(request.mock.calls.map((c) => c[0])).toEqual([
    '/api/report-library?pid=orders',
    '/api/report-runs?reuse=true',
    '/api/report-runs/one',
    '/api/report-runs/one',
  ]);
  expect(page.getByRole('status').textContent).toContain('请核对');
  page.rerender(view(2));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(request.mock.calls[5][0]).toBe('/api/report-runs');
  page.unmount();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(request).toHaveBeenCalledTimes(6);
});
