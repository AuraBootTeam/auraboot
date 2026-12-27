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
    case 'wms_handoff_weight':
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
  const due = sourceType === 'wms_handoff_due';
  if (
    !due &&
    sourceType !== 'wms_handoff_issue_post' &&
    sourceType !== 'wms_handoff_ship_dispatch' &&
    sourceType !== 'wms_handoff_weight' &&
    sourceType !== 'wms_handoff_hold' &&
    sourceType !== 'wms_handoff_return'
  )
    return queue;
  try {
    const result = await fetchResult<{
      holdPid?: string;
      receiptPid?: string;
      packagePid?: string;
      outboundPid?: string;
      shipmentPid?: string;
    }>(`/api/notifications/${encodeURIComponent(notificationId)}/warehouse-assignment`, {
      method: 'get',
    });
    if (!ResultHelper.isSuccess(result)) return queue;
    const { holdPid, receiptPid, packagePid, outboundPid, shipmentPid } = result.data ?? {};
    if (
      [holdPid, receiptPid, packagePid, outboundPid, shipmentPid].filter(
        (value) => value !== undefined,
      ).length !== 1
    )
      return queue;
    const pid = receiptPid ?? holdPid ?? packagePid ?? outboundPid ?? shipmentPid;
    if (typeof pid !== 'string' || !/^[0-9A-Z]{26}$/.test(pid)) return queue;
    if (outboundPid && (due || sourceType === 'wms_handoff_issue_post'))
      return '/p/inv_outbound/view/' + pid;
    if (shipmentPid && (due || sourceType === 'wms_handoff_ship_dispatch'))
      return '/p/inv_shipment/view/' + pid;
    if (packagePid && (due || sourceType === 'wms_handoff_weight'))
      return '/p/inv_shipment_package/view/' + pid;
    if (receiptPid && (due || sourceType === 'wms_handoff_return'))
      return '/p/inv_shipment_return_receipt/view/' + pid;
    if (holdPid && (due || sourceType === 'wms_handoff_hold'))
      return '/p/inv_inventory_hold/view/' + pid;
  } catch {
    // Offline, unavailable, and historical assignments retain their authorized queue.
  }
  return queue;
}
