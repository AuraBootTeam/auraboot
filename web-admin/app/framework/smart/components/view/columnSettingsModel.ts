import type { ColumnConfig as ViewColumnConfig, RowHeight } from '~/framework/smart/types/savedView';

export interface ColumnSettingsDefinition {
  field: string;
  label: string;
  mandatory?: boolean;
  dataType?: string;
  group?: 'business' | 'system';
  defaultVisible?: boolean;
  defaultWidth?: number;
  defaultFrozenPosition?: 'left' | 'right';
}

export interface ColumnSettingsRow extends ViewColumnConfig {
  label: string;
  dataType: string;
  group: 'business' | 'system';
  defaultVisible: boolean;
  defaultWidth?: number;
  mandatory?: boolean;
}

export interface ColumnSettingsSavePayload {
  columns: ViewColumnConfig[];
  rowHeight: RowHeight;
}

export function buildColumnSettingsRows(
  allColumns: ColumnSettingsDefinition[],
  viewColumns?: ViewColumnConfig[],
): ColumnSettingsRow[] {
  const viewColumnMap = new Map((viewColumns ?? []).map((column) => [column.fieldCode, column]));
  return allColumns
    .map((definition, index) => {
      const saved = viewColumnMap.get(definition.field);
      return {
        fieldCode: definition.field,
        label: definition.label,
        dataType: definition.dataType || 'text',
        group: definition.group || 'business',
        defaultVisible: definition.defaultVisible !== false,
        defaultWidth: definition.defaultWidth,
        ...(definition.mandatory === true ? { mandatory: true } : {}),
        visible:
          definition.mandatory === true
            ? true
            : (saved?.visible ?? definition.defaultVisible !== false),
        width: saved?.width,
        order: saved?.order ?? index,
        frozen: saved?.frozen ?? Boolean(saved?.frozenPosition ?? definition.defaultFrozenPosition),
        frozenPosition: saved?.frozenPosition ?? definition.defaultFrozenPosition,
      } satisfies ColumnSettingsRow;
    })
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
}

export function serializeColumnSettings(rows: ColumnSettingsRow[]): ViewColumnConfig[] {
  return rows.map((row, order) => ({
    fieldCode: row.fieldCode,
    visible: row.mandatory || row.visible !== false,
    ...(row.width ? { width: Math.min(600, Math.max(80, row.width)) } : {}),
    order,
    frozen: Boolean(row.frozen && row.frozenPosition),
    ...(row.frozen && row.frozenPosition
      ? { frozen: true, frozenPosition: row.frozenPosition }
      : {}),
  }));
}
