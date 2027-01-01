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
  await act(() => vi.advanceTimersByTimeAsync(7501));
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

it('keeps a suspended run hidden until the new foreground check finishes', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    let allow!: (v: boolean) => void;
    const delayed = new Promise<boolean>((resolve) => {
      allow = resolve;
    });
    vi.mocked(request).mockResolvedValue(true);
    render(
      <ReaderAccess probe={() => delayed}>
        <Sealed />
      </ReaderAccess>,
    );
    hidden.mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.queryByRole('button', { name: 'download' })).toBeNull();
    expect(request).toHaveBeenCalledWith('/api/report-runs/old/access', expect.anything());
    await act(async () => {
      allow(false);
    });
    expect(screen.getByTestId('reader-shield')).toBeTruthy();
  } finally {
    hidden.mockRestore();
  }
});
it('closes playback when a nested report loses its binding', async () => {
  render(
    <ReaderAccess probe={async () => true}>
      <div>screen</div>
      <ReaderAccess probe={async () => false}>tile</ReaderAccess>
    </ReaderAccess>,
  );
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.queryByText('screen')).toBeNull();
  expect(screen.getByTestId('reader-shield')).toBeTruthy();
});

it('immediately rechecks a late allow and does not grant another interval', async () => {
  const probe = vi
    .fn()
    .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(true), 4000)))
    .mockResolvedValue(false);
  render(
    <ReaderAccess probe={probe}>
      <span>private</span>
    </ReaderAccess>,
  );
  await act(() => vi.advanceTimersByTimeAsync(7002));
  expect(probe).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('reader-shield')).toBeVisible();
});
it('recovers an interrupted check inside the original lease without remounting', async () => {
  const probe = vi.fn().mockRejectedValueOnce(new TypeError('fetch')).mockResolvedValue(true);
  render(
    <ReaderAccess probe={probe}>
      <input aria-label="notes" />
    </ReaderAccess>,
  );
  const field = screen.getByRole('textbox');
  await act(() => vi.advanceTimersByTimeAsync(3300));
  expect(probe).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('textbox')).toBe(field);
});
it('keeps expired contents unmounted and revalidates the original sealed run before resuming', async () => {
  vi.mocked(request)
    .mockReturnValueOnce(new Promise(() => {}))
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValue(true);
  render(
    <ReaderAccess probe={async () => true}>
      <Sealed />
    </ReaderAccess>,
  );
  await act(() => vi.advanceTimersByTimeAsync(7501));
  expect(screen.getByRole('alert')).toHaveTextContent('unavailable');
  expect(screen.queryByText('download')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(510));
  expect(request).toHaveBeenCalledTimes(3);
  expect(vi.mocked(request).mock.calls[2][0]).toContain('/old/access');
  expect(screen.getByRole('button', { name: 'download' })).toBeVisible();
});
it('never delays a definitive denial behind an unresponsive parallel request', async () => {
  vi.mocked(request).mockReturnValue(new Promise(() => {}));
  const probe = vi.fn().mockResolvedValue(false);
  render(
    <ReaderAccess probe={probe}>
      <Sealed />
    </ReaderAccess>,
  );
  await act(() => vi.advanceTimersByTimeAsync(3001));
  expect(screen.queryByText('download')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('Reopen');
  await act(() => vi.advanceTimersByTimeAsync(8000));
  expect(probe).toHaveBeenCalledTimes(1);
});

it('replaces a stalled request before expiry without losing the current page', async () => {
  const probe = vi
    .fn()
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValue(true);
  render(
    <ReaderAccess probe={probe}>
      <input aria-label="page" />
    </ReaderAccess>,
  );
  const field = screen.getByRole('textbox');
  await act(() => vi.advanceTimersByTimeAsync(5900));
  expect(probe.mock.calls[0][0].aborted).toBe(true);
  expect(screen.getByRole('textbox')).toBe(field);
});
