import { afterEach, expect, it, vi } from 'vitest';
import { awaitSeal } from './awaitSeal';
import { request } from '../services/reportDesignerService';
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
const queued = { runId: 'r', state: 'QUEUED' };
const sealed = { ...queued, state: 'SUCCEEDED', pages: 1 };
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
it('returns only a complete seal and never submits a second run', async () => {
  vi.useFakeTimers();
  const parent = new AbortController();
  expect(await awaitSeal(sealed, parent.signal)).toBe(sealed);
  const read = vi
    .mocked(request)
    .mockResolvedValueOnce({ ...queued, state: 'RUNNING' })
    .mockResolvedValueOnce({ ...queued, state: 'WAIT_RETRY' })
    .mockResolvedValueOnce(sealed);
  const result = awaitSeal(queued, parent.signal);
  await vi.advanceTimersByTimeAsync(1500);
  expect(await result).toEqual(sealed);
  expect(read.mock.calls.map(([url]) => url)).toEqual(Array(3).fill('/api/report-runs/r'));
});
it.each([
  { pages: 0 },
  { state: 'FAILED' },
  { revoked: true },
  { runId: 'other' },
  { state: 'CANCELLED' },
])('rejects %o', async (patch) => {
  vi.useFakeTimers();
  vi.mocked(request).mockResolvedValue({ ...sealed, ...patch });
  const check = expect(awaitSeal(queued, new AbortController().signal)).rejects.toThrow(
    'state' in patch && patch.state === 'CANCELLED' ? 'SEAL_CANCELLED' : 'SEAL_FAILED',
  );
  await vi.advanceTimersByTimeAsync(500);
  await check;
});
it('bounds polling and cancels pending sleeps', async () => {
  vi.useFakeTimers();
  vi.mocked(request).mockResolvedValue(queued);
  const parent = new AbortController();
  const check = expect(awaitSeal(queued, parent.signal)).rejects.toThrow('SEAL_TIMEOUT');
  await vi.advanceTimersByTimeAsync(30000);
  await check;
  const pending = awaitSeal(queued, parent.signal);
  parent.abort();
  await expect(pending).rejects.toThrow('SEAL_CANCELLED');
  expect(vi.getTimerCount()).toBe(0);
});

it('distinguishes a query limit from other failed seals without retrying', async () => {
  await expect(
    awaitSeal(
      { ...queued, state: 'FAILED', error: 'QUERY_RATE_LIMIT' },
      new AbortController().signal,
    ),
  ).rejects.toThrow('QUERY_RATE_LIMIT');
  expect(request).not.toHaveBeenCalled();
});
