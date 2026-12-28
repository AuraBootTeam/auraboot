import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { lazyPanel } from '../lazyPanel';

it('defers loading until open, keeps the list visible and preserves panel state on reopen', async () => {
  function Panel({ open, label }: { open: boolean; label: string }) {
    const [count, setCount] = useState(0);
    return open ? (
      <button onClick={() => setCount(count + 1)}>
        {label} {count}
      </button>
    ) : null;
  }
  const load = vi.fn(async () => Panel);
  const Deferred = lazyPanel(load);
  const view = (open: boolean, label: string) => (
    <>
      <div>Rows</div>
      <Deferred open={open} label={label} />
    </>
  );
  const { rerender } = render(view(false, 'A'));
  expect(load).not.toHaveBeenCalled();
  rerender(view(true, 'A'));
  expect(screen.getByText('Rows')).toBeVisible();
  fireEvent.click(await screen.findByText('A 0'));
  rerender(view(false, 'A'));
  expect(screen.queryByRole('button')).toBeNull();
  rerender(view(true, 'B'));
  expect(screen.getByText('B 1')).toBeVisible();
  expect(load).toHaveBeenCalledTimes(1);
});
