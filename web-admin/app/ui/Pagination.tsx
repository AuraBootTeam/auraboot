/**
 * Pagination Component - 通用分页组件
 *
 * 提取自动态列表页面，支持完整的分页功能
 *
 * 功能:
 * - 首页/末页/上一页/下一页导航
 * - 页码跳转
 * - 每页条数切换
 * - i18n 支持
 *
 * 变更记录:
 * - 2025-12-03: 创建 (修复 P2-7)
 *
 * @example
 * ```tsx
 * <Pagination
 *   current={1}
 *   pageSize={10}
 *   total={100}
 *   onChange={(page) => handlePageChange(page)}
 *   onPageSizeChange={(size) => handlePageSizeChange(size)}
 * />
 * ```
 */

import React from 'react';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';

export interface PaginationProps {
  /** Keep record count and navigation visible for a single-page workspace. */
  alwaysVisible?: boolean;
  compact?: boolean;
  /** 当前页码 (从 1 开始) */
  current: number;

  /** 每页条数 */
  pageSize: number;

  /** 总记录数 */
  total: number | null;
  hasNext?: boolean;
  hasPrevious?: boolean;
  onRequestTotal?: () => Promise<void>;

  /** 页码变化回调 */
  onChange: (page: number) => void;

  /** 每页条数变化回调 (可选) */
  onPageSizeChange?: (pageSize: number) => void;

  /** 可选的每页条数选项 */
  pageSizeOptions?: number[];

  /** 翻译函数 (可选) */
  t?: (key: string) => string;
  /** Runtime locale for missing translation keys. */
  locale?: string;

  /** 是否显示快速跳转 */
  showQuickJumper?: boolean;

  /** 是否显示每页条数选择器 */
  showPageSizeSelector?: boolean;
}

export const Pagination: React.FC<PaginationProps> = ({
  current,
  alwaysVisible = false,
  compact = false,
  pageSize,
  total,
  hasNext,
  hasPrevious,
  onRequestTotal,
  onChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 50, 100],
  t = (key) => key,
  locale = 'zh-CN',
  showQuickJumper: _showQuickJumper = true,
  showPageSizeSelector = true,
}) => {
  const [counting, setCounting] = React.useState(false);
  const unknown = total == null;
  const totalPages = unknown ? 0 : Math.max(1, Math.ceil(total / pageSize));
  const label = (key: string, zh: string, en: string) => {
    const translated = t(key);
    return translated && translated !== key
      ? translated
      : getLocalizedText({ 'zh-CN': zh, en }, locale);
  };

  // 处理页码变化
  const handlePageChange = (newPage: number) => {
    if (newPage < 1 || (!unknown && newPage > totalPages) || newPage === current) {
      return;
    }
    onChange(newPage);
  };

  // 处理每页条数变化
  const handlePageSizeChange = (newSize: number) => {
    if (onPageSizeChange) {
      onPageSizeChange(newSize);
    }
  };

  // 生成页码按钮
  const renderPageButtons = () => {
    const buttons: React.ReactNode[] = [];
    const maxButtons = 7; // 最多显示 7 个页码按钮

    if (totalPages <= maxButtons) {
      // 页数少，显示所有页码
      for (let i = 1; i <= totalPages; i++) {
        buttons.push(
          <button
            key={i}
            onClick={() => handlePageChange(i)}
            className={`min-h-11 rounded border px-3 py-1 whitespace-nowrap sm:min-h-0 ${
              i === current
                ? 'border-accent bg-accent text-white'
                : 'border-border-strong bg-panel text-text-2 hover:bg-subtle'
            }`}
          >
            {i}
          </button>,
        );
      }
    } else {
      // 页数多，智能显示
      const start = Math.max(1, current - 2);
      const end = Math.min(totalPages, current + 2);

      // 首页
      if (start > 1) {
        buttons.push(
          <button
            key={1}
            onClick={() => handlePageChange(1)}
            className="border-border-strong bg-panel text-text-2 hover:bg-subtle min-h-11 rounded border px-3 py-1 whitespace-nowrap sm:min-h-0"
          >
            1
          </button>,
        );
        if (start > 2) {
          buttons.push(
            <span key="ellipsis-start" className="text-text-2 px-2">
              ...
            </span>,
          );
        }
      }

      // 中间页码
      for (let i = start; i <= end; i++) {
        buttons.push(
          <button
            key={i}
            onClick={() => handlePageChange(i)}
            className={`min-h-11 rounded border px-3 py-1 whitespace-nowrap sm:min-h-0 ${
              i === current
                ? 'border-accent bg-accent text-white'
                : 'border-border-strong bg-panel text-text-2 hover:bg-subtle'
            }`}
          >
            {i}
          </button>,
        );
      }

      // 末页
      if (end < totalPages) {
        if (end < totalPages - 1) {
          buttons.push(
            <span key="ellipsis-end" className="text-text-2 px-2">
              ...
            </span>,
          );
        }
        buttons.push(
          <button
            key={totalPages}
            onClick={() => handlePageChange(totalPages)}
            className="border-border-strong bg-panel text-text-2 hover:bg-subtle min-h-11 rounded border px-3 py-1 whitespace-nowrap sm:min-h-0"
          >
            {totalPages}
          </button>,
        );
      }
    }

    return buttons;
  };

  if (!unknown && current === 1 && totalPages <= 1 && !alwaysVisible) {
    return null; // 只有一页或没有数据时不显示分页
  }

  return (
    <div className="border-border flex flex-col items-center justify-between gap-3 border-t px-3 py-4 sm:flex-row sm:flex-wrap sm:px-6">
      {/* 左侧：统计信息 */}
      <div className="text-text-2 shrink-0 text-sm whitespace-nowrap">
        {unknown ? (
          <span className="inline-flex items-center gap-3">
            {label('common.current_page', '第 {current} 页', 'Page {current}').replace(
              '{current}',
              String(current),
            )}
            {onRequestTotal && (
              <button
                type="button"
                data-testid="pagination-count"
                disabled={counting}
                className="text-accent hover:underline disabled:opacity-60"
                onClick={async () => {
                  setCounting(true);
                  try {
                    await onRequestTotal();
                  } finally {
                    setCounting(false);
                  }
                }}
              >
                {counting
                  ? label('common.counting', '正在统计…', 'Counting…')
                  : label('common.show_total', '查看总数', 'Show total')}
              </button>
            )}
          </span>
        ) : (
          <>
            {label('common.page_of', '第 {current} 页，共 {total} 页', 'Page {current} of {total}')
              .replace('{current}', String(current))
              .replace('{total}', String(totalPages))}
            {' · '}
            {label('common.items_total', '共 {total} 条', '{total} items').replace(
              '{total}',
              String(total),
            )}
          </>
        )}
      </div>

      {/* 中间：页码按钮 */}
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
        {/* First page */}
        {!compact && !unknown && (
          <button
            data-testid="pagination-first"
            onClick={() => handlePageChange(1)}
            disabled={unknown ? !(hasPrevious ?? current > 1) : current === 1}
            className="border-border-strong bg-panel text-text-2 hover:bg-subtle min-h-11 rounded border px-3 py-1 whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0"
          >
            {label('common.first_page', '首页', 'First')}
          </button>
        )}

        {/* 上一页 */}
        <button
          data-testid="pagination-prev"
          onClick={() => handlePageChange(current - 1)}
          disabled={unknown ? !(hasPrevious ?? current > 1) : current === 1}
          className="border-border-strong bg-panel text-text-2 hover:bg-subtle min-h-11 rounded border px-3 py-1 whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0"
        >
          {label('common.previous_page', '上一页', 'Previous')}
        </button>

        {/* 页码 */}
        {!unknown && renderPageButtons()}

        {/* 下一页 */}
        <button
          data-testid="pagination-next"
          onClick={() => handlePageChange(current + 1)}
          disabled={unknown ? !hasNext : current >= totalPages}
          className="border-border-strong bg-panel text-text-2 hover:bg-subtle min-h-11 rounded border px-3 py-1 whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0"
        >
          {label('common.next_page', '下一页', 'Next')}
        </button>

        {/* Last page */}
        {!compact && !unknown && (
          <button
            data-testid="pagination-last"
            onClick={() => handlePageChange(totalPages)}
            disabled={unknown ? !hasNext : current >= totalPages}
            className="border-border-strong bg-panel text-text-2 hover:bg-subtle min-h-11 rounded border px-3 py-1 whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0"
          >
            {label('common.last_page', '末页', 'Last')}
          </button>
        )}
      </div>

      {/* 右侧：每页条数选择 */}
      {showPageSizeSelector && onPageSizeChange && (
        <div className="flex items-center space-x-2">
          <span className="text-text-2 text-sm">
            {label('common.items_per_page', '每页', 'Per page')}:
          </span>
          <select
            data-testid="pagination-page-size"
            aria-label={label('common.items_per_page_select', '每页条数', 'Items per page')}
            value={pageSize}
            onChange={(e) => handlePageSizeChange(Number(e.target.value))}
            className="border-border-strong bg-panel text-text min-h-11 rounded border px-2 py-1 text-sm scheme-light sm:min-h-0 dark:scheme-dark"
          >
            {pageSizeOptions.map((option) => (
              <option key={option} value={option} className="bg-panel text-text">
                {option}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
};
