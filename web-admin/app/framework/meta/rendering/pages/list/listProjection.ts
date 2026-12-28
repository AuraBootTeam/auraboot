import type { ViewConfig } from '~/framework/smart/types/savedView';

// Only opt in for plain desktop tables. Retain hidden columns so toggling
// visibility never needs a second fetch. Complex renderers need the full row.
export function listProjection(
  schema: any,
  table: any,
  view?: ViewConfig | null,
): string | undefined {
  if (
    view?.toolbarActions?.length ||
    view?.cardFields?.length
  )
    return;
  if (
    !Array.isArray(table?.columns) ||
    schema?.dataSource ||
    schema?.linkageRules?.length ||
    schema?.blocks?.some(
      (b: any) => !['table', 'tabs', 'toolbar', 'filter'].includes(b.blockType),
    ) ||
    Object.keys(schema?.extension ?? {}).some((key) => key !== 'mobileUx')
  )
    return;
  const plain = (item: any, keys: string[]) =>
    item && Object.keys(item).every((key) => keys.includes(key));
  if (
    !plain(table, [
      'id',
      'blockType',
      'columns',
      'defaultSort',
      'searchFields',
      'searchPlaceholder',
      'empty',
      'onRowClick',
    ]) ||
    (table.onRowClick && table.onRowClick !== 'navigate')
  )
    return;
  const fields = new Set<string>();
  for (const column of table.columns) {
    if (column?.isActionColumn) {
      if (
        !Array.isArray(column.buttons) ||
        !column.buttons.every(
          (button: any) =>
            plain(button, ['code', 'label', 'action', 'permissionCode', 'danger', 'confirm']) &&
            ['view', 'edit', 'delete'].includes(button.code) &&
            plain(button.action, ['type', 'to']) &&
            ['navigate', 'command'].includes(button.action.type) &&
            !/[{$]/.test(String(button.action.to ?? '') + String(button.confirm ?? '')),
        )
      )
        return;
      continue;
    }
    if (
      !plain(column, ['field', 'width', 'label', 'sortable', 'dictCode', 'renderType', 'hidden']) ||
      (column.renderType && !['tag', 'text'].includes(column.renderType)) ||
      typeof column.field !== 'string' ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(column.field)
    )
      return;
    fields.add(column.field);
  }
  // Saved views can reference fields outside the table's default columns.
  const dependencies: string[] = [];
  for (const column of view?.columns ?? []) {
    if (column.fieldCode !== 'actions') dependencies.push(column.fieldCode);
  }
  if (view?.idField) dependencies.push(view.idField);
  if (view?.groupByField) dependencies.push(view.groupByField);
  for (const group of view?.groupBy ?? []) {
    dependencies.push(group.fieldCode);
    for (const aggregation of group.aggregations ?? []) dependencies.push(aggregation.fieldCode);
  }
  for (const rule of view?.conditionalFormats ?? []) {
    if (rule.value != null && typeof rule.value === 'object') return;
    dependencies.push(rule.fieldCode);
  }
  for (const field of dependencies) {
    if (typeof field !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(field)) return;
    fields.add(field);
  }
  const value = Array.from(fields).join(',');
  return fields.size && fields.size <= 128 && value.length <= 2048 ? value : undefined;
}
