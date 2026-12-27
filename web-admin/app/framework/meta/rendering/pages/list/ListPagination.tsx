/**
 * ListPagination — Extracted pagination + bulk action toolbar from ListPageContent.
 *
 * Renders the Pagination component and BulkActionToolbar.
 * Behavior-preserving extraction — no functional changes.
 */

import { Pagination } from '~/ui/Pagination';
import { BulkActionToolbar } from '~/framework/smart/components/bulk/BulkActionToolbar';
import type { ButtonConfig } from '~/framework/meta/schemas/types';

export interface ListPaginationProps {
  workspace?: boolean;
  current: number;
  pageSize: number;
  total: number | null;
  hasNext?: boolean;
  hasPrevious?: boolean;
  onRequestTotal?: () => Promise<void>;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  t: (key: string) => string;
  locale?: string;
  selectedCount: number;
  selectedIds: string[];
  modelCode: string;
  onBulkEdit?: () => void;
  onBulkDelete?: (ids: string[]) => Promise<void>;
  /** Export only the selected records (T9). */
  onBulkExport?: (ids: string[]) => void;
  bulkActions?: ButtonConfig[];
  onBulkAction?: (button: ButtonConfig, ids: string[]) => void | Promise<void>;
  resolveBulkActionLabel?: (button: ButtonConfig) => string;
  onClearSelection: () => void;
}

export function ListPagination({
  workspace = false,
  current,
  pageSize,
  total,
  hasNext,
  hasPrevious,
  onRequestTotal,
  onPageChange,
  onPageSizeChange,
  t,
  locale,
  selectedCount,
  selectedIds,
  modelCode,
  onBulkEdit,
  onBulkDelete,
  onBulkExport,
  bulkActions,
  onBulkAction,
  resolveBulkActionLabel,
  onClearSelection,
}: ListPaginationProps) {
  return (
    <>
      {/* Pagination (hidden in print) */}
      <div className="print-hide" data-print="hide" data-testid="list-pagination">
        <Pagination
          alwaysVisible={workspace}
          compact={workspace}
          showPageSizeSelector={!workspace}
          current={current}
          pageSize={pageSize}
          total={total}
          hasNext={hasNext}
          hasPrevious={hasPrevious}
          onRequestTotal={onRequestTotal}
          onChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
          t={t}
          locale={locale}
        />
      </div>

      {/* Bulk Action Toolbar (hidden in print) */}
      <BulkActionToolbar
        selectedCount={selectedCount}
        selectedIds={selectedIds}
        modelCode={modelCode}
        onBulkEdit={onBulkEdit}
        onBulkDelete={onBulkDelete}
        onBulkExport={onBulkExport}
        bulkActions={bulkActions}
        onBulkAction={onBulkAction}
        resolveActionLabel={resolveBulkActionLabel}
        onClearSelection={onClearSelection}
        locale={locale}
        t={t}
      />
    </>
  );
}
