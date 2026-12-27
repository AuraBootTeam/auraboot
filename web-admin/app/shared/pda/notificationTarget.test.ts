import { describe, expect, it } from 'vitest';
import { pdaNotificationTarget } from './notificationTarget';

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
