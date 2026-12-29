import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { request } from '../../services/reportDesignerService';
import { dashboardPreview } from './dashboardPreview';
import { api } from './runTasks';

vi.mock('../../services/reportDesignerService', () => ({ request: vi.fn() }));
const fetchRun = vi.mocked(request);
const input = { pid: 'pilot', revision: 1, parameters: { area: 'West' }, options: {} };
const job = { runId: 'west', state: 'SUCCEEDED', pages: 1 };
const chart = api + '/west/charts';
const page = api + '/west/pages/1';
const read = (controller = new AbortController()) =>
  dashboardPreview(api, input, false, controller.signal);
function stall(_url: string, init?: RequestInit) {
  return new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  fetchRun.mockImplementation(async (url) =>
    url === api ? job : url === chart ? { charts: [] } : { pages: [{}] },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('recovers a missing acknowledgement with the same key, body and one pair of reads', async () => {
  fetchRun.mockImplementationOnce(stall);
  const next = read();
  await vi.advanceTimersByTimeAsync(1800);
  expect((await next).job).toEqual(job);
  const calls = fetchRun.mock.calls;
  expect(calls.map(([url]) => url)).toEqual([api, api, chart, page]);
  expect(calls[0][1]?.headers).toEqual({ 'Idempotency-Key': expect.any(String) });
  expect(calls[1][1]?.headers).toEqual(calls[0][1]?.headers);
  expect(calls[1][1]?.body).toEqual(JSON.stringify(input));
  expect(calls[0][1]?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
it.each([chart, page])('recovers a stalled %s independently without resubmission', async (slow) => {
  let first = true;
  fetchRun.mockImplementation((url, opts) => {
    if (url === slow && first) {
      first = false;
      return stall(url, opts);
    }
    return Promise.resolve(url === api ? job : {});
  });
  const next = read();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchRun.mock.calls.map(([url]) => url)).toEqual([api, chart, page]);
  await vi.advanceTimersByTimeAsync(1800);
  expect(await (await next).board).toEqual({});
  expect(fetchRun.mock.calls.map(([url]) => url)).toEqual([api, chart, page, slow]);
});
it('cancels superseded filters without retry', async () => {
  fetchRun.mockImplementationOnce(stall);
  const c = new AbortController();
  const aborted = expect(read(c)).rejects.toThrow();
  c.abort();
  await aborted;
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetchRun).toHaveBeenCalledTimes(1);
});
it('does not retry denial or start either read', async () => {
  fetchRun.mockRejectedValueOnce(Error('DENIED'));
  await expect(read()).rejects.toThrow('DENIED');
  expect(fetchRun).toHaveBeenCalledTimes(1);
});
it('polls a queued job instead of submitting again', async () => {
  fetchRun.mockResolvedValueOnce({ ...job, state: 'QUEUED' }).mockResolvedValueOnce(job);
  const next = read();
  await vi.advanceTimersByTimeAsync(500);
  expect((await next).job).toEqual(job);
  expect(fetchRun.mock.calls.map(([url]) => url)).toEqual([api, api + '/west', chart, page]);
});
it('bounds a repeated transport stall', async () => {
  fetchRun.mockImplementation(stall);
  const failure = expect(read()).rejects.toThrow('SEAL_TIMEOUT');
  await vi.advanceTimersByTimeAsync(31800);
  await failure;
  expect(fetchRun).toHaveBeenCalledTimes(2);
});
