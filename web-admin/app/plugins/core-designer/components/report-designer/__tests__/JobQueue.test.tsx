import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { JobQueue } from '../contract/JobQueue';
import { request } from '../services/reportDesignerService';
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
vi.mock('../contract/grid/GridSetup', () => ({
  buttonClass: '',
  inputClass: '',
  useLabel: () => (_zh: string, en: string) => en,
}));
const base = { title: 'Sales', format: 'pdf', createdAt: '2026-12-18T01:00:00Z', scheduled: false };
const jobs = [
  { ...base, id: 'a', fence: 1, state: 'WAIT_RETRY', retryable: true },
  { ...base, id: 'b', fence: 2, state: 'RUNNING', retryable: false },
];
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(request).mockReset();
});
it('clears filtered selections and submits the observed state only after confirmation', async () => {
  const api = vi
    .mocked(request)
    .mockResolvedValueOnce(jobs)
    .mockResolvedValueOnce([{ id: 'a', result: 'APPLIED' }])
    .mockResolvedValueOnce([]);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<JobQueue />);
  fireEvent.click(screen.getByText('View queue'));
  const all = await screen.findByRole('checkbox', { name: /Select all/ });
  fireEvent.click(all);
  const retry = screen.getByText('Retry now');
  expect(retry).toBeDisabled();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'WAIT_RETRY' } });
  expect(all).not.toBeChecked();
  fireEvent.click(all);
  fireEvent.click(retry);
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(await screen.findByRole('status')).toHaveTextContent('Applied 1');
  expect(JSON.parse(String(api.mock.calls[1][1]?.body))).toEqual({
    action: 'RETRY',
    jobs: [{ id: 'a', fence: 1, state: 'WAIT_RETRY' }],
  });
  expect(screen.getByText('Cancel selected jobs')).toBeDisabled();
});
it('clears stale rows when access is lost', async () => {
  vi.mocked(request).mockResolvedValueOnce(jobs).mockRejectedValueOnce(Error('denied'));
  render(<JobQueue />);
  fireEvent.click(screen.getByText('View queue'));
  fireEvent.click(await screen.findByText('Refresh queue'));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByText(/Sales/)).toBeNull();
});
