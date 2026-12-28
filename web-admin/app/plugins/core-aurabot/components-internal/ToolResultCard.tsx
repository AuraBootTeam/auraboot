/**
 * ToolResultCard
 *
 * Collapsible card showing tool query results (success/failure).
 * Renders a compact table for record arrays; raw JSON otherwise.
 *
 * @since 1.0.0
 */

import { useState } from 'react';
import { ChevronDown, ChevronRight, CheckCircle, XCircle, Clock } from 'lucide-react';
import { useI18n } from '~/contexts/I18nContext';
import { formatToolDisplayName } from './toolDisplayName';

// ============================================================================
// Types
// ============================================================================

interface ToolResultCardProps {
  toolName: string;
  result: Record<string, any>;
  success: boolean;
}

// ============================================================================
// Helpers
// ============================================================================

/** Truncate a cell value for display */
function truncateValue(val: unknown, maxLen = 40): string {
  if (val == null) return '—';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return str.length > maxLen ? str.slice(0, maxLen) + '…' : str;
}

/** Extract records array from result (handles common shapes) */
function extractRecords(result: Record<string, any>): Record<string, any>[] | null {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result.records)) return result.records;
  if (Array.isArray(result.data)) return result.data;
  if (result.data && Array.isArray(result.data.records)) return result.data.records;
  return null;
}

// ============================================================================
// Component
// ============================================================================

const MAX_ROWS = 10;
const MAX_COLS = 6;

export function ToolResultCard({ toolName, result, success }: ToolResultCardProps) {
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);

  // A policy gate is a pending decision, not a successful business write.
  if (result.approvalRequired === true) {
    return (
      <div className="mb-3 flex justify-start">
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
          <Clock className="h-4 w-4" aria-hidden="true" />
          <span>{t('aurabot.approval.required', undefined, '该操作需要审批')}</span>
        </div>
      </div>
    );
  }

  const records = extractRecords(result);
  const query = /^(list|get)[:_]([a-z][a-z0-9_]*)$/.exec(toolName);
  const isZh = locale.toLowerCase().startsWith('zh');
  const modelLabel = query ? t(`model.${query[2]}._meta.label`, undefined, isZh ? '业务记录' : 'records') : '';
  const displayName = /^xlsx[:_]/.test(toolName)
    ? t('ai.workbook.export', undefined, isZh ? '导出 Excel 工作簿' : 'Export Excel workbook')
    : query
    ? `${query[1] === 'list' ? isZh ? '查询' : 'List ' : isZh ? '查看' : 'View '}${modelLabel}`
    : formatToolDisplayName(toolName, isZh);
  const recordCount = records ? records.length : null;
  const recordLabel = (count: number) =>
    count === 1
      ? t('aurabot.chatbi.record', undefined, '条记录')
      : t('aurabot.chatbi.records', undefined, '条记录');

  // Determine columns from first record
  const columns = records && records.length > 0 ? Object.keys(records[0]).slice(0, MAX_COLS) : [];

  return (
    <div className="mb-3 flex justify-start">
      <div className="w-full max-w-[95%] overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-600 dark:bg-gray-800">
        {/* Header */}
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-gray-50 dark:hover:bg-gray-700/50"
        >
          {success ? (
            <CheckCircle className="h-4 w-4 flex-shrink-0 text-green-500" />
          ) : (
            <XCircle className="h-4 w-4 flex-shrink-0 text-red-500" />
          )}
          <span className="truncate text-sm font-medium text-gray-700 dark:text-gray-300">
            {displayName}
          </span>
          {recordCount !== null && (
            <span className="mr-1 ml-auto text-xs text-gray-400 dark:text-gray-500">
              {recordCount} {recordLabel(recordCount)}
            </span>
          )}
          {expanded ? (
            <ChevronDown className="h-4 w-4 flex-shrink-0 text-gray-400" />
          ) : (
            <ChevronRight className="h-4 w-4 flex-shrink-0 text-gray-400" />
          )}
        </button>

        {/* Expanded content */}
        {!success && (result.errorCode === 'TOOL_ACCESS_DENIED' || !/^platform[.:_]resolve_reference$/.test(toolName)) && <p className="px-3 pb-3 text-sm text-danger" role="status">{result.errorCode === 'TOOL_ACCESS_DENIED'
          ? t('aurabot.execution.tool_denied', undefined, isZh ? 'AI 同事当前没有此操作权限。请由管理员核对业务角色；人工确认不会授予权限，请勿调整参数绕过。' : 'The AI colleague currently lacks access. Ask an administrator to review its business roles. Confirmation does not grant access; do not change arguments to bypass this denial.')
          : t('aurabot.execution.tool_failed', undefined, isZh ? '工具执行未完成，请查看诊断并核对实际结果，勿盲目重复写入。' : 'Tool execution did not complete. Review diagnostics and the actual outcome before repeating any write.')}</p>}
        {expanded && (
          <div className="border-t border-gray-100 dark:border-gray-700">
            {records && records.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-gray-50 dark:bg-gray-700/50">
                      {columns.map((col) => (
                        <th
                          key={col}
                          className="px-2 py-1.5 text-left font-medium whitespace-nowrap text-gray-500 dark:text-gray-400"
                        >
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {records.slice(0, MAX_ROWS).map((row, i) => (
                      <tr key={i} className="border-t border-gray-50 dark:border-gray-700/50">
                        {columns.map((col) => (
                          <td
                            key={col}
                            className="px-2 py-1 whitespace-nowrap text-gray-600 dark:text-gray-300"
                          >
                            {truncateValue(row[col])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {records.length > MAX_ROWS && (
                  <div className="border-t border-gray-50 px-2 py-1 text-center text-xs text-gray-400 dark:border-gray-700/50 dark:text-gray-500">
                    {t('aurabot.chatbi.more_records', undefined, '另有')} {records.length - MAX_ROWS}{' '}
                    {recordLabel(records.length - MAX_ROWS)}
                  </div>
                )}
              </div>
            ) : (
              <pre className="max-h-48 overflow-x-auto p-3 text-xs text-gray-600 dark:text-gray-300">
                {JSON.stringify(result, null, 2)}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default ToolResultCard;
