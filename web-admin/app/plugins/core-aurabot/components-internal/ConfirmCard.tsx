/**
 * ConfirmCard
 *
 * Amber-themed confirmation card for destructive/write tool calls.
 * Shows tool name, description, key parameters, and Confirm/Cancel buttons.
 *
 * @since 1.0.0
 */

import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { get } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import { useBusinessFieldPresentation } from './useBusinessFieldPresentation';
import { useI18n } from '~/contexts/I18nContext';
import { formatToolDisplayName } from './toolDisplayName';

// ============================================================================
// Types
// ============================================================================

interface ConfirmCardProps {
  toolId: string;
  toolName: string;
  description: string;
  input: Record<string, any>;
  onConfirm: (toolId: string) => void;
  onCancel: (toolId: string) => void;
  disabled?: boolean;
}

// ============================================================================
// Helpers
// ============================================================================

export function formatParamName(key: string, isZh: boolean): string {
  const words = key.split(/[_\s]+/).filter(Boolean);
  const last = words.at(-1)?.toLowerCase() ?? key;
  const labels: Record<string, [string, string]> = {
    name: ['名称', 'Name'],
    displayname: ['显示名称', 'Display name'],
    modelcode: ['模型编码', 'Model code'],
    modelcategory: ['模型类别', 'Model category'],
    datasensitivity: ['数据敏感度', 'Data sensitivity'],
    semanticdescription: ['业务语义', 'Business meaning'],
    tablename: ['数据表名', 'Table name'],
    pid: ['记录标识', 'Record identifier'],
    id: ['编号', 'Identifier'],
    title: ['标题', 'Title'],
    description: ['描述', 'Description'],
    industry: ['行业', 'Industry'],
    rating: ['评级', 'Rating'],
    status: ['状态', 'Status'],
    amount: ['金额', 'Amount'],
    quantity: ['数量', 'Quantity'],
    email: ['邮箱', 'Email'],
    phone: ['电话', 'Phone'],
    code: ['编码', 'Code'],
  };
  const known = labels[last];
  if (known) return isZh ? known[0] : known[1];
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function hasTechnicalDescription(value: string): boolean {
  return (
    /^Execute\s+.+\s+with \d+ argument\(s\)\.?$/i.test(value.trim()) ||
    /\b(?:cmd|nq|builtin)_[a-z0-9_]+\b/i.test(value) ||
    /\b[a-z][a-z0-9]*:[a-z][a-z0-9_]*\b/i.test(value) ||
    /\b[a-z][a-z0-9]*_[a-z][a-z0-9_]*\b/i.test(value)
  );
}

/** Keys to exclude from the displayed parameters */
const EXCLUDED_KEYS = new Set(['recordPid', 'record_pid']);

// ============================================================================
// Component
// ============================================================================

export function ConfirmCard({
  toolId,
  toolName,
  description,
  input,
  onConfirm,
  onCancel,
  disabled = false,
}: ConfirmCardProps) {
  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith('zh');
  const isApproval = toolName === 'agent_approval_gate';
  const businessInput = isApproval && input.input && typeof input.input === 'object' && !Array.isArray(input.input)
    ? input.input as Record<string, unknown> : input;
  const actualToolName = isApproval && typeof input.toolName === 'string' ? input.toolName : toolName;
  const isCommand = /^cmd[:_]/.test(actualToolName);
  const metadataKey = JSON.stringify([actualToolName, locale]);
  const [metadata, setMetadata] = useState<{key: string; status: 'ready' | 'error'; tool?: { toolName?: string; modelCode?: string }}>({key: '', status: 'ready'});
  const tool = metadata.key === metadataKey ? metadata.tool : undefined;
  const metadataStatus = !isCommand ? 'ready' : metadata.key !== metadataKey ? 'loading' : metadata.status;
  useEffect(() => {
    let active = true;
    if (isCommand) {
      get<{ tools: Array<{ toolCode: string; toolName?: string; modelCode?: string }> }>('/api/agent/tools/registry')
        .then((response) => {
          if (!active) return;
          const normalize = (code: string) => code.replace(/[:.]/g, '_');
          const resolved = ResultHelper.isSuccess(response) ? response.data?.tools.find((candidate) => normalize(candidate.toolCode) === normalize(actualToolName)) : undefined;
          setMetadata({key: metadataKey, status: resolved ? 'ready' : 'error', tool: resolved});
        }).catch(() => { if (active) setMetadata({key: metadataKey, status: 'error'}); });
    }
    return () => { active = false; };
  }, [actualToolName, locale, isCommand, metadataKey]);
  const fields = useBusinessFieldPresentation(tool?.modelCode, [businessInput]);
  const isAnalyticsSuggestion = [
    'cmd_core_dashboard_propose_suggestion',
    'cmd:core_dashboard:propose_suggestion',
  ].includes(toolName);
  const reviewStatus = isCommand && !isAnalyticsSuggestion
    ? metadataStatus !== 'ready' ? metadataStatus : tool?.modelCode ? fields.status : 'ready'
    : 'ready';
  const workbook = /^xlsx[:_]/.test(actualToolName);
  const displayName = workbook
    ? t('ai.workbook.export', undefined, isZh ? '导出 Excel 工作簿' : 'Export Excel workbook')
    : isApproval
    ? t('ai.approval.operation', undefined, isZh ? '审批业务操作' : 'Approve business operation')
    : isAnalyticsSuggestion
    ? isZh
      ? '保存建议版本'
      : 'Save suggestion version'
    : isCommand && !tool?.toolName
      ? isZh ? '确认业务操作' : 'Review action'
      : tool?.toolName || formatToolDisplayName(toolName, isZh);

  // Filter input params for display
  const visibleParams = Object.entries(businessInput).filter(([key]) =>
    isAnalyticsSuggestion
      ? ['title', 'content', 'executionIntent'].includes(key)
      : !EXCLUDED_KEYS.has(key),
  );
  const safeDescription = workbook
    ? t('ai.workbook.confirm', undefined, isZh ? '确认将报表导出为当前账号可下载的文件。' : 'Export the report for download by the current account.')
    : isApproval
    ? t('ai.approval.reviewParameters', undefined, isZh ? '请核对以下参数。确认后执行本次操作，取消则不执行。' : 'Review the parameters. Confirm to execute this operation, or cancel to leave data unchanged.')
    : isAnalyticsSuggestion
    ? isZh
      ? '将以下建议关联到本次分析并保存。保存不代表采纳，也不会执行后续业务操作。'
      : 'Save this suggestion with the current analysis. Saving does not adopt it or execute business actions.'
    : description && !hasTechnicalDescription(description)
      ? description
      : isZh
        ? `执行前请核对 ${visibleParams.length} 项参数。`
        : `Review ${visibleParams.length} parameter${visibleParams.length === 1 ? '' : 's'} before execution.`;

  return (
    <div className="mb-3 flex justify-start" data-testid="aurabot-confirm-card">
      <div className="w-full max-w-[95%] overflow-hidden rounded-xl border border-amber-200 bg-amber-50 shadow-sm dark:border-amber-700 dark:bg-amber-900/20">
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-amber-100 px-3 py-2 dark:border-amber-800/50">
          <AlertTriangle className="h-4 w-4 flex-shrink-0 text-amber-500" />
          <span className="text-sm font-medium text-amber-800 dark:text-amber-300">
            {displayName}
          </span>
        </div>

        {/* Body */}
        <div className="space-y-2 px-3 py-2">
          {/* Description */}
          <p className="text-sm text-amber-700 dark:text-amber-300/80">{safeDescription}</p>

          {/* Params */}
          {reviewStatus !== 'ready' && (
            <p role={reviewStatus === 'error' ? 'alert' : 'status'} className="text-sm text-amber-700 dark:text-amber-300" data-testid="confirm-parameters-status">
              {reviewStatus === 'error'
                ? t('ai.approval.parametersUnavailable', undefined, isZh ? '无法读取业务参数，请取消后重试或联系管理员。' : 'Business parameters are unavailable. Cancel and try again or contact an administrator.')
                : t('ai.approval.parametersLoading', undefined, isZh ? '正在读取业务参数…' : 'Loading business parameters…')}
            </p>
          )}
          {reviewStatus === 'ready' && visibleParams.length > 0 && (
            <div className="space-y-1">
              {visibleParams.map(([key, value]) => (
                <div key={key} className="flex items-start gap-2 text-xs">
                  <span className="min-w-[60px] font-medium text-amber-600 dark:text-amber-400">
                    {workbook && (key === 'filter' || key === 'filters')
                      ? t('ai.workbook.filter', undefined, isZh ? '筛选条件' : 'Filter')
                      : workbook && key === 'report'
                        ? t('ai.workbook.report', undefined, isZh ? '报表名称' : 'Report')
                        : isAnalyticsSuggestion && key === 'executionIntent'
                      ? isZh
                        ? '执行目标'
                        : 'Execution goal'
                      : isAnalyticsSuggestion && key === 'content'
                        ? isZh
                          ? '建议内容'
                          : 'Suggestion'
                        : fields.label(key) || formatParamName(key, isZh)}
                    :
                  </span>
                  <span className="break-all text-amber-700 dark:text-amber-300/70">
                    {isAnalyticsSuggestion && key === 'executionIntent'
                      ? String((value as { goal?: string })?.goal ?? '')
                      : workbook && key === 'filters' && Array.isArray(value)
                        ? value.map((condition, index) => (
                            <span key={index} className="block">
                              {index > 0 && (isZh ? '且 ' : 'AND ')}
                              {String(condition).replace(' IN ', isZh ? ' 属于 ' : ' IN ').replaceAll('|', isZh ? ' 或 ' : ' OR ')}
                            </span>
                          ))
                      : typeof value === 'object'
                        ? JSON.stringify(value)
                        : String(fields.value(key, value, businessInput))}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-amber-100 px-3 py-2 dark:border-amber-800/50">
          <button
            onClick={() => onCancel(toolId)}
            disabled={disabled}
            data-testid="aurabot-confirm-cancel"
            className="rounded-lg border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600"
          >
            {t('common.cancel', undefined, isZh ? '取消' : 'Cancel')}
          </button>
          <button
            onClick={() => onConfirm(toolId)}
            disabled={disabled || reviewStatus !== 'ready'}
            data-testid="aurabot-confirm-approve"
            className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('common.confirm', undefined, isZh ? '确认' : 'Confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default ConfirmCard;
