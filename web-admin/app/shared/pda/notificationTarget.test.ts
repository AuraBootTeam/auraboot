import { describe, expect, it, vi } from 'vitest';
import { pdaNotificationTarget, resolveWarehouseTarget } from './notificationTarget';

describe('warehouse handoff destinations', () => {
  it.each([
    ['transfer_receive', 'transfer-receive'],
    ['transfer_send', 'transfer-dispatch'],
    ['return', 'return-inspections'],
    ['weight', 'task-pool-workbench'],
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

describe('current assignment lookup', () => {
  const pid = '01MATR9H7TY6ZJTDJ112345678';

  it('does not request a hold for other assignments', async () => {
    expect(await resolveWarehouseTarget('wms_handoff_transfer_receive', 1, '/returns')).toBe(
      '/returns',
    );
    expect(http.fetchResult).not.toHaveBeenCalled();
  });

  it.each([
    ['wms_handoff_issue_post', 'outboundPid', 'inv_outbound', 'shipmentPid'],
    ['wms_handoff_ship_dispatch', 'shipmentPid', 'inv_shipment', 'outboundPid'],
  ])('checks current and overdue destinations for %s', async (type, key, model, other) => {
    for (const source of [type, 'wms_handoff_due']) {
      http.fetchResult.mockResolvedValueOnce({ code: '0', data: { [key]: pid } });
      expect(await resolveWarehouseTarget(source, 14, '/queue')).toBe(
        '/p/' + model + '/view/' + pid,
      );
      for (const data of [{}, { [key]: pid, [other]: pid }, { [key]: '../other' }]) {
        http.fetchResult.mockResolvedValueOnce({ code: '0', data });
        expect(await resolveWarehouseTarget(source, 14, '/queue')).toBe('/queue');
      }
    }
    http.fetchResult.mockResolvedValueOnce({ code: '0', data: { [other]: pid } });
    expect(await resolveWarehouseTarget(type, 14, '/queue')).toBe('/queue');
  });

  it.each(['wms_handoff_weight', 'wms_handoff_due'])(
    'opens only a current package for %s',
    async (type) => {
      http.fetchResult.mockResolvedValueOnce({ code: '0', data: { packagePid: pid } });
      expect(await resolveWarehouseTarget(type, 13, '/queue')).toBe(
        '/p/inv_shipment_package/view/' + pid,
      );
      for (const data of [{}, { packagePid: pid, receiptPid: pid }, { packagePid: '../other' }]) {
        http.fetchResult.mockResolvedValueOnce({ code: '0', data });
        expect(await resolveWarehouseTarget(type, 13, '/queue')).toBe('/queue');
      }
    },
  );

  it.each(['wms_handoff_hold', 'wms_handoff_due'])('opens a scoped hold for %s', async (type) => {
    http.fetchResult.mockResolvedValueOnce({ code: '0', data: { holdPid: pid } });
    expect(await resolveWarehouseTarget(type, 12, '/queue')).toBe(
      '/p/inv_inventory_hold/view/' + pid,
    );
    expect(http.fetchResult).toHaveBeenCalledWith('/api/notifications/12/warehouse-assignment', {
      method: 'get',
    });
  });

  it.each(['wms_handoff_return', 'wms_handoff_due'])(
    'opens the assigned receipt for %s',
    async (type) => {
      http.fetchResult.mockResolvedValueOnce({ code: '0', data: { receiptPid: pid } });
      expect(await resolveWarehouseTarget(type, 12, '/queue')).toBe(
        '/p/inv_shipment_return_receipt/view/' + pid,
      );
    },
  );

  it('rejects mismatched, malformed or ambiguous receipts', async () => {
    for (const data of [
      { holdPid: pid },
      { receiptPid: '../other' },
      { receiptPid: pid, holdPid: pid },
      {},
    ]) {
      http.fetchResult.mockResolvedValueOnce({ code: '0', data });
      expect(await resolveWarehouseTarget('wms_handoff_return', 12, '/queue')).toBe('/queue');
    }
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
