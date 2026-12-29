import { useI18n } from '~/contexts/I18nContext';
/**
 * DraggableColumnHeader — Table column header (<th>) with three interaction zones:
 *
 * 1. Left: Drag handle (visible on hover) — uses useSortable from @dnd-kit/sortable
 * 2. Center: Label + SortIndicator — click toggles sort, Shift+click for multi-sort
 * 3. Right: Resize handle — uses existing ColumnResizeHandle component
 *
 * When dragging, the header gets a blue tint + shadow + reduced opacity.
 */
import React, { useCallback } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { SortIndicator } from './SortIndicator';
import { COMPACT_COLUMN_WIDTH } from './responsiveColumnWidths';
import { ColumnResizeHandle } from '~/framework/smart/components/view/ColumnResizeHandle';
import type { ColumnConfig } from '~/framework/meta/schemas/types';

export interface DraggableColumnHeaderProps {
  column: ColumnConfig;
  label: string;
  sortable: boolean;
  sortInfo?: { direction: 'asc' | 'desc'; priority?: number };
  onSort: (field: string, multiSort: boolean) => void;
  onResize: (field: string, width: number) => void;
  onContextMenu: (e: React.MouseEvent, column: ColumnConfig) => void;
  draggable?: boolean;
  compact?: boolean;
  width?: number | string;
  frozenOffset?: number;
}

export const DraggableColumnHeader = React.memo(function DraggableColumnHeader({
  column,
  label,
  sortable,
  sortInfo,
  onSort,
  onResize,
  onContextMenu,
  draggable = true,
  compact = false,
  width,
  frozenOffset = 0,
}: DraggableColumnHeaderProps) {
  const { t } = useI18n();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: column.field,
    disabled: !draggable,
  });

  const frozenPos = column.fixed || (column as any).frozenPosition;
  const isFrozenLeft = frozenPos === 'left';
  const isFrozenRight = frozenPos === 'right' || column.isActionColumn;

  const currentWidth =
    typeof width === 'number'
      ? width
      : typeof width === 'string'
        ? parseInt(width, 10) || 100
        : typeof column.width === 'number'
          ? column.width
          : typeof column.width === 'string'
            ? parseInt(column.width, 10) || 100
            : 100;

  const compactHeader = compact || currentWidth < COMPACT_COLUMN_WIDTH;

  const handleSortClick = useCallback(
    (e: React.MouseEvent) => {
      if (!sortable) return;
      onSort(column.field, e.shiftKey);
    },
    [sortable, column.field, onSort],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (column.isActionColumn) return;
      e.preventDefault();
      e.stopPropagation();
      onContextMenu(e, column);
    },
    [column, onContextMenu],
  );

  const handleResizeComplete = useCallback(
    (newWidth: number) => {
      onResize(column.field, newWidth);
    },
    [column.field, onResize],
  );

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    ...(isDragging
      ? {
          opacity: 0.6,
          backgroundColor: 'var(--color-accent-weak)',
          boxShadow: 'var(--shadow-pop)',
          zIndex: 50,
        }
      : {}),
    ...(width
      ? { width: typeof width === 'number' ? `${width}px` : width }
      : column.width
        ? { width: typeof column.width === 'number' ? `${column.width}px` : column.width }
        : {}),
    ...(isFrozenLeft ? { left: `${frozenOffset}px` } : {}),
    ...(isFrozenRight ? { right: `${frozenOffset}px` } : {}),
  };

  // Action column: no drag, no sort, no resize
  if (column.isActionColumn) {
    return (
      <th
        scope="col"
        className="border-border bg-subtle text-text-2 sticky right-0 z-20 w-px border-l px-2 py-3 text-xs font-medium tracking-wider uppercase shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.2)]"
        data-testid={`table-header-${column.field}`}
        title={label}
        data-authoring-node-id={(column as any).id || column.field}
      >
        {label}
      </th>
    );
  }

  return (
    <th
      scope="col"
      ref={setNodeRef}
      className={`group/th bg-subtle text-text-2 relative ${compactHeader ? 'px-3' : 'px-6'} py-3 text-xs font-medium tracking-wider uppercase ${
        column.align === 'right'
          ? 'text-right'
          : column.align === 'center'
            ? 'text-center'
            : 'text-left'
      } ${
        isFrozenRight
          ? 'border-border bg-subtle sticky right-0 z-20 border-l shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.2)]'
          : isFrozenLeft
            ? 'border-border bg-subtle sticky left-0 z-20 border-r shadow-[2px_0_4px_-2px_rgba(0,0,0,0.1)]'
            : ''
      } ${sortable ? 'select-none' : ''}`}
      style={style}
      onContextMenu={handleContextMenu}
      data-testid={`table-header-${column.field}`}
      title={label}
      data-authoring-node-id={(column as any).id || column.field}
    >
      <div className="flex min-w-0 items-center gap-1">
        {/* Drag handle — visible on hover */}
        {draggable && (
          <span
            {...attributes}
            {...listeners}
            className={`${compactHeader ? 'absolute top-1/2 left-0.5 -translate-y-1/2' : 'flex-shrink-0'} cursor-grab opacity-0 transition-opacity group-hover/th:opacity-60 hover:opacity-100 active:cursor-grabbing`}
            aria-label={t('table.reorderColumn')}
            onClick={(e) => e.stopPropagation()}
          >
            <svg
              width="10"
              height="14"
              viewBox="0 0 10 14"
              fill="currentColor"
              className="text-text-3"
            >
              <circle cx="3" cy="2" r="1.2" />
              <circle cx="7" cy="2" r="1.2" />
              <circle cx="3" cy="7" r="1.2" />
              <circle cx="7" cy="7" r="1.2" />
              <circle cx="3" cy="12" r="1.2" />
              <circle cx="7" cy="12" r="1.2" />
            </svg>
          </span>
        )}

        {/* Label + sort indicator — click to toggle sort */}
        <span
          className={`flex min-w-0 flex-1 cursor-pointer items-center gap-1 ${column.align === 'right' ? 'justify-end' : column.align === 'center' ? 'justify-center' : ''} ${sortable ? 'hover:text-text-2' : ''}`}
          onClick={handleSortClick}
          data-testid={`table-header-sort-${column.field}`}
        >
          <span
            className={
              compact || column.ellipsis === false
                ? 'leading-4 tracking-normal whitespace-normal'
                : 'truncate'
            }
          >
            {label}
          </span>
          {sortable && (
            <span
              className={`${compactHeader && !sortInfo ? 'absolute top-1/2 right-5 -translate-y-1/2' : ''} transition-opacity ${sortInfo ? 'opacity-100' : 'opacity-0 group-hover/th:opacity-40'}`}
            >
              <SortIndicator direction={sortInfo?.direction} priority={sortInfo?.priority} />
            </span>
          )}
        </span>

        {/* Column context menu trigger */}
        <button
          type="button"
          className="text-text-3 hover:bg-hover hover:text-text-2 absolute top-1/2 right-1 -translate-y-1/2 rounded p-0.5 opacity-0 transition-opacity group-hover/th:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            onContextMenu(e, column);
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <circle cx="12" cy="5" r="2" />
            <circle cx="12" cy="12" r="2" />
            <circle cx="12" cy="19" r="2" />
          </svg>
        </button>
      </div>

      {/* Resize handle */}
      <ColumnResizeHandle width={currentWidth} onResize={handleResizeComplete} />
    </th>
  );
});
