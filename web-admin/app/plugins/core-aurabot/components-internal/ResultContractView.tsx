/**
 * ResultContractView
 *
 * Renders a structured ACP ResultContract (Skill execution output) in the
 * AuraBot chat stream. Dispatches on `renderHint`:
 *
 *   - table / chart_table → <table> with headers from first row
 *   - summary             → textSummary paragraph + optional key/value data
 *   - card                → single key/value card
 *   - timeline            → ordered list of data.events[]
 *   - (fallback)          → JSON dump of data
 *
 * All variants show a header with skillCode + status badge + durationMs.
 *
 * @since 1.0.0
 */

import { useState } from 'react';
import { WatchSetup } from './ObservationDesk';
import { AnalysisActionPanel } from './AnalysisActionPanel';
import { ChatBiResultCard, type ChatBiResult } from './ChatBiResultCard';
import { toolQueryPresentation } from './toolQueryPresentation';
import { useSmartText } from '~/utils/i18n';
import { formatParamName } from './ConfirmCard';
import { CheckCircle, AlertCircle, XCircle, Clock } from 'lucide-react';
import type { ResultContract, ResultContractStatus } from '../types/ResultContract';

function ChangeEvidence({ value }: { value: unknown }) {
  const text = useSmartText();
  const diagnosis = value as { summary?: string; note?: string; details?: { group: string; prior: string; current: string; delta: string; outlier: boolean }[] } | undefined;
  if (!diagnosis?.summary || !Array.isArray(diagnosis.details)) return null;
  return (
    <div className="space-y-1 rounded-lg bg-surface-secondary p-2 text-xs" data-testid="change-evidence">
      <strong>{text({ 'zh-CN': '变化分析', 'en-US': 'Change analysis' })}</strong>
      <p>{diagnosis.summary}</p>
      {diagnosis.details.map(row => (
        <p key={row.group} className="break-words tabular-nums">
          {row.outlier && <strong>{text({ 'zh-CN': '异常 · ', 'en-US': 'Outlier · ' })}</strong>}
          {row.group} · {row.prior} → {row.current} ({row.delta})
        </p>
      ))}
      <p className="text-text-secondary">{diagnosis.note}</p>
    </div>
  );
}

function AnalysisActions({ data }: { data: Record<string, unknown> }) {
  const text = useSmartText();
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  if (typeof data.analysisId !== 'string' || !/^[0-9a-f]{32}$/.test(data.analysisId)) return null;
  async function download() {
    setState('busy');
    try {
      const response = await fetch(`/api/ai/aurabot/analysis/${data.analysisId}/download`, { cache: 'no-store' });
      if (!response.ok || !response.headers.get('content-type')?.includes('spreadsheetml')) throw new Error();
      const href = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = 'analysis.xlsx';
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(href), 30000);
      setState('idle');
    } catch {
      setState('failed');
    }
  }
  return (
    <div className="space-y-1 text-xs text-text-secondary" data-testid="analysis-actions">
      {typeof data.sequence === 'number' && (
        <span>{text({ 'zh-CN': `第${data.sequence}次分析 · `, 'en-US': `Analysis ${data.sequence} · ` })}</span>
      )}
      <span>{text({ 'zh-CN': '30 分钟内可引用', 'en-US': 'Reference for 30 minutes' })}</span>
      {data.downloadable === true && (
        <button type="button" className="ml-2 underline" onClick={download}
          disabled={state === 'busy'} data-testid="analysis-download">
          {text({ 'zh-CN': '下载结果 Excel', 'en-US': 'Download results' })}
        </button>
      )}
      {data.outcome === 'set_result' && !data.partial && data.monitorable === true &&
        <WatchSetup deadline={data.deadlineWatch === true} repair={data.repairWatch === true} key={'watch-' + data.analysisId} id={data.analysisId} conditions={(data.watchKeyword ? '「' + String(data.watchKeyword) + '」 ' : '') + String(data.conditions)} />}
      {data.outcome === 'set_result' && !data.partial && !data.deadlineWatch && Number(data.count) > 0 && <AnalysisActionPanel key={data.analysisId} id={data.analysisId} />}
      {state === 'failed' && <p role="alert">{text({
        'zh-CN': '结果已过期、数据或权限有变，请重新查询。',
        'en-US': 'Result expired, data or access changed. Query again.',
      })}</p>}
    </div>
  );
}

// ============================================================================
// Helpers
// ============================================================================

const STATUS_STYLE: Record<
  ResultContractStatus,
  { color: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  success: { color: 'text-green-600', Icon: CheckCircle },
  partial_success: { color: 'text-yellow-600', Icon: AlertCircle },
  failed: { color: 'text-red-600', Icon: XCircle },
  unknown: { color: 'text-gray-500', Icon: AlertCircle },
};

function truncate(val: unknown, max = 60): string {
  if (val == null) return '—';
  const s = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function resolveTableRows(contract: ResultContract): Array<Record<string, unknown>> {
  if (Array.isArray(contract.table) && contract.table.length > 0) {
    return contract.table;
  }
  const candidate = contract.data?.records ?? contract.data?.table;
  return Array.isArray(candidate) ? (candidate as Array<Record<string, unknown>>) : [];
}

function contractMetric(contract: ResultContract): string | null {
  const rows = resolveTableRows(contract);
  if (rows.length > 0) {
    return `rows: ${rows.length}`;
  }
  if (contract.suggestedActions && contract.suggestedActions.length > 0) {
    return `actions: ${contract.suggestedActions.length}`;
  }
  return null;
}

// ============================================================================
// Variant renderers
// ============================================================================

function TableView({
  rows,
  label,
  structuredLabel,
}: {
  rows: Array<Record<string, unknown>>;
  label: (key: string) => string;
  structuredLabel: string;
}) {
  if (rows.length === 0) {
    return <div className="text-sm text-gray-500">(no rows)</div>;
  }
  const cols = Object.keys(rows[0]);
  return (
    <div
      className="max-w-full [scrollbar-width:thin] overflow-x-auto [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded [&::-webkit-scrollbar-thumb]:bg-gray-300"
      data-testid="rc-table"
      role="region"
      tabIndex={0}
      aria-label={structuredLabel}
    >
      <table
        className="w-full table-fixed border border-gray-200 text-sm"
        style={{ minWidth: `${cols.length * 8}rem` }}
      >
        <thead className="bg-gray-50">
          <tr>
            {cols.map((c) => (
              <th key={c} className="border-b border-gray-200 px-2 py-1 text-left font-medium">
                {label(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 20).map((row, i) => (
            <tr key={i} className={i % 2 ? 'bg-gray-50' : ''}>
              {cols.map((c) => (
                <td
                  key={c}
                  className="border-b border-gray-100 px-2 py-1 align-top [overflow-wrap:anywhere] break-words"
                >
                  {row[c] != null && typeof row[c] === 'object' ? (
                    <details>
                      <summary className="cursor-pointer">{structuredLabel}</summary>
                      <pre className="max-w-full break-words whitespace-pre-wrap">
                        {JSON.stringify(row[c], null, 2)}
                      </pre>
                    </details>
                  ) : row[c] == null ? (
                    '—'
                  ) : (
                    String(row[c])
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 20 && (
        <div className="mt-1 text-xs text-gray-500">…{rows.length - 20} more rows</div>
      )}
    </div>
  );
}

function SummaryView({ contract }: { contract: ResultContract }) {
  return (
    <div data-testid="rc-summary">
      {contract.textSummary && (
        <p className="text-sm leading-relaxed whitespace-pre-wrap">{contract.textSummary}</p>
      )}
      {contract.data && Object.keys(contract.data).length > 0 && (
        <dl className="mt-2 grid grid-cols-[minmax(5rem,0.4fr)_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
          {Object.entries(contract.data).map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-medium text-gray-700">{k}</dt>
              <dd className="min-w-0 break-words text-gray-900">{truncate(v, 200)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function CardView({ contract }: { contract: ResultContract }) {
  const entries = contract.data ? Object.entries(contract.data) : [];
  return (
    <div className="rounded border border-gray-200 bg-white p-3" data-testid="rc-card">
      {contract.textSummary && (
        <div className="mb-2 text-sm font-medium">{contract.textSummary}</div>
      )}
      {entries.length > 0 && (
        <dl className="grid grid-cols-[minmax(5rem,0.4fr)_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
          {entries.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-gray-600">{k}</dt>
              <dd className="min-w-0 break-words text-gray-900">{truncate(v, 120)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

interface TimelineEvent {
  at?: string;
  label?: string;
  [key: string]: unknown;
}

function TimelineView({ contract }: { contract: ResultContract }) {
  const events = (contract.data?.events as TimelineEvent[] | undefined) ?? [];
  return (
    <ol className="relative space-y-2 border-l border-gray-200 pl-4" data-testid="rc-timeline">
      {events.map((e, i) => (
        <li key={i} className="text-sm">
          <div className="text-gray-900">{e.label ?? `Event ${i + 1}`}</div>
          {e.at && <div className="text-xs text-gray-500">{e.at}</div>}
        </li>
      ))}
    </ol>
  );
}

function JsonFallback({ contract }: { contract: ResultContract }) {
  return (
    <pre
      className="overflow-x-auto rounded border border-gray-200 bg-gray-50 p-2 text-xs"
      data-testid="rc-json"
    >
      {JSON.stringify(contract.data ?? {}, null, 2)}
    </pre>
  );
}

// ============================================================================
// Main component
// ============================================================================

export interface ResultContractViewProps {
  contract: ResultContract;
  reportNarrative?: string;
  narrativePending?: boolean;
}

export function ResultContractView({
  contract,
  reportNarrative,
  narrativePending,
}: ResultContractViewProps) {
  const text = useSmartText();
  if (/^platform[.:_](?:related_records|filter_set)$/.test(contract.skillCode || '')) {
    const data = contract.data;
    if (data?.outcome === 'definitions' || data?.outcome === 'metric_notice') return null;
    if (contract.status === 'success' && data?.outcome === 'aggregate_result'
        && Array.isArray(data.rows) && Array.isArray(data.columns)) {
      const columns = data.columns.map(String);
      return (
        <section className="min-w-0 max-w-full space-y-2 break-words text-sm" data-testid="aggregate-evidence">
          <details className="text-xs">
            <summary className="cursor-pointer font-medium">
              {text({ 'zh-CN': '计算依据', 'en-US': 'Calculation details' })} · {String(data.dimension)}
            </summary>
            <p className="mt-2">{String(data.conditions)}</p>
            <ol className="list-decimal space-y-1 pl-5">
              {columns.map((column, i) => <li key={i}>{column}</li>)}
            </ol>
          </details>
          <ChangeEvidence value={data.diagnosis} />
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {data.rows.map((row, i) => (
              <div key={i} className="rounded-lg border border-border-subtle p-2" data-testid="aggregate-group">
                <strong>{String(row.group)}</strong>
                <dl className="mt-1 space-y-1">
                  {Array.isArray(row.values) && row.values.map((value: unknown, j: number) => (
                    <div key={j} className="flex flex-wrap justify-between gap-x-2 text-xs">
                      <dt className="min-w-0 flex-1 text-text-secondary">
                        {columns[j]?.split(' → ').at(-1)?.replace(/（[^）]*） · /, ' · ')}
                      </dt>
                      <dd className="max-w-full shrink-0 font-medium tabular-nums [overflow-wrap:anywhere]">{String(value)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
          <AnalysisActions data={data} />
        </section>
      );
    }
    if (contract.status === 'success' && data?.outcome === 'set_result' && Array.isArray(data.rows)) {
      return (
        <details className="max-w-full text-sm" data-testid="set-evidence">
          <summary className="cursor-pointer break-words">{String(data.scope)} · {String(data.count)} / {String(data.scanned)}</summary>
          <div className="max-h-72 overflow-y-auto break-words text-xs">
            <p>{String(data.conditions)}</p>
            <p>{String(data.coverage)}</p>
            {(data.rows as string[]).map((label, index) => <div key={index}>{label}</div>)}
          </div>
          <AnalysisActions data={data} />
        </details>
      );
    }
    if (contract.status !== 'success' || data?.outcome !== 'visible_records' || !Array.isArray(data.route)
        || !Array.isArray(data.rows)) {
      return (
        <div role="status" data-testid="related-unavailable">
          {data?.outcome === 'clarify'
            ? text({ 'zh-CN': '请先确认关联字段', 'en-US': 'Choose a relationship first' })
            : text({ 'zh-CN': '无法核实关联，请检查业务定义和权限', 'en-US': 'Check the relationship and access' })}
        </div>
      );
    }
    const rows = data.rows as Array<Record<string, unknown>>;
    return (
      <details className="max-w-full text-sm" data-testid="related-evidence">
        <summary className="cursor-pointer break-words">
          {data.route.join(' → ')}
          <span className="mt-1 block text-xs text-gray-600 dark:text-gray-300">
            {text({ 'zh-CN': '当前可见明细', 'en-US': 'Visible rows' })} · {rows.length}
            {data.partial === true && text({ 'zh-CN': ' · 部分结果', 'en-US': ' · Partial results' })}
          </span>
        </summary>
        <div className="max-h-72 overflow-y-auto">
          {rows.map((row, index) => (
            <dl className="mt-2 border-t pt-2 text-xs" key={index}>
              {Object.entries(row).map(([key, value]) => (
                <div className="flex flex-wrap justify-between gap-1 py-0.5" key={key}>
                  <dt className="text-gray-500">{key}</dt>
                  <dd className="break-all">{String(value ?? '—')}</dd>
                </div>
              ))}
            </dl>
          ))}
        </div>
      </details>
    );
  }
  // Older persisted previews were incorrectly emitted as failed execution results.
  // Keep their diagnostic bytes inspectable without inventing a current execution status.
  if (
    contract.status === 'failed' &&
    contract.textSummary === 'AuraBot skill requires confirmation before execution.'
  ) {
    return (
      <details data-testid="rc-approval-preview" className="text-xs text-gray-500">
        <summary className="cursor-pointer py-1">
          {text({ 'zh-CN': '审批预览详情', 'en-US': 'Approval preview details' })}
        </summary>
        <pre className="max-w-full overflow-x-auto break-words whitespace-pre-wrap">
          {JSON.stringify(contract, null, 2)}
        </pre>
      </details>
    );
  }
  if (contract.status === 'failed' && contract.errorCode === 'analytics_history_unavailable') {
    return (
      <div
        role="alert"
        className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
      >
        {text({
          'zh-CN': '历史分析暂不可用，请检查当前数据权限和查询配置。',
          'en-US':
            'Historical analysis is unavailable. Check current data access and query configuration.',
        })}
      </div>
    );
  }
  if (/^xlsx[:_]/.test(contract.skillCode || '')) {
    const receipt = contract.data;
    const task = receipt?.exportTaskPid;
    const rows = receipt?.rows;
    const href = receipt?.downloadUrl;
    const model = receipt?.modelCode;
    const modelReceipt = typeof model === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,52}$/.test(model)
      && (contract.skillCode === 'xlsx_model_' + model || contract.skillCode === 'xlsx_model:' + model);
    const expectedUrl = modelReceipt
      ? `/api/dynamic/${model}/exports/${task}/download`
      : model === undefined ? `/api/meta/named-queries/export-tasks/${task}/download` : null;
    if (contract.status !== 'success' || receipt?.success !== true || receipt.format !== 'xlsx'
        || typeof task !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(task)
        || typeof rows !== 'number' || !Number.isSafeInteger(rows) || rows < 0
        || typeof href !== 'string' || href !== expectedUrl) {
      return <p role="alert">{text({ 'zh-CN': '无法核实工作簿，请检查导出任务。', 'en-US': 'Unable to verify this workbook. Check the export task.' })}</p>;
    }
    return (
      <a href={href} download data-testid="workbook-download"
        className="block rounded-lg border border-emerald-200 p-3 text-sm font-medium text-emerald-800 hover:underline">
        {text({ 'zh-CN': `下载 Excel · ${rows} 行`, 'en-US': `Download Excel · ${rows} rows` })}
      </a>
    );
  }
  // AuraBot skills return an execution envelope; render the analytics data, not protocol fields.
  if (contract.skillCode === 'aurabot:chat-bi' && contract.status === 'success') {
    const envelope = contract.data;
    const candidate = envelope?.data ?? envelope;
    if (
      candidate &&
      typeof candidate === 'object' &&
      'records' in candidate &&
      Array.isArray(candidate.records)
    ) {
      return (
        <ChatBiResultCard
          result={candidate as ChatBiResult}
          reportNarrative={reportNarrative}
          narrativePending={narrativePending}
        />
      );
    }
  }

  if (contract.status === 'failed' && contract.errorCode !== 'TOOL_ACCESS_DENIED'
      && /^platform[.:_]resolve_reference$/.test(contract.skillCode || '')) {
    return (
      <div role="alert">
        {text({
          'zh-CN': '未能确认关联记录。请核对名称和访问权限，如有同名记录，请选择具体记录。',
          'en-US': 'Could not verify the reference. Check the name and access, and select a specific record if names match.',
        })}
      </div>
    );
  }

  // Reference resolution exposes the business label; storage identity remains diagnostic.
  if (
    ['platform.resolve_reference', 'platform_resolve_reference'].includes(
      contract.skillCode || '',
    ) &&
    contract.status === 'success'
  ) {
    const label = contract.data?.displayValue;
    if (typeof label !== 'string' || !label.trim()) {
      return (
        <div role="alert">
          {text({
            'zh-CN': '关联对象结果不完整，请重新查询。',
            'en-US': 'The reference result is incomplete. Run the query again.',
          })}
        </div>
      );
    }
    return (
      <div
        className="rounded-lg border border-gray-200 bg-white p-3 text-sm"
        data-testid="reference-resolution-result"
      >
        <div className="flex items-center gap-2">
          <CheckCircle className="h-4 w-4 text-green-600" />
          <span>{text({ 'zh-CN': '已确认关联对象', 'en-US': 'Reference confirmed' })}</span>
          <strong className="break-words">{label}</strong>
        </div>
        <details className="mt-2 text-xs text-gray-500" data-testid="reference-resolution-details">
          <summary className="cursor-pointer">
            {text({ 'zh-CN': '匹配详情', 'en-US': 'Match details' })}
          </summary>
          <div className="mt-2">
            <CardView contract={contract} />
          </div>
          <code>{contract.skillCode}</code>
        </details>
      </div>
    );
  }

  // DSL list contracts share the business table projection with legacy tool output.
  if (contract.status === 'success' && /^list:[a-z][a-z0-9_]*$/.test(contract.skillCode || '')) {
    const records = resolveTableRows(contract);
    return (
      <ChatBiResultCard
        result={toolQueryPresentation({ records, total: records.length }, contract.skillCode)}
      />
    );
  }

  const skillPayload = contract.data?.data ?? contract.data;
  const createdModel =
    contract.status === 'success' &&
    contract.skillCode === 'aurabot:model:create' &&
    skillPayload &&
    typeof skillPayload === 'object' &&
    'displayName' in skillPayload &&
    typeof skillPayload.displayName === 'string' &&
    'modelCode' in skillPayload &&
    typeof skillPayload.modelCode === 'string'
      ? skillPayload
      : null;

  const modelQuery =
    contract.status === 'success' &&
    contract.skillCode === 'aurabot:model:query' &&
    skillPayload &&
    typeof skillPayload === 'object' &&
    'matched' in skillPayload
      ? skillPayload
      : null;
  const queriedModel =
    modelQuery &&
    'model' in modelQuery &&
    modelQuery.model &&
    typeof modelQuery.model === 'object' &&
    'displayName' in modelQuery.model &&
    typeof modelQuery.model.displayName === 'string' &&
    'code' in modelQuery.model &&
    typeof modelQuery.model.code === 'string'
      ? { displayName: modelQuery.model.displayName, modelCode: modelQuery.model.code }
      : null;
  const businessModel = createdModel ?? queriedModel;

  // Only a single successful insert provides an unambiguous detail target.
  const inserted = Object.entries(contract.data ?? {}).filter(
    ([key, count]) => /^[a-z][a-z0-9_]*_inserted$/.test(key) && count === 1,
  );
  const pid = contract.data?.recordPid;
  const createdRecord = contract.status === 'success' && /^cmd[:_]/.test(contract.skillCode || '')
    && typeof pid === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(pid) && inserted.length === 1
    ? inserted[0][0].slice(0, -'_inserted'.length) : null;

  // Command/read envelopes are diagnostic; business facts remain in the assistant's readback.
  const diagnosticPayload =
    !businessModel && !modelQuery && /^(cmd|get)[:_]/.test(contract.skillCode || '');
  const statusStyle = STATUS_STYLE[contract.status] ?? STATUS_STYLE.unknown;
  const { color, Icon } = statusStyle;
  const metric = contractMetric(contract);

  return (
    <div className="max-w-full min-w-0 space-y-2" data-testid="result-contract">
      <div className={`flex items-center gap-2 text-sm ${color}`}>
        <Icon className="h-4 w-4 shrink-0" />
        <span>
          {text({
            'zh-CN':
              {
                success: '工具已执行',
                partial_success: '部分完成',
                failed: '未完成',
                unknown: '状态未知',
              }[contract.status] ?? '状态未知',
            'en-US':
              {
                success: 'Tool executed',
                partial_success: 'Partially completed',
                failed: 'Not completed',
                unknown: 'Status unknown',
              }[contract.status] ?? 'Status unknown',
          })}
        </span>
      </div>
      {createdRecord && (
        <a className="block text-sm font-medium text-blue-700 hover:underline"
          data-testid="created-record" target="_blank" rel="noopener noreferrer"
          href={`/p/${createdRecord}/view/${pid}`}>
          {text({ 'zh-CN': '查看新建记录 ↗', 'en-US': 'View created record ↗' })}
        </a>
      )}
      <details className="min-w-0 text-xs text-gray-500" data-testid="rc-diagnostics">
        <summary className="cursor-pointer py-1">
          {text({ 'zh-CN': '执行详情', 'en-US': 'Execution details' })}
        </summary>
        <div className="flex items-center gap-2 text-xs text-gray-600">
          <Icon className={`h-4 w-4 ${color}`} />
          <span className={`font-medium ${color}`}>{contract.status}</span>
          {contract.skillCode && (
            <>
              <span className="text-gray-400">·</span>
              <span className="font-mono">{contract.skillCode}</span>
            </>
          )}
          {typeof contract.durationMs === 'number' && (
            <>
              <span className="text-gray-400">·</span>
              <Clock className="h-3 w-3" />
              <span>{contract.durationMs}ms</span>
            </>
          )}
        </div>
        <div
          className="flex flex-wrap gap-1 text-[11px] text-gray-600"
          data-testid="rc-protocol-meta"
        >
          <span
            className="rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5"
            data-testid="rc-meta-output-type"
          >
            output: {contract.outputType}
          </span>
          <span
            className="rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5"
            data-testid="rc-meta-actionability"
          >
            action: {contract.actionability}
          </span>
          {contract.renderHint && (
            <span
              className="rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5"
              data-testid="rc-meta-render-hint"
            >
              render: {contract.renderHint}
            </span>
          )}
          {metric && (
            <span
              className="rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5"
              data-testid="rc-meta-metric"
            >
              {metric}
            </span>
          )}
          {contract.canContinueFrom && (
            <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-blue-700">
              continuable
            </span>
          )}
        </div>

        {(createdModel || modelQuery) && (
          <div className="mt-2">
            <CardView contract={contract} />
          </div>
        )}
        {diagnosticPayload && (
          <div className="mt-2">
            {contract.renderHint === 'summary' ? (
              <SummaryView contract={contract} />
            ) : (
              <CardView contract={contract} />
            )}
          </div>
        )}
      </details>

      {!diagnosticPayload &&
        (businessModel ? (
          <dl
            className="grid grid-cols-[minmax(4rem,0.4fr)_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm"
            data-testid={createdModel ? 'rc-created-model' : 'rc-queried-model'}
          >
            <dt className="text-gray-600">
              {text({ 'zh-CN': '模型名称', 'en-US': 'Model name' })}
            </dt>
            <dd className="min-w-0 font-medium break-words">{String(businessModel.displayName)}</dd>
            <dt className="text-gray-600">
              {text({ 'zh-CN': '模型编码', 'en-US': 'Model code' })}
            </dt>
            <dd className="min-w-0 [overflow-wrap:anywhere] break-words">
              {String(businessModel.modelCode)}
            </dd>
          </dl>
        ) : modelQuery ? (
          <div
            className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm"
            data-testid="rc-model-not-found"
          >
            {modelQuery.matched === false
              ? text({
                  'zh-CN': '未找到该模型，请核对模型编码或联系管理员。',
                  'en-US': 'Model not found. Check its code or contact an administrator.',
                })
              : text({
                  'zh-CN': '模型结果不完整，请重新查询或联系管理员。',
                  'en-US': 'The model result is incomplete. Try again or contact an administrator.',
                })}
          </div>
        ) : contract.renderHint === 'table' || contract.renderHint === 'chart_table' ? (
          <TableView
            rows={resolveTableRows(contract)}
            label={(key) =>
              text({ 'zh-CN': formatParamName(key, true), 'en-US': formatParamName(key, false) })
            }
            structuredLabel={text({ 'zh-CN': '结构化结果', 'en-US': 'Structured result' })}
          />
        ) : contract.renderHint === 'summary' ? (
          <SummaryView contract={contract} />
        ) : contract.renderHint === 'card' ? (
          <CardView contract={contract} />
        ) : contract.renderHint === 'timeline' ? (
          <TimelineView contract={contract} />
        ) : contract.textSummary ? (
          <SummaryView contract={contract} />
        ) : (
          <JsonFallback contract={contract} />
        ))}

      {contract.suggestedActions && contract.suggestedActions.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-1" data-testid="rc-suggested-actions">
          {contract.suggestedActions.map((a, i) => (
            <span
              key={i}
              className="inline-block rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs text-blue-700"
            >
              {a.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
