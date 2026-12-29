/**
 * ListTable — Extracted table rendering from ListPageContent.
 *
 * Wraps the <table> with DndContext + SortableContext from @dnd-kit for
 * column reordering via drag-and-drop.
 *
 * Renders:
 * - thead with DraggableColumnHeader for each data column
 * - tbody with loading state, empty state, grouped rows, and data rows
 * - Inline editing support, conditional format styles, row selection
 */
import { defaultColumn, fieldPresentation } from '../fieldPresentation';
import React, { useMemo, useCallback, useRef, useState, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy, arrayMove } from '@dnd-kit/sortable';
import type {
  ColumnConfig,
  ButtonConfig,
  TreeConfig,
  RowExpansionConfig,
} from '~/framework/meta/schemas/types';
import { RowExpansion, rowExpansionLabel } from './RowExpansion';
import {
  ROW_HEIGHT_CONFIG,
  DEFAULT_ROW_HEIGHT,
  type SortConfig,
  type RowHeight,
} from '~/framework/smart/types/savedView';
import { DraggableColumnHeader } from './DraggableColumnHeader';
import { COMPACT_COLUMN_WIDTH, fitDefaultColumnWidths } from './responsiveColumnWidths';
import { RowActionButtons } from './RowActionButtons';
import {
  desktopRowActions,
  estimateActionColumnWidth,
  partitionRowActions,
} from './actionColumnWidth';
import { SummaryRow, hasAnyAggregate } from './SummaryRow';
import { buildRowTree, flattenVisible, collectAllNodeIds } from './rowTree';
import { InlineEditCell } from '~/framework/meta/rendering/components/InlineEditCell';
import { deriveTestId } from '~/framework/meta/rendering/utils/deriveTestId';
import { getPublicRecordKey } from '~/framework/meta/utils/publicRecordId';
import { cn } from '~/utils/cn';

interface DictItem {
  value: string;
  label: string;
  extension?: Record<string, any>;
}

const DEFAULT_COLUMN_WIDTH = 160;
const SELECTION_COLUMN_WIDTH = 40;
// Per-depth left indent (px) for tree rows (T10). Matches the SubTable /
// TreeView indent feel; the chevron sits within this space.
const TREE_INDENT_PX = 20;

const normalizeRowHeight = (value: unknown): RowHeight =>
  typeof value === 'string' && value in ROW_HEIGHT_CONFIG
    ? (value as RowHeight)
    : DEFAULT_ROW_HEIGHT;

function isAutoFillColumn(column: ColumnConfig): boolean {
  if (column.isActionColumn) return false;
  const renderHint = String((column as any).renderType ?? column.valueType ?? '').toLowerCase();
  if (renderHint === 'tag' || renderHint === 'boolean' || renderHint === 'progress') return false;
  if (column.dictCode) return false;
  if (column.align === 'center' || column.align === 'right') return false;
  return true;
}

export interface ListTableProps {
  mobileLayout?: 'cards' | 'auto';
  workspace?: boolean;
  columns: ColumnConfig[];
  data: Record<string, any>[];
  loading: boolean;
  activeSorts: SortConfig[];
  selectedIds: Set<string>;
  rowHeight?: RowHeight;
  modelCode: string;
  columnOrder: string[];
  onColumnReorder: (newOrder: string[]) => void;
  onColumnResize: (field: string, width: number) => void;
  onToggleSort: (field: string, multiSort: boolean) => void;
  onSelectRow: (id: string, checked: boolean) => void;
  onSelectAll: (checked: boolean) => void;
  onRowClick: (record: Record<string, any>) => void;
  onContextMenu: (e: React.MouseEvent, column: ColumnConfig) => void;
  renderCellContent: (record: any, column: ColumnConfig, rowIndex: number) => React.ReactNode;
  evaluateVisibleWhen: (expr: string | undefined, record?: Record<string, any>) => boolean;
  canUseButton?: (button: ButtonConfig) => boolean;
  resolveButtonLabel: (button: ButtonConfig) => string;
  handleAction: (button: ButtonConfig, record?: Record<string, any>) => void;
  resolveColumnLabel: (column: ColumnConfig) => string;
  columnWidths: Record<string, number>;
  groupedData?: Array<{ key: string; rows: Record<string, any>[]; count: number }> | null;
  groupByField?: string;
  collapsedGroups: Set<string>;
  onToggleGroupCollapse: (key: string) => void;
  getRowStyle?: (record: Record<string, any>) => React.CSSProperties | undefined;
  previewRecordId?: string | null;
  t: (key: string) => string;
  /** Localized business empty-state copy resolved by the page renderer. */
  emptyTitle?: string;
  emptyDescription?: string;
  onInlineSave?: (field: string, value: any, record: Record<string, any>) => Promise<void>;
  dictDataCache?: Map<string, DictItem[]>;
  enableSelection?: boolean;
  /**
   * Column summary/footer row (T10). `undefined` → auto (shown when any column
   * declares an `aggregate`); `false` suppresses it; `true` forces it.
   */
  showSummaryRow?: boolean;
  /** Active locale for summary number/currency formatting (default 'en'). */
  locale?: string;
  /**
   * Expandable tree rows (T10). DSL opt-in via the table block
   * (`table.treeConfig`). When set, self-referencing rows (by `treeConfig.
   * parentField`) render as an indented tree with expand/collapse chevrons in
   * the first data column. When unset, the table renders flat exactly as
   * before. Tree mode disables row virtualization (tree datasets are small and
   * virtualization assumes a flat, uniform list — same trade-off as grouping).
   */
  treeConfig?: TreeConfig;
  rowExpansion?: RowExpansionConfig;
}

function readOnlyContent(column: ColumnConfig, value: unknown, content: React.ReactNode) {
  // Do not expose a reference PID or a raw dictionary key behind a resolved label.
  const plain = !column.dictCode && !column.presentation &&
    !/^(reference|lookup|user|relation|tag)$/i.test(String((column as { renderType?: string }).renderType || column.valueType || ''));
  const title = plain && (typeof value === 'number' ||
    (typeof value === 'string' && !/^(?:[0-9A-HJKMNP-TV-Z]{26}|[0-9a-f]{8}-[0-9a-f-]{27,})$/i.test(value)))
    ? String(value) : undefined;
  return (
    <div
      className={`max-w-full min-w-0 ${column.ellipsis === false ? 'break-words whitespace-normal' : 'truncate'}`}
      title={title}
    >
      {content}
    </div>
  );
}

// Quantize horizontal updates so small trackpad moves reuse the same cells.
// At most half a step of drift, leaving at least 160px for the next paint.
const COLUMN_STEP = 480;
const COLUMN_BUFFER = 400;
const columnOffset = (left: number) => Math.round(left / COLUMN_STEP) * COLUMN_STEP;

type BodyColumn = {
  column: ColumnConfig;
  style: React.CSSProperties;
  className: string;
  start: number;
  end: number;
  persistent: boolean;
};
type BodySlot = BodyColumn | { gap: number };
type CellProps = Pick<ListTableProps, 'renderCellContent' | 'onInlineSave' | 'dictDataCache'> & {
  record: Record<string, any>;
  index: number;
};

// Keep the native column grid intact, including the positions of sticky cells.
const BodyCells = React.memo(function BodyCells({
  slots,
  ...props
}: CellProps & { slots: BodySlot[] }) {
  return slots.map((slot, position) =>
    'gap' in slot ? (
      <td key={`gap-${position}`} aria-hidden="true" colSpan={slot.gap} className="p-0" />
    ) : (
      <BodyCell key={slot.column.field} slot={slot} {...props} />
    ),
  );
});

// Adjacent windows share column descriptors. Only render newly exposed values.
const BodyCell = React.memo(function BodyCell({
  slot,
  record,
  index,
  renderCellContent,
  onInlineSave,
  dictDataCache,
}: CellProps & { slot: BodyColumn }) {
  const { column } = slot;
  const value = record[column.field];
  const content = renderCellContent(record, column, index);
  return (
    <td
      style={slot.style}
      data-cell-role={column.presentation?.kind === 'object' ? 'identity' : fieldPresentation(column)}
      data-testid={`table-cell-${index}-${column.field}`}
      className={slot.className}
    >
      {column.editable && onInlineSave ? (
        <InlineEditCell
          column={column}
          value={record[column.field]}
          record={record}
          onSave={onInlineSave}
          editable
          dictItems={
            column.dictCode && dictDataCache
              ? (dictDataCache.get(column.dictCode) ?? [])
              : undefined
          }
        >
          {content}
        </InlineEditCell>
      ) : (
        readOnlyContent(column, value, content)
      )}
    </td>
  );
});

export const ListTable = React.memo(function ListTable({
  mobileLayout,
  columns,
  workspace = false,
  data,
  loading,
  activeSorts,
  selectedIds,
  rowHeight,
  modelCode,
  columnOrder,
  onColumnReorder,
  onColumnResize,
  onToggleSort,
  onSelectRow,
  onSelectAll,
  onRowClick,
  onContextMenu,
  renderCellContent: renderBaseCellContent,
  evaluateVisibleWhen,
  canUseButton = () => true,
  resolveButtonLabel,
  handleAction,
  resolveColumnLabel,
  columnWidths,
  groupedData,
  groupByField,
  collapsedGroups,
  onToggleGroupCollapse,
  getRowStyle,
  previewRecordId,
  t,
  emptyTitle,
  emptyDescription,
  onInlineSave,
  dictDataCache,
  enableSelection = true,
  showSummaryRow,
  locale = 'en',
  treeConfig,
  rowExpansion,
}: ListTableProps) {
  const effectiveRowHeight = normalizeRowHeight(rowHeight);
  const dense = !workspace && !rowHeight && columns.length >= 6 && data.length >= 10;
  const rowHeightCfg = workspace
    ? { ...ROW_HEIGHT_CONFIG[effectiveRowHeight], px: 64, pyClass: 'py-3' }
    : dense ? { px: 38, pyClass: 'py-1' } : ROW_HEIGHT_CONFIG[effectiveRowHeight];
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [expandedDetails, setExpandedDetails] = useState<Set<string>>(new Set());
  const expansionDefinition = JSON.stringify(rowExpansion);
  const expansionRows = rowExpansion
    ? JSON.stringify(data.map((record) => getPublicRecordKey(record)))
    : '';
  useEffect(() => {
    setExpandedDetails(new Set());
  }, [expansionRows, modelCode, expansionDefinition]);

  const getColumnWidth = useCallback(
    (column: ColumnConfig) => {
      const configuredWidth = columnWidths[column.field] ?? column.width;
      const numericWidth =
        typeof configuredWidth === 'number' ? configuredWidth : Number(configuredWidth);
      return Number.isFinite(numericWidth) && numericWidth > 0
        ? numericWidth
        : column.presentation?.kind === 'object'
          ? 280
          : DEFAULT_COLUMN_WIDTH;
    },
    [columnWidths],
  );

  // Separate action column from data columns, then order data columns. Frozen
  // columns must also move to their physical edge: sticky positioning alone
  // leaves a "left-pinned" field stranded in the middle until horizontal scroll.
  const { orderedDataColumns, actionColumn } = useMemo(() => {
    const actionCol = columns.find((c) => c.isActionColumn);
    const dataCols = columns.filter((c) => !c.isActionColumn).map(defaultColumn);

    // Apply column order if provided
    if (columnOrder.length > 0) {
      const orderMap = new Map(columnOrder.map((field, idx) => [field, idx]));
      dataCols.sort((a, b) => {
        const idxA = orderMap.get(a.field) ?? 999;
        const idxB = orderMap.get(b.field) ?? 999;
        return idxA - idxB;
      });
    }

    const frozenRank = (column: ColumnConfig) => {
      const position = column.fixed || (column as any).frozenPosition;
      return position === 'left' ? 0 : position === 'right' ? 2 : 1;
    };
    dataCols.sort((left, right) => frozenRank(left) - frozenRank(right));

    return { orderedDataColumns: dataCols, actionColumn: actionCol };
  }, [columns, columnOrder]);

  // Sortable IDs for DndContext
  const sortableIds = useMemo(
    () => orderedDataColumns.map((col) => col.field),
    [orderedDataColumns],
  );

  // Size the action column to the labels it actually renders. A hard-coded width
  // silently clipped longer labels ("统一设计器"), which wrapped and inflated every
  // row. DSL `width` still wins — it is the escape hatch, not the norm.
  // A mobile-only button has a desktop twin under another code; rendering both lists the same
  // command twice. The rendered set and the width estimate go through the same filter.
  const actionButtons = useMemo(
    () => desktopRowActions(actionColumn?.buttons ?? []),
    [actionColumn],
  );

  const actionColumnWidth = useMemo(() => {
    if (!actionColumn) return 0;
    if (actionColumn.width) return getColumnWidth(actionColumn);
    const { inline, overflow } = partitionRowActions(actionButtons);
    return estimateActionColumnWidth(inline.map(resolveButtonLabel), {
      hasOverflow: overflow.length > 0,
    });
  }, [actionButtons, actionColumn, getColumnWidth, resolveButtonLabel]);

  const baseTableWidth = useMemo(() => {
    const selectionWidth = enableSelection ? SELECTION_COLUMN_WIDTH : 0;
    const dataWidth = orderedDataColumns.reduce((sum, column) => sum + getColumnWidth(column), 0);
    return selectionWidth + dataWidth + actionColumnWidth;
  }, [actionColumnWidth, enableSelection, getColumnWidth, orderedDataColumns]);

  const renderedColumnWidths = useMemo(() => {
    const baseWidths = Object.fromEntries(
      orderedDataColumns.map((column) => [column.field, getColumnWidth(column)]),
    );
    if (!workspace && containerWidth > 0 && containerWidth < baseTableWidth) {
      return fitDefaultColumnWidths(
        orderedDataColumns.map(column => ({ ...column, label: resolveColumnLabel(column) })),
        baseWidths,
        columnWidths,
        containerWidth - (enableSelection ? SELECTION_COLUMN_WIDTH : 0) - actionColumnWidth,
      );
    }
    const extraWidth = Math.max(0, containerWidth - baseTableWidth);
    if (extraWidth <= 0 || orderedDataColumns.length === 0) return baseWidths;

    // Personal widths are explicit user choices, not defaults to stretch.
    const flexibleColumns = orderedDataColumns.filter(
      (column) => !Object.hasOwn(columnWidths, column.field),
    );
    if (flexibleColumns.length === 0) return baseWidths;
    const fillColumns = flexibleColumns.filter(isAutoFillColumn);
    const targets = fillColumns.length > 0 ? fillColumns : flexibleColumns;
    const targetBaseWidth = targets.reduce((sum, column) => sum + baseWidths[column.field], 0);
    const equalShare = extraWidth / targets.length;

    for (const column of targets) {
      const baseWidth = baseWidths[column.field];
      const weightedExtra =
        targetBaseWidth > 0 ? extraWidth * (baseWidth / targetBaseWidth) : equalShare;
      baseWidths[column.field] = Math.round(baseWidth + weightedExtra);
    }

    return baseWidths;
  }, [
    actionColumnWidth,
    baseTableWidth,
    columnWidths,
    containerWidth,
    enableSelection,
    getColumnWidth,
    orderedDataColumns,
    resolveColumnLabel,
    workspace,
  ]);

  const compactSpacing = (!workspace && orderedDataColumns.length >= 6) || orderedDataColumns.some(
    (column) => renderedColumnWidths[column.field] < getColumnWidth(column),
  );

  const getRenderedColumnWidth = useCallback(
    (column: ColumnConfig) => renderedColumnWidths[column.field] ?? getColumnWidth(column),
    [getColumnWidth, renderedColumnWidths],
  );

  const frozenOffsets = useMemo(() => {
    const offsets = new Map<string, number>();
    let leftOffset = enableSelection ? SELECTION_COLUMN_WIDTH : 0;
    for (const column of orderedDataColumns) {
      if ((column.fixed || (column as any).frozenPosition) !== 'left') continue;
      offsets.set(column.field, leftOffset);
      leftOffset += getRenderedColumnWidth(column);
    }

    let rightOffset = actionColumnWidth;
    for (const column of [...orderedDataColumns].reverse()) {
      if ((column.fixed || (column as any).frozenPosition) !== 'right') continue;
      offsets.set(column.field, rightOffset);
      rightOffset += getRenderedColumnWidth(column);
    }
    return offsets;
  }, [actionColumnWidth, enableSelection, getRenderedColumnWidth, orderedDataColumns]);

  const renderedTableWidth = useMemo(() => {
    const selectionWidth = enableSelection ? SELECTION_COLUMN_WIDTH : 0;
    const dataWidth = orderedDataColumns.reduce(
      (sum, column) => sum + getRenderedColumnWidth(column),
      0,
    );
    return selectionWidth + dataWidth + actionColumnWidth;
  }, [actionColumnWidth, enableSelection, getRenderedColumnWidth, orderedDataColumns]);

  const getCellStyle = useCallback(
    (column: ColumnConfig): React.CSSProperties => {
      const width = getRenderedColumnWidth(column);
      const frozenPosition = column.fixed || (column as any).frozenPosition;
      return {
        width: `${width}px`,
        maxWidth: `${width}px`,
        ...(frozenPosition === 'left' ? { left: `${frozenOffsets.get(column.field) ?? 0}px` } : {}),
        ...(frozenPosition === 'right'
          ? { right: `${frozenOffsets.get(column.field) ?? 0}px` }
          : {}),
      };
    },
    [frozenOffsets, getRenderedColumnWidth],
  );

  useEffect(() => {
    const element = scrollContainerRef.current;
    if (!element) return;

    const updateWidth = () => setContainerWidth(element.clientWidth);
    updateWidth();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // DnD sensors — PointerSensor with distance threshold to avoid accidental drags
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  );

  // Handle drag end — reorder columns
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const oldIndex = sortableIds.indexOf(String(active.id));
      const newIndex = sortableIds.indexOf(String(over.id));
      if (oldIndex === -1 || newIndex === -1) return;

      const newOrder = arrayMove(sortableIds, oldIndex, newIndex);
      onColumnReorder(newOrder);
    },
    [sortableIds, onColumnReorder],
  );

  // Checkbox state
  const allSelected = enableSelection && selectedIds.size > 0 && selectedIds.size === data.length;
  const someSelected = enableSelection && selectedIds.size > 0 && selectedIds.size < data.length;

  // Visible data when grouping is active (exclude collapsed groups)
  const visibleData = useMemo(() => {
    if (!groupedData || !groupByField) return data;
    return data.filter((r) => !collapsedGroups.has(String(r[groupByField] ?? '(empty)')));
  }, [data, groupedData, groupByField, collapsedGroups]);

  // Tree rows (T10) — only active when `treeConfig` is configured AND grouping
  // is not (the two are mutually exclusive layouts). Build the nested tree from
  // the current page's rows and flatten it down to the rows currently visible
  // given `expandedTreeIds`. The first data column gets per-depth indent + a
  // chevron for nodes that have children (see the row render below).
  const treeMode = !!treeConfig && !groupedData;
  const treeIdField = 'pid';
  const rowTree = useMemo(() => {
    if (!treeMode) return [];
    return buildRowTree(data, { idField: treeIdField, parentField: treeConfig!.parentField });
  }, [treeMode, data, treeConfig]);
  // Expanded node ids. Initialised to "all expanded" when the config opts in
  // (`defaultExpanded` defaults to true), recomputed when the underlying tree
  // identity changes so newly loaded data starts in the configured state.
  const [expandedTreeIds, setExpandedTreeIds] = useState<Set<string>>(new Set());
  const lastTreeSignatureRef = useRef<string>('');
  useEffect(() => {
    if (!treeMode) return;
    const signature = data.map((r) => String(r.pid ?? r.id ?? '')).join('|');
    if (signature === lastTreeSignatureRef.current) return;
    lastTreeSignatureRef.current = signature;
    const defaultExpanded = treeConfig?.defaultExpanded ?? true;
    setExpandedTreeIds(
      defaultExpanded
        ? collectAllNodeIds(rowTree, { idField: treeIdField, parentField: treeConfig!.parentField })
        : new Set<string>(),
    );
  }, [treeMode, data, rowTree, treeConfig]);
  const toggleTreeRow = useCallback((id: string) => {
    setExpandedTreeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const visibleTreeRows = useMemo(() => {
    if (!treeMode) return [];
    return flattenVisible(rowTree, expandedTreeIds, {
      idField: treeIdField,
      parentField: treeConfig!.parentField,
    });
  }, [treeMode, rowTree, expandedTreeIds, treeConfig]);

  // Column summary/footer row (T10). Auto-show when any column declares an
  // `aggregate`; an explicit `showSummaryRow` prop overrides. Aggregates cover
  // the rows currently rendered on this page (see SummaryRow / columnAggregation).
  const columnsHaveAggregate = useMemo(
    () => hasAnyAggregate(orderedDataColumns),
    [orderedDataColumns],
  );
  const renderSummaryRow =
    showSummaryRow === false ? false : (showSummaryRow ?? false) || columnsHaveAggregate;

  // Virtual scrolling threshold — only virtualize when we have many rows.
  // Tree mode opts out (rows aren't a flat uniform list — same as grouping).
  const VIRTUAL_THRESHOLD = 50;
  const [preferTable, setPreferTable] = useState(false);
  const [printing, setPrinting] = useState(false);
  const automatic = mobileLayout === 'auto' && baseTableWidth > containerWidth;
  const narrowRecords =
    (automatic || mobileLayout === 'cards') &&
    containerWidth > 0 &&
    containerWidth <= 640 &&
    !treeMode &&
    !groupedData &&
    !rowExpansion &&
    !renderSummaryRow &&
    (automatic || !enableSelection) &&
    !orderedDataColumns.some((column) => column.editable && onInlineSave);
  const cards = narrowRecords && !printing && !(automatic && preferTable);
  const zh = locale.startsWith('zh');
  const enableVirtualization =
    !cards &&
    !loading &&
    visibleData.length >= VIRTUAL_THRESHOLD &&
    !groupedData &&
    !treeMode &&
    !rowExpansion;

  const padding = rowHeightCfg.pyClass;
  const bodyColumns = useMemo(() => {
    let end = enableSelection ? SELECTION_COLUMN_WIDTH : 0;
    return orderedDataColumns.map((column) => {
      const start = end;
      end += getRenderedColumnWidth(column);
      const tdFrozenPos = column.fixed || (column as any).frozenPosition;
      const tdFrozenLeft = tdFrozenPos === 'left';
      const tdFrozenRight = tdFrozenPos === 'right';
      return {
        column,
        start,
        end,
        persistent:
          tdFrozenLeft ||
          tdFrozenRight ||
          !!column.editable ||
          column.ellipsis === false ||
          column.presentation?.kind === 'object',
        style: getCellStyle(column),
        className: `${compactSpacing || getRenderedColumnWidth(column) < COMPACT_COLUMN_WIDTH ? 'px-3' : 'px-6'} ${padding} text-text-2 ${enableVirtualization ? 'overflow-hidden' : ''} text-sm whitespace-nowrap ${
          column.align === 'right' ? 'text-right' : column.align === 'center' ? 'text-center' : ''
        } ${
          tdFrozenRight
            ? 'border-border bg-panel group-hover:bg-hover sticky right-0 z-10 border-l shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.2)]'
            : tdFrozenLeft
              ? 'border-border bg-panel group-hover:bg-hover sticky left-0 z-10 border-r shadow-[2px_0_4px_-2px_rgba(0,0,0,0.1)]'
              : ''
        }`,
      };
    });
  }, [
    compactSpacing,
    enableSelection,
    enableVirtualization,
    getCellStyle,
    getRenderedColumnWidth,
    orderedDataColumns,
    padding,
  ]);

  const windowColumns =
    !cards &&
    !treeMode &&
    !groupedData &&
    !rowExpansion &&
    bodyColumns.length >= 30 &&
    containerWidth > 0 &&
    renderedTableWidth > containerWidth;
  const [scrollLeft, setScrollLeft] = useState(0);
  React.useLayoutEffect(() => {
    const element = scrollContainerRef.current;
    if (!element || !windowColumns) return;
    let previous = columnOffset(element.scrollLeft);
    setScrollLeft(previous);
    const update = () => {
      const left = columnOffset(element.scrollLeft);
      if (previous === left) return;
      previous = left;
      setScrollLeft(left);
    };
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    element.addEventListener('scroll', update, { passive: true });
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      element.removeEventListener('scroll', update);
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, [windowColumns]);

  const slots = useMemo(() => {
    if (!windowColumns || printing) return bodyColumns;
    const result: BodySlot[] = [];
    for (const cell of bodyColumns) {
      if (
        cell.persistent ||
        (cell.end > scrollLeft - COLUMN_BUFFER &&
          cell.start < scrollLeft + containerWidth + COLUMN_BUFFER)
      ) {
        result.push(cell);
      } else {
        const last = result.at(-1);
        if (last && 'gap' in last && last.gap < 1000) last.gap++;
        else result.push({ gap: 1 });
      }
    }
    return result;
  }, [bodyColumns, containerWidth, printing, scrollLeft, windowColumns]);

  // Virtualizer — always created but only used when enabled
  const viewportOffset = 280;
  const rowVirtualizer = useVirtualizer({
    enabled: enableVirtualization,
    // The loading row is much shorter than the viewport. Seed the first
    // virtual range from the same height constraint used by the scroll box.
    initialRect: {
      width: containerWidth,
      height:
        enableVirtualization && typeof window !== 'undefined'
          ? Math.max(0, window.innerHeight - viewportOffset)
          : 0,
    },
    count: enableVirtualization ? visibleData.length : 0,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => rowHeightCfg.px,
    // Bound extra cells on wide tables while keeping a buffer on both sides.
    overscan: orderedDataColumns.length >= 6 ? 3 : 5,
  });

  // i18n aria-labels for the tree expand/collapse chevron (T10). The runtime
  // `t` returns the key unchanged when no resource is registered, so fall back
  // to an English default — matching the translateOrFallback pattern used by
  // the list layer elsewhere.
  const expandLabel = (() => {
    const key = 'list.expand_row';
    const resolved = t(key);
    return resolved && resolved !== key ? resolved : 'Expand row';
  })();
  const collapseLabel = (() => {
    const key = 'list.collapse_row';
    const resolved = t(key);
    return resolved && resolved !== key ? resolved : 'Collapse row';
  })();
  const getRowClassName = (rowId: string) =>
    cn(
      'group cursor-pointer text-text-2 transition-colors hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent',
      selectedIds.has(rowId) && 'bg-accent-weak',
      previewRecordId === rowId && 'bg-accent-weak/50',
    );

  const handleRowKeyDown = (
    event: React.KeyboardEvent<HTMLTableRowElement>,
    record: Record<string, any>,
  ) => {
    if (
      event.target !== event.currentTarget ||
      event.defaultPrevented ||
      event.repeat ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onRowClick(record);
  };

  function renderCellContent(record: Record<string, any>, column: ColumnConfig, index: number) {
    const content = renderBaseCellContent(record, column, index);
    if (!rowExpansion || column.field !== orderedDataColumns[0]?.field) return content;
    const id = getPublicRecordKey(record);
    if (!id) return content;
    const expanded = expandedDetails.has(id);
    const label = rowExpansionLabel(rowExpansion, record, expanded, locale, t);
    return (
      <div className="flex min-w-0 items-start gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={label}
          title={label}
          className="text-text-3 hover:text-accent focus-visible:shadow-focus mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setExpandedDetails((previous) => {
              const next = new Set(previous);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            });
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <span aria-hidden="true">{expanded ? '⌄' : '›'}</span>
        </button>
        <div className="min-w-0 flex-1">{content}</div>
      </div>
    );
  }
  const renderExpandedDetails = (record: Record<string, any>) => {
    if (!rowExpansion) return null;
    const id = getPublicRecordKey(record);
    return id && expandedDetails.has(id) ? (
      <tr data-testid={`expanded-row-${id}`}>
        <td className="p-0" colSpan={(columns.length || 1) + (enableSelection ? 1 : 0)}>
          <div
            className="sticky left-0 max-w-full"
            style={containerWidth > 0 ? { width: containerWidth } : undefined}
            data-testid="row-expansion-viewport"
          >
            <RowExpansion config={rowExpansion} record={record} locale={locale} t={t} />
          </div>
        </td>
      </tr>
    ) : null;
  };

  // First-column tree affordance (T10): a depth-proportional left indent plus a
  // chevron toggle for nodes that have children (aligned spacer otherwise so
  // labels line up). Token-styled (`text-text-3`); the chevron rotates on
  // expand. Returns the wrapped cell content for the tree's label column.
  const renderTreeAffordance = (
    content: React.ReactNode,
    depth: number,
    hasChildren: boolean,
    expanded: boolean,
    rowId: string,
  ): React.ReactNode => (
    <div
      className="flex min-w-0 items-center"
      style={{ paddingLeft: `${depth * TREE_INDENT_PX}px` }}
    >
      {hasChildren ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggleTreeRow(rowId);
          }}
          aria-label={expanded ? collapseLabel : expandLabel}
          aria-expanded={expanded}
          data-testid={`tree-toggle-${rowId}`}
          className="text-text-3 hover:text-text-2 focus-visible:shadow-focus mr-1 flex h-5 w-5 flex-none items-center justify-center rounded focus:outline-none"
        >
          <svg
            className={`h-3.5 w-3.5 transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>
      ) : (
        // Aligned spacer so leaf labels line up with siblings that have chevrons.
        <span className="mr-1 h-5 w-5 flex-none" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1 truncate">{content}</div>
    </div>
  );

  return (
    <div
      ref={scrollContainerRef}
      className={`relative overflow-x-auto ${enableVirtualization ? 'overflow-y-auto' : ''}`}
      style={enableVirtualization ? { maxHeight: `calc(100vh - ${viewportOffset}px)` } : undefined}
      data-testid={deriveTestId('list', modelCode, 'table')}
    >
      {automatic && narrowRecords && (
        <div className="record-switch print-hide">
          {cards && enableSelection && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={allSelected}
                ref={node => { if (node) node.indeterminate = someSelected; }}
                onChange={() => onSelectAll(!allSelected)} className="size-4 accent-accent" />
              {zh ? '全选本页' : 'Select page'}
            </label>
          )}
          <button type="button" className="ms-auto rounded-control border border-border px-3 py-2 text-accent"
            onClick={() => { if (scrollContainerRef.current) scrollContainerRef.current.scrollLeft = 0; setPreferTable(cards); }}>
            {cards ? (zh ? '查看表格' : 'Show table') : (zh ? '查看卡片' : 'Show cards')}
          </button>
        </div>
      )}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={sortableIds} strategy={horizontalListSortingStrategy}>
          <table
            data-default-rows={!workspace && !rowHeight && !cards ? true : undefined}
            data-density={dense && !cards ? 'compact' : undefined}
            className={cards ? 'block w-full' : 'divide-border min-w-full table-fixed divide-y'}
            style={
              cards
                ? undefined
                : { width: `${renderedTableWidth}px`, minWidth: `${renderedTableWidth}px` }
            }
          >
            <colgroup hidden={cards}>
              {enableSelection && <col style={{ width: `${SELECTION_COLUMN_WIDTH}px` }} />}
              {orderedDataColumns.map((column) => (
                <col key={column.field} style={{ width: `${getRenderedColumnWidth(column)}px` }} />
              ))}
              {actionColumn && <col style={{ width: `${actionColumnWidth}px` }} />}
            </colgroup>
            <thead
              hidden={cards}
              className={`bg-subtle ${enableVirtualization ? 'sticky top-0 z-20' : ''}`}
            >
              <tr>
                {enableSelection && (
                  <th
                    className="border-border bg-subtle print-hide sticky left-0 z-30 w-10 border-r px-3 py-3"
                    data-print="hide"
                  >
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someSelected;
                      }}
                      onChange={() => onSelectAll(!allSelected)}
                      className="border-border-strong text-accent focus-visible:shadow-focus h-4 w-4 rounded focus:outline-none"
                      data-testid="select-all-checkbox"
                    />
                  </th>
                )}

                {/* Data columns — draggable */}
                {orderedDataColumns.map((column) => {
                  const sortInfo = activeSorts.find((s) => s.fieldCode === column.field);
                  const isSortable = column.sortable !== false;
                  const colWidth = getRenderedColumnWidth(column);

                  return (
                    <DraggableColumnHeader
                      compact={compactSpacing}
                      key={column.field}
                      column={column}
                      label={resolveColumnLabel(column)}
                      sortable={isSortable}
                      sortInfo={
                        sortInfo
                          ? {
                              direction: sortInfo.direction,
                              priority:
                                activeSorts.length > 1
                                  ? activeSorts.findIndex((s) => s.fieldCode === column.field) +
                                      1 || undefined
                                  : undefined,
                            }
                          : undefined
                      }
                      onSort={onToggleSort}
                      onResize={onColumnResize}
                      onContextMenu={onContextMenu}
                      draggable
                      width={colWidth}
                      frozenOffset={frozenOffsets.get(column.field) ?? 0}
                    />
                  );
                })}

                {/* Action column — not draggable */}
                {actionColumn && (
                  <DraggableColumnHeader
                    compact={compactSpacing}
                    column={actionColumn}
                    label={t('table.actions')}
                    sortable={false}
                    onSort={() => {}}
                    onResize={() => {}}
                    onContextMenu={() => {}}
                    draggable={false}
                  />
                )}
              </tr>
            </thead>

            <tbody className={cards ? 'grid min-w-0 gap-3 p-2' : 'divide-border bg-panel divide-y'}>
              {/* Loading state */}
              {loading ? (
                <tr>
                  <td
                    colSpan={(columns.length || 1) + (enableSelection ? 1 : 0)}
                    className="text-text-2 py-6 text-center"
                  >
                    <div
                      className="sticky left-0 box-border flex items-center justify-center px-6"
                      style={containerWidth > 0 ? { width: `${containerWidth}px` } : undefined}
                      data-testid="loading-state-content"
                    >
                      <span className="loading loading-spinner loading-md mr-2"></span>
                      {t('message.loading')}
                    </div>
                  </td>
                </tr>
              ) : data.length === 0 ? (
                /* Empty state */
                <tr>
                  <td
                    colSpan={(columns.length || 1) + (enableSelection ? 1 : 0)}
                    className="text-text-2 py-10 text-center"
                    data-testid="empty-state"
                  >
                    <div
                      className="sticky left-0 box-border flex flex-col items-center gap-2 px-6"
                      style={containerWidth > 0 ? { width: `${containerWidth}px` } : undefined}
                      data-testid="empty-state-content"
                    >
                      <span
                        className="border-border bg-subtle text-text-3 rounded-pill flex h-9 w-9 items-center justify-center border"
                        aria-hidden="true"
                      >
                        <svg
                          className="h-4 w-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={1.8}
                            d="M4 7h16M4 12h16M4 17h10"
                          />
                        </svg>
                      </span>
                      <span className="text-text-1 font-medium" data-testid="empty-state-title">
                        {emptyTitle || t('table.noData') || 'No data'}
                      </span>
                      {emptyDescription ? (
                        <span
                          className="text-text-3 max-w-2xl text-sm leading-6"
                          data-testid="empty-state-description"
                        >
                          {emptyDescription}
                        </span>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ) : (
                /* Group headers (if grouping is active) */
                (() => {
                  const rowElements: React.ReactNode[] = [];
                  if (groupedData) {
                    for (const group of groupedData) {
                      const isCollapsed = collapsedGroups.has(group.key);
                      rowElements.push(
                        <tr
                          key={`group-${group.key}`}
                          className="bg-subtle hover:bg-hover cursor-pointer"
                          onClick={() => onToggleGroupCollapse(group.key)}
                        >
                          <td
                            colSpan={(columns.length || 1) + (enableSelection ? 1 : 0)}
                            className="text-text-2 px-6 py-2 text-sm font-medium"
                          >
                            <span className="text-text-3 mr-2 text-xs">
                              {isCollapsed ? '\u25B6' : '\u25BC'}
                            </span>
                            <span className="font-semibold">{groupByField}</span>
                            <span className="mx-1">:</span>
                            <span>{group.key}</span>
                            <span className="text-text-3 ml-2 text-xs">({group.count})</span>
                          </td>
                        </tr>,
                      );
                    }
                  }
                  return rowElements;
                })()
              )}

              {/* Tree rows (T10) — depth-first flattened, indented, with a
                  chevron toggle in the first data column. Takes priority over
                  the flat/virtualized branches when `treeConfig` is set. */}
              {treeMode && !loading && data.length > 0
                ? visibleTreeRows.map((node, index) => {
                    const record = node.row;
                    const rowId = getPublicRecordKey(record) || '';
                    const cfInline = getRowStyle?.(record);
                    const firstColumnField = orderedDataColumns[0]?.field;
                    return (
                      <React.Fragment key={rowId || index}>
                        <tr
                          key={rowId || index}
                          data-testid={`table-row-${index}`}
                          data-record-pid={rowId || undefined}
                          data-tree-depth={node.depth}
                          className={getRowClassName(rowId)}
                          style={{ height: `${rowHeightCfg.px}px`, ...cfInline }}
                          tabIndex={0}
                          onKeyDown={(event) => handleRowKeyDown(event, record)}
                          onClick={() => onRowClick(record)}
                        >
                          {enableSelection && (
                            <td
                              className={`px-3 ${rowHeightCfg.pyClass} border-border bg-panel group-hover:bg-hover print-hide sticky left-0 z-20 w-10 border-r`}
                              data-print="hide"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={selectedIds.has(rowId)}
                                onChange={() => onSelectRow(rowId, !selectedIds.has(rowId))}
                                className="border-border-strong text-accent focus-visible:shadow-focus h-4 w-4 rounded focus:outline-none"
                                data-testid={`row-checkbox-${index}`}
                              />
                            </td>
                          )}

                          {orderedDataColumns.map((column) => {
                            const tdFrozenPos = column.fixed || (column as any).frozenPosition;
                            const tdFrozenLeft = tdFrozenPos === 'left';
                            const tdFrozenRight = tdFrozenPos === 'right';
                            const isFirstColumn = column.field === firstColumnField;
                            const cellInner =
                              column.editable && onInlineSave ? (
                                <InlineEditCell
                                  column={column}
                                  value={record[column.field]}
                                  record={record}
                                  onSave={onInlineSave}
                                  editable
                                  dictItems={
                                    column.dictCode && dictDataCache
                                      ? (dictDataCache.get(column.dictCode) ?? [])
                                      : undefined
                                  }
                                >
                                  {renderCellContent(record, column, index)}
                                </InlineEditCell>
                              ) : (
                                readOnlyContent(
                                  column,
                                  record[column.field],
                                  renderCellContent(record, column, index),
                                )
                              );
                            return (
                              <td
                                key={column.field}
                                style={getCellStyle(column)}
                                data-testid={`table-cell-${index}-${column.field}`}
                                className={`${compactSpacing || getRenderedColumnWidth(column) < COMPACT_COLUMN_WIDTH ? 'px-3' : 'px-6'} ${rowHeightCfg.pyClass} text-text-2 overflow-hidden text-sm whitespace-nowrap ${
                                  column.align === 'right'
                                    ? 'text-right'
                                    : column.align === 'center'
                                      ? 'text-center'
                                      : ''
                                } ${
                                  tdFrozenRight
                                    ? 'border-border bg-panel group-hover:bg-hover sticky right-0 z-10 border-l shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.2)]'
                                    : tdFrozenLeft
                                      ? 'border-border bg-panel group-hover:bg-hover sticky left-0 z-10 border-r shadow-[2px_0_4px_-2px_rgba(0,0,0,0.1)]'
                                      : ''
                                }`}
                              >
                                {isFirstColumn
                                  ? renderTreeAffordance(
                                      cellInner,
                                      node.depth,
                                      node.hasChildren,
                                      expandedTreeIds.has(rowId),
                                      rowId,
                                    )
                                  : cellInner}
                              </td>
                            );
                          })}

                          {actionColumn && (
                            <td
                              data-testid={`table-cell-${index}-actions`}
                              className={`px-2 ${rowHeightCfg.pyClass} border-border bg-panel group-hover:bg-hover sticky right-0 z-10 border-l whitespace-nowrap shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.2)]`}
                              style={{
                                width: `${actionColumnWidth}px`,
                                maxWidth: `${actionColumnWidth}px`,
                              }}
                            >
                              <div className="flex items-center">
                                <RowActionButtons
                                  buttons={actionButtons}
                                  record={record}
                                  evaluateVisibleWhen={evaluateVisibleWhen}
                                  canUseButton={canUseButton}
                                  resolveButtonLabel={resolveButtonLabel}
                                  handleAction={handleAction}
                                />
                              </div>
                            </td>
                          )}
                        </tr>
                        {renderExpandedDetails(record)}
                      </React.Fragment>
                    );
                  })
                : null}

              {/* Data rows — virtualized when row count exceeds threshold */}
              {!treeMode && !loading && data.length > 0 && enableVirtualization ? (
                <>
                  {/* Top spacer for virtual scroll offset */}
                  {rowVirtualizer.getVirtualItems().length > 0 && (
                    <tr>
                      <td
                        style={{
                          height: `${rowVirtualizer.getVirtualItems()[0]?.start ?? 0}px`,
                          padding: 0,
                          border: 'none',
                        }}
                        colSpan={(columns.length || 1) + (enableSelection ? 1 : 0)}
                      />
                    </tr>
                  )}
                  {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const index = virtualRow.index;
                    const record = visibleData[index]!;
                    const rowId = getPublicRecordKey(record) || '';
                    const cfInline = getRowStyle?.(record);
                    return (
                      <tr
                        key={rowId || index}
                        data-testid={`table-row-${index}`}
                        data-record-pid={rowId || undefined}
                        data-index={virtualRow.index}
                        className={getRowClassName(rowId)}
                        style={{ height: `${rowHeightCfg.px}px`, ...cfInline }}
                        tabIndex={0}
                        onKeyDown={(event) => handleRowKeyDown(event, record)}
                        onClick={() => onRowClick(record)}
                      >
                        {enableSelection && (
                          <td
                            className={`px-3 ${rowHeightCfg.pyClass} border-border bg-panel group-hover:bg-hover print-hide sticky left-0 z-20 w-10 border-r`}
                            data-print="hide"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={selectedIds.has(rowId)}
                              onChange={() => onSelectRow(rowId, !selectedIds.has(rowId))}
                              className="border-border-strong text-accent focus-visible:shadow-focus h-4 w-4 rounded focus:outline-none"
                              data-testid={`row-checkbox-${index}`}
                            />
                          </td>
                        )}
                        <BodyCells
                          slots={slots}
                          index={index}
                          record={record}
                          renderCellContent={
                            rowExpansion ? renderCellContent : renderBaseCellContent
                          }
                          onInlineSave={onInlineSave}
                          dictDataCache={dictDataCache}
                        />
                        {actionColumn && (
                          <td
                            data-testid={`table-cell-${index}-actions`}
                            className={`px-2 ${rowHeightCfg.pyClass} border-border bg-panel group-hover:bg-hover sticky right-0 z-10 border-l whitespace-nowrap shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.2)]`}
                            style={{
                              width: `${actionColumnWidth}px`,
                              maxWidth: `${actionColumnWidth}px`,
                            }}
                          >
                            <div className="flex items-center">
                              <RowActionButtons
                                buttons={actionButtons}
                                record={record}
                                evaluateVisibleWhen={evaluateVisibleWhen}
                                canUseButton={canUseButton}
                                resolveButtonLabel={resolveButtonLabel}
                                handleAction={handleAction}
                              />
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {/* Bottom spacer for virtual scroll offset */}
                  {rowVirtualizer.getVirtualItems().length > 0 && (
                    <tr>
                      <td
                        style={{
                          height: `${rowVirtualizer.getTotalSize() - (rowVirtualizer.getVirtualItems().at(-1)?.end ?? 0)}px`,
                          padding: 0,
                          border: 'none',
                        }}
                        colSpan={(columns.length || 1) + (enableSelection ? 1 : 0)}
                      />
                    </tr>
                  )}
                </>
              ) : (
                /* Non-virtualized data rows (small datasets or grouped data) */
                !treeMode &&
                !loading &&
                data.length > 0 &&
                visibleData.map((record, index) => {
                  const rowId = getPublicRecordKey(record) || '';
                  const cfInline = getRowStyle?.(record);
                  return (
                    <React.Fragment key={rowId || index}>
                      <tr
                        key={rowId || index}
                        data-testid={`table-row-${index}`}
                        data-record-pid={rowId || undefined}
                        data-mobile-card={cards || undefined}
                        className={
                          cards
                            ? cn('record-mobile-card', selectedIds.has(rowId) && 'is-selected')
                            : getRowClassName(rowId)
                        }
                        style={cards ? cfInline : { height: `${rowHeightCfg.px}px`, ...cfInline }}
                        tabIndex={0}
                        onKeyDown={(event) => handleRowKeyDown(event, record)}
                        onClick={() => onRowClick(record)}
                      >
                        {enableSelection && (
                          <td
                            className={cards ? 'record-select' : `px-3 ${rowHeightCfg.pyClass} border-border bg-panel group-hover:bg-hover print-hide sticky left-0 z-20 w-10 border-r`}
                            data-print="hide"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              aria-label={zh ? `选择第 ${index + 1} 行` : `Select row ${index + 1}`}
                              checked={selectedIds.has(rowId)}
                              onChange={() => onSelectRow(rowId, !selectedIds.has(rowId))}
                              className="border-border-strong text-accent focus-visible:shadow-focus h-4 w-4 rounded focus:outline-none"
                              data-testid={`row-checkbox-${index}`}
                            />
                          </td>
                        )}

                        {/* Data cells — ordered */}
                        {cards ? (
                          orderedDataColumns.map((column, position) => {
                            return (
                              <td
                                key={column.field}
                                data-testid={`table-cell-${index}-${column.field}`}
                                className={position === 0 ? 'record-primary' : 'record-attribute'}
                              >
                                <span className="text-text-2 wrap-anywhere">
                                  {resolveColumnLabel(column)}
                                </span>
                                <div className="text-text min-w-0 wrap-anywhere whitespace-normal">
                                  {renderCellContent(record, column, index)}
                                </div>
                              </td>
                            );
                          })
                        ) : (
                          <BodyCells
                            slots={slots}
                            index={index}
                            record={record}
                            renderCellContent={
                              rowExpansion ? renderCellContent : renderBaseCellContent
                            }
                            onInlineSave={onInlineSave}
                            dictDataCache={dictDataCache}
                          />
                        )}
                        {/* Action column cell */}
                        {actionColumn && (
                          <td
                            data-testid={`table-cell-${index}-actions`}
                            className={
                              cards
                                ? 'border-border border-t pt-2'
                                : `px-2 ${rowHeightCfg.pyClass} border-border bg-panel group-hover:bg-hover sticky right-0 z-10 border-l whitespace-nowrap shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.2)]`
                            }
                            style={
                              cards
                                ? undefined
                                : {
                                    width: `${actionColumnWidth}px`,
                                    maxWidth: `${actionColumnWidth}px`,
                                  }
                            }
                          >
                            <div className="flex items-center">
                              <RowActionButtons
                                buttons={actionButtons}
                                record={record}
                                evaluateVisibleWhen={evaluateVisibleWhen}
                                canUseButton={canUseButton}
                                resolveButtonLabel={resolveButtonLabel}
                                handleAction={handleAction}
                              />
                            </div>
                          </td>
                        )}
                      </tr>
                      {renderExpandedDetails(record)}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>

            {/* Column aggregation summary footer (T10) — current page rows */}
            {renderSummaryRow && !loading && visibleData.length > 0 && (
              <SummaryRow
                columns={orderedDataColumns}
                compact={compactSpacing}
                rows={visibleData}
                enableSelection={enableSelection}
                hasActionColumn={!!actionColumn}
                getColumnWidth={getRenderedColumnWidth}
                locale={locale}
                t={t}
              />
            )}
          </table>
        </SortableContext>
      </DndContext>
    </div>
  );
});
