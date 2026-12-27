import { describe, expect, it, vi } from 'vitest';
import { pdaNotificationTarget, resolveWarehouseTarget } from './notificationTarget';

describe('warehouse handoff destinations', () => {
  it.each([
    ['transfer_receive', 'transfer-receive'],
    ['transfer_send', 'transfer-dispatch'],
    ['return', 'return-inspections'],
    ['hold', 'inventory-holds'],
    ['issue_post', 'task-pool-workbench'],
    ['ship_dispatch', 'task-pool-workbench'],
    ['due', 'task-pool-workbench'],
  ])('routes %s to the current queue', (kind, path) => {
    expect(pdaNotificationTarget('wms_handoff_' + kind)).toBe('/inventory/' + path);
  });

  it('leaves unrelated messages untouched', () => {
    expect(pdaNotificationTarget('announcement')).toBeUndefined();
    expect(pdaNotificationTarget('wms_handoff_other')).toBeUndefined();
  });
});

const http = vi.hoisted(() => ({ fetchResult: vi.fn() }));
vi.mock('~/shared/services/http-client', () => http);

describe('current hold lookup', () => {
  const pid = '01MATR9H7TY6ZJTDJ112345678';

  it('does not request a hold for other assignments', async () => {
    expect(await resolveWarehouseTarget('wms_handoff_return', 1, '/returns')).toBe('/returns');
    expect(http.fetchResult).not.toHaveBeenCalled();
  });

  it.each(['wms_handoff_hold', 'wms_handoff_due'])('opens a scoped hold for %s', async (type) => {
    http.fetchResult.mockResolvedValueOnce({ code: '0', data: { holdPid: pid } });
    expect(await resolveWarehouseTarget(type, 12, '/queue')).toBe(
      '/p/inv_inventory_hold/view/' + pid,
    );
    expect(http.fetchResult).toHaveBeenCalledWith('/api/notifications/12/warehouse-hold', {
      method: 'get',
    });
  });

  it('falls back to the queue for stale, malformed, denied and unavailable destinations', async () => {
    http.fetchResult
      .mockResolvedValueOnce({ code: '0', data: {} })
      .mockResolvedValueOnce({ code: '0', data: { holdPid: '../other' } })
      .mockResolvedValueOnce({ code: '403', data: { holdPid: pid } })
      .mockRejectedValueOnce(new Error('offline'));
    for (let i = 0; i < 4; i++) {
      expect(await resolveWarehouseTarget('wms_handoff_hold', 12, '/queue')).toBe('/queue');
    }
  });
});
