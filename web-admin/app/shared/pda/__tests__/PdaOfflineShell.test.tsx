import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PdaOfflineShell } from '../PdaOfflineShell';
import { PDA_SHELL_ROUTES } from '../offlineReplay';

// Exercise real SPA location changes rather than the shared setup's '/' stub.
vi.unmock('react-router');

const operator = { pid: 'operator-one', tenantId: '12' };
const lifecycle = vi.hoisted(() => ({ start: vi.fn(), suspend: vi.fn(), replay: vi.fn() }));
vi.mock('../offlineReplay', async (original) => ({
  ...(await original<typeof import('../offlineReplay')>()),
  startPdaOfflineShell: lifecycle.start,
  suspendPdaOfflineShell: lifecycle.suspend,
  replayNow: lifecycle.replay,
}));

const allowed = vi.hoisted(() => vi.fn((code: string) => code === 'inv.warehouse.manage'));
vi.mock('~/contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: allowed }) }));

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});

describe('authenticated PDA route lifecycle', () => {
  it('activates on SPA entry and suspends when returning to a Quote page', () => {
    render(
      <MemoryRouter initialEntries={['/p/qo_quote_list']}>
        <Link to="/inventory/pda-pick">PDA</Link>
        <Link to="/p/qo_quote_list">Quotes</Link>
        <PdaOfflineShell user={operator} />
      </MemoryRouter>,
    );
    expect(lifecycle.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('PDA'));
    expect(lifecycle.start).toHaveBeenCalledOnce();
    expect(lifecycle.start).toHaveBeenCalledWith('12:operator-one');
    expect(lifecycle.replay).toHaveBeenCalledWith('route-entry');
    fireEvent.click(screen.getByText('Quotes'));
    expect(lifecycle.suspend).toHaveBeenCalledOnce();
    expect(lifecycle.start).toHaveBeenCalledOnce();
  });

  it('waits for authentication and suspends when it is removed', () => {
    const content = (enabled: boolean) => (
      <MemoryRouter initialEntries={['/inventory/pda-tasks']}>
        <PdaOfflineShell user={enabled ? operator : null} />
      </MemoryRouter>
    );
    const { rerender } = render(content(false));
    expect(lifecycle.start).not.toHaveBeenCalled();
    rerender(content(true));
    expect(lifecycle.start).toHaveBeenCalledOnce();
    rerender(content(false));
    expect(lifecycle.suspend).toHaveBeenCalledOnce();
  });

  it('limits shared replenishment detail replay to the handheld entry', () => {
    const detail = '/p/inv_replenishment/view/line-1';
    render(
      <MemoryRouter initialEntries={[detail]}>
        <Link to={detail + '?pda=replenishment'}>Handheld</Link>
        <Link to={detail}>Desktop</Link>
        <PdaOfflineShell user={operator} />
      </MemoryRouter>,
    );
    expect(lifecycle.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Handheld'));
    expect(lifecycle.start).toHaveBeenCalledWith('12:operator-one');
    fireEvent.click(screen.getByText('Desktop'));
    expect(lifecycle.suspend).toHaveBeenCalledOnce();
  });

  it.each(PDA_SHELL_ROUTES)('retains startup replay on %s', (path) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <PdaOfflineShell user={operator} />
      </MemoryRouter>,
    );
    expect(lifecycle.start).toHaveBeenCalledOnce();
    expect(lifecycle.start).toHaveBeenCalledWith('12:operator-one');
    expect(lifecycle.replay).toHaveBeenCalledWith('route-entry');
  });
});

it('does not read the offline queue without a warehouse or count permission', () => {
  allowed.mockReturnValue(false);
  try {
    render(
      <MemoryRouter initialEntries={['/inventory/pda-stockcheck']}>
        <PdaOfflineShell user={{ pid: 'counter', tenantId: 12 }} />
      </MemoryRouter>,
    );
    expect(lifecycle.start).not.toHaveBeenCalled();
    expect(lifecycle.replay).not.toHaveBeenCalled();
  } finally {
    allowed.mockImplementation(code => code === 'inv.warehouse.manage');
  }
});

it('starts a count-only shell on the blind page and suspends it on other PDA pages', () => {
  allowed.mockImplementation(code => code === 'inv.stock_count.record');
  try {
    render(
      <MemoryRouter initialEntries={['/inventory/pda-stockcheck']}>
        <Link to="/inventory/pda-pick">Pick</Link>
        <PdaOfflineShell user={{ pid: 'counter', tenantId: 12 }} />
      </MemoryRouter>,
    );
    expect(lifecycle.start).toHaveBeenCalledWith('12:counter', 'count');
    fireEvent.click(screen.getByText('Pick'));
    expect(lifecycle.suspend).toHaveBeenCalledOnce();
    expect(lifecycle.start).toHaveBeenCalledOnce();
  } finally {
    allowed.mockImplementation(code => code === 'inv.warehouse.manage');
  }
});
