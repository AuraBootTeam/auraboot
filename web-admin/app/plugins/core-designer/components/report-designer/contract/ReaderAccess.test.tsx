import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { request } from '../services/reportDesignerService';
import { ReaderAccess, publicationProbe, useSealedAccess } from './ReaderAccess';

vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
vi.mock('./grid/GridSetup', () => ({ useLabel: () => (_zh: string, en: string) => en }));
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});
function Sealed() {
  useSealedAccess('old');
  return <button>download</button>;
}
it('drops an obsolete allow after offline, reconnect and a current scope denial', async () => {
  let allow!: (value: boolean) => void;
  const stale = new Promise<boolean>((resolve) => {
    allow = resolve;
  });
  const access = vi
    .mocked(request)
    .mockReturnValueOnce(stale)
    .mockRejectedValueOnce(Error('denied'));
  render(
    <ReaderAccess probe={async () => true}>
      <Sealed />
    </ReaderAccess>,
  );
  await act(() => vi.advanceTimersByTimeAsync(3000));
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  expect(screen.queryByRole('button', { name: 'download' })).toBeNull();
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  expect(access).toHaveBeenCalledTimes(2);
  expect(access.mock.calls[1][0]).toBe('/api/report-runs/old/access');
  await act(async () => {
    allow(true);
  });
  expect(screen.getByRole('alert')).toHaveTextContent('Reopen');
  expect(screen.queryByRole('button', { name: 'download' })).toBeNull();
});
it('expires an unresponsive lease and aborts the pending check', async () => {
  const probe = vi.fn((_s: AbortSignal) => new Promise<boolean>(() => {}));
  render(
    <ReaderAccess probe={probe}>
      <span>private</span>
    </ReaderAccess>,
  );
  await act(() => vi.advanceTimersByTimeAsync(6200));
  expect(probe.mock.calls[0][0].aborted).toBe(true);
  expect(screen.queryByText('private')).toBeNull();
  expect(screen.getByRole('alert')).toBeVisible();
});
it('requires the same audience-visible publication and operation grants', async () => {
  const current = { pid: 'p', revision: 1, generation: 2, place: { export: true } };
  const check = publicationProbe(current);
  for (const next of [
    current,
    { ...current, generation: 3 },
    { ...current, place: { export: false } },
    undefined,
  ]) {
    vi.mocked(request).mockResolvedValueOnce(next ? [next] : []);
    expect(await check(new AbortController().signal)).toBe(next === current);
  }
});
