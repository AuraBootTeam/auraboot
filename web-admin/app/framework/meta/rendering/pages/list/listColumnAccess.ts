import type { ColumnConfig } from '~/framework/meta/schemas/types';

// Use the original declarations: a saved view can project a field without its metadata.
export function deniedListFields(columns: ColumnConfig[], hasPermission: (code: string) => boolean) {
  return columns
    .filter(column => column.permissionCode && !hasPermission(column.permissionCode))
    .map(column => column.field);
}

export function listColumnAccess(fields: string[]) {
  const denied = new Set(fields);
  return {
    showColumn: ({ field }: { field: string }) => !denied.has(field),
    resolveFilter: ({ fieldCode }: { fieldCode: string }) => !denied.has(fieldCode),
  };
}
