import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import { DependencyPanel, sourceKey } from './DependencyPanel';
vi.mock(
  '~/plugins/core-designer/components/report-designer/services/reportDesignerService',
  () => ({ request: vi.fn() }),
);
vi.mock('~/plugins/core-designer/components/report-designer/contract/grid/GridSetup', () => ({
  useLabel: () => (_: string, en: string) => en,
  buttonClass: '',
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it('distinguishes model and named query namespaces', () => {
  expect(sourceKey({ modelCode: 'sales' })).not.toBe(sourceKey({ queryCode: 'sales' }));
  expect(sourceKey(undefined)).toBeUndefined();
});
it('requires manual review when the projection is unknown', async () => {
  vi.mocked(request).mockResolvedValueOnce({
    state: 'unknown',
    indexed: [],
    draft: [],
    published: [],
    available: [],
  });
  render(<DependencyPanel pid="r" version={1} refresh={vi.fn()} />);
  fireEvent.click(screen.getByText('Review dependencies'));
  expect((await screen.findByRole('alert')).textContent).toContain('Manual review');
  expect(screen.queryByText('Confirm index repair')).toBeNull();
});
it('discards an invalidated review and requires a refresh', async () => {
  vi.mocked(request)
    .mockResolvedValueOnce({
      state: 'drift',
      token: 'checked',
      indexed: [],
      draft: [{ code: 'sales', version: '2' }],
      published: [],
      available: [],
    })
    .mockRejectedValueOnce(Error('stale'));
  render(<DependencyPanel pid="r" version={1} refresh={vi.fn()} />);
  fireEvent.click(screen.getByText('Review dependencies'));
  fireEvent.click(await screen.findByText('Confirm index repair'));
  await screen.findByText(/Version or access changed/);
  expect(screen.queryByText('Confirm index repair')).toBeNull();
  expect(JSON.parse(String(vi.mocked(request).mock.calls[1][1]?.body))).toEqual({
    report: 'r',
    version: 1,
    repairToken: 'checked',
  });
});
