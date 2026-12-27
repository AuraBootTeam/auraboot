import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { reconnectQueryIds, useReconnectRefresh } from '../useReconnectRefresh';

const connect = (connectionId: number) =>
  window.dispatchEvent(new CustomEvent('aura:sse-connected', { detail: { connectionId } }));

it('limits refresh to named queries outside permission-hidden tabs', () => {
  expect(reconnectQueryIds(undefined, new Set())).toEqual([]);
  expect(
    reconnectQueryIds(
      {
        work: { type: 'namedQuery' },
        hidden: { type: 'namedQuery' },
        edit: { type: 'api' },
        malformed: null,
      },
      new Set(['hidden']),
    ),
  ).toEqual(['work']);
});

it('coalesces hidden reconnects and uses the latest callback once visible', () => {
  const old = vi.fn();
  const current = vi.fn();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const { rerender, unmount } = renderHook((fn: () => void) => useReconnectRefresh(true, fn), {
    initialProps: old,
  });
  try {
    connect(1);
    window.dispatchEvent(new Event('offline'));
    connect(2);
    connect(3);
    rerender(current);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    connect(3);
    expect(old).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    hidden.mockRestore();
  }
  connect(4);
  expect(current).toHaveBeenCalledTimes(1);
});
