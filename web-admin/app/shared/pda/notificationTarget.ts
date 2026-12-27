import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';

/** Never interpret an assignment history ID as a warehouse document ID. */
export function pdaNotificationTarget(sourceType?: string | null): string | undefined {
  switch (sourceType) {
    case 'wms_kit_recovery':
      return '/inventory/pda-tasks';
    case 'wms_handoff_transfer_send':
      return '/inventory/transfer-dispatch';
    case 'wms_handoff_transfer_receive':
      return '/inventory/transfer-receive';
    case 'wms_handoff_hold':
      return '/inventory/inventory-holds';
    case 'wms_handoff_return':
      return '/inventory/return-inspections';
    case 'wms_handoff_issue_post':
    case 'wms_handoff_ship_dispatch':
    case 'wms_handoff_due':
      return '/inventory/task-pool-workbench';
    default:
      return undefined;
  }
}

export async function resolveWarehouseTarget(
  sourceType: string | null,
  notificationId: number,
  queue: string,
): Promise<string> {
  if (sourceType !== 'wms_handoff_hold' && sourceType !== 'wms_handoff_due') return queue;
  try {
    const result = await fetchResult<{ holdPid?: string }>(
      `/api/notifications/${encodeURIComponent(notificationId)}/warehouse-hold`,
      { method: 'get' },
    );
    const pid = result.data?.holdPid;
    if (ResultHelper.isSuccess(result) && typeof pid === 'string' && /^[0-9A-Z]{26}$/.test(pid)) {
      return '/p/inv_inventory_hold/view/' + pid;
    }
  } catch {
    // Offline, unavailable, and historical assignments retain their authorized queue.
  }
  return queue;
}
