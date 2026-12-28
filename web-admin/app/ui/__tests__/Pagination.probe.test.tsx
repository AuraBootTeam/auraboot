import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Pagination } from '../Pagination';

describe('pagination with an unknown count', () => {
  it('uses next and previous without inventing a last page, and counts only on demand', async () => {
    const change = vi.fn();
    const count = vi.fn(async () => {});
    const props = { current: 2, pageSize: 20, onChange: change, onRequestTotal: count };
    const view = render(<Pagination {...props} total={null} hasNext hasPrevious />);
    expect(screen.queryByTestId('pagination-last')).toBeNull();
    fireEvent.click(screen.getByTestId('pagination-next'));
    expect(change).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByTestId('pagination-prev'));
    expect(change).toHaveBeenCalledWith(1);
    expect(count).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('pagination-count'));
    await waitFor(() => expect(screen.getByTestId('pagination-count')).toBeEnabled());
    expect(count).toHaveBeenCalledTimes(1);
    view.rerender(<Pagination {...props} total={103} />);
    fireEvent.click(screen.getByTestId('pagination-last'));
    expect(change).toHaveBeenLastCalledWith(6);
    expect(screen.queryByTestId('pagination-count')).toBeNull();
  });

  it('leaves a way back from an empty later page without an exact count', () => {
    render(
      <Pagination
        current={4}
        pageSize={20}
        total={null}
        hasPrevious
        hasNext={false}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('pagination-prev')).toBeEnabled();
    expect(screen.getByTestId('pagination-next')).toBeDisabled();
    expect(screen.queryByTestId('pagination-count')).toBeNull();
  });
});
