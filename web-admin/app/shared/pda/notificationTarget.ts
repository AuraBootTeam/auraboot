/** Always reopen the current authorized queue. Historical assignments may no longer be actionable. */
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
