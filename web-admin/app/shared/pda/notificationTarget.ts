/** Historical alerts must resolve against the current user's live queue, never a stale assignment. */
export function pdaNotificationTarget(sourceType?: string | null): string | undefined {
  return sourceType === 'wms_kit_recovery' ? '/inventory/pda-tasks' : undefined;
}
