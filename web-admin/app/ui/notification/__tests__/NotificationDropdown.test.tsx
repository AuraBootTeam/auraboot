import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationDropdown } from '../NotificationDropdown';

vi.unmock('react-router');
const http = vi.hoisted(() => ({ fetchResult: vi.fn() }));
vi.mock('~/shared/services/http-client', () => http);
vi.mock('~/hooks/useHydrated', () => ({ useHydrated: () => true }));
vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => ({ locale: 'zh-CN',t: (key: string) => key }) }));
const notification = { id: 'notice',title: 'Review published policy',content: 'Open the exact version',category: 'system',
  priority: 'normal',isRead: false,createdAt: '2026-10-25T00:00:00Z',sourceType: 'announcement',sourceId: 'version' };

describe('notification dropdown failure and recovery', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps long handoff references and remaining quantities visible in the inbox', async () => {
    const item = {
      ...notification,
      id: 'handoff',
      sourceType: 'wms_handoff_due',
      content: 'ST-20261226-001 ' + 'A'.repeat(70) + ' LOT-B 剩余 5.00',
    };
    http.fetchResult.mockResolvedValueOnce({ code: '0', data: { records: [item, notification], total: 2 } });
    render(<MemoryRouter><NotificationDropdown unreadCount={2} onMarkAllRead={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('notification-bell'));
    expect(await screen.findByText(item.content)).toHaveClass('whitespace-normal', '[overflow-wrap:anywhere]');
    expect(screen.getByText(notification.content)).toHaveClass('truncate');
  });

  it('opens the current PDA queue rather than a historical recovery id', async () => {
    const item = { ...notification, id: 87, sourceType: 'wms_kit_recovery', sourceId: 'result-5' };
    http.fetchResult.mockResolvedValueOnce({ code: '0', data: { records: [item], total: 1 } })
      .mockResolvedValueOnce({ code: '0' });
    function CurrentPath() { return <div>{useLocation().pathname}</div>; }
    render(<MemoryRouter><CurrentPath /><NotificationDropdown unreadCount={1} onMarkAllRead={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('notification-bell'));
    fireEvent.click(await screen.findByTestId('notification-item'));
    expect(await screen.findByText('/inventory/pda-tasks')).toBeVisible();
    expect(http.fetchResult).toHaveBeenCalledWith('/api/notifications/87/read', { method: 'put' });
  });

  it('shows a load failure instead of an empty inbox, retries real loading, and restores Escape focus', async () => {
    http.fetchResult.mockResolvedValueOnce({ code: 'UNAVAILABLE', data: null })
      .mockResolvedValueOnce({ code: '0', data: { records: [notification],total: 1 } });
    render(<MemoryRouter><NotificationDropdown unreadCount={1} onMarkAllRead={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('notification-bell'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法加载通知'));
    expect(screen.queryByText('notification.center.empty')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'重试'}));
    await waitFor(() => expect(screen.getByText(notification.title)).toBeVisible());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    screen.getByTestId('mark-all-read-btn').focus();fireEvent.keyDown(document,{key:'Escape'});
    expect(screen.queryByTestId('notification-dropdown-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('notification-bell')).toHaveFocus();
  });

  it('retains unread styling and explains an unconfirmed read-all operation', async () => {
    http.fetchResult.mockResolvedValue({ code: '0', data: { records: [notification],total: 1 } });
    const markAll = vi.fn().mockRejectedValue(new Error('response lost'));
    render(<MemoryRouter><NotificationDropdown unreadCount={1} onMarkAllRead={markAll} /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('notification-bell'));
    await waitFor(() => expect(screen.getByTestId('notification-item')).toBeVisible());
    fireEvent.click(screen.getByTestId('mark-all-read-btn'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未能确认全部已读'));
    expect(screen.getByTestId('notification-item').className).toContain('bg-indigo-50/40');
    expect(markAll).toHaveBeenCalledOnce();
  });
});

it('presents separate counts without double-counting pending work as unread messages', async () => {
  http.fetchResult.mockResolvedValue({code:'0',data:{records:[notification],total:1}});
  const onMarkAllRead = vi.fn();
  render(<MemoryRouter><NotificationDropdown pendingCount={7} unreadCount={2} onMarkAllRead={onMarkAllRead}/></MemoryRouter>);
  const trigger = screen.getByTestId('notification-bell');
  expect(trigger).not.toHaveTextContent('9');
  fireEvent.click(trigger);
  await screen.findByText(notification.title);
  expect(screen.getByTestId('notifications-tab')).toHaveTextContent('2');
  expect(screen.getByTestId('inbox-badge')).toHaveTextContent('7');
  expect(onMarkAllRead).not.toHaveBeenCalled();
});

it('recovers missed notifications without reopening the dropdown', async () => {
  http.fetchResult.mockReset()
    .mockResolvedValueOnce({ code: '0', data: { records: [], total: 0 } })
    .mockResolvedValueOnce({ code: '0', data: { records: [notification], total: 1 } });
  const { unmount } = render(
    <MemoryRouter><NotificationDropdown unreadCount={0} onMarkAllRead={vi.fn()} /></MemoryRouter>,
  );
  fireEvent.click(screen.getByTestId('notification-bell'));
  await waitFor(() => expect(http.fetchResult).toHaveBeenCalledOnce());
  fireEvent(window, new CustomEvent('aura:sse-connected'));
  expect(await screen.findByText(notification.title)).toBeVisible();
  unmount();
  window.dispatchEvent(new CustomEvent('aura:sse-connected'));
  expect(http.fetchResult).toHaveBeenCalledTimes(2);
});

it('shows a delivery committed after the reconnect snapshot in the still-open panel', async () => {
  const empty = { code: '0', data: { records: [], total: 0 } };
  http.fetchResult.mockReset()
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce({ code: '0', data: { records: [notification], total: 1 } });
  const panel = (count: number) => (
    <MemoryRouter><NotificationDropdown unreadCount={count} onMarkAllRead={vi.fn()} /></MemoryRouter>
  );
  const { rerender } = render(panel(0));
  fireEvent.click(screen.getByTestId('notification-bell'));
  await waitFor(() => expect(http.fetchResult).toHaveBeenCalledOnce());
  fireEvent(window, new CustomEvent('aura:sse-connected'));
  await waitFor(() => expect(http.fetchResult).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(notification.title)).not.toBeInTheDocument();
  rerender(panel(1));
  expect(await screen.findByText(notification.title)).toBeVisible();
  rerender(panel(1));
  expect(http.fetchResult).toHaveBeenCalledTimes(3);
});
