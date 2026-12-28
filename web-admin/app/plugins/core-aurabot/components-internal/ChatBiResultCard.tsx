import {
  analysisPresentation,
  analysisSpec,
  availableMarks,
  type AnalysisMark,
} from '~/framework/smart/charts/analysis-chart';
import type { ChartSpec } from '~/framework/smart/charts/chart-spec';
import { palettes, paletteFor, type Palette } from '~/framework/smart/charts/chart-palettes';
/**
 * ChatBiResultCard
 *
 * Renders AuraBot SQL/query results inline in chat —
 * interpretation text + ECharts visualization + optional SQL toggle.
 *
 * Uses ECharts (same library as Dashboard) for bar, pie, line charts.
 * Falls back to a styled table for "table" type or unknown types.
 *
 * @since 3.2.0
 */

import { lazy, useState, useMemo, Suspense } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '~/ui/ui/dialog';
import { narrativeWithoutTables } from './analysisReportDraft';
import { useBusinessFieldPresentation } from './useBusinessFieldPresentation';
import { toast } from 'sonner';
import { useSmartText } from '~/utils/i18n';
import { resolveFieldLabel } from '~/framework/meta/utils/i18nResolver';
import { useAnalyticsResultView } from './useAnalyticsResultView';
import { AnalyticsSuggestions } from './AnalyticsSuggestions';
import { useI18n } from '~/contexts/I18nContext';
import { dashboardService } from '~/plugins/core-dashboard/services/dashboardService';
import { getChartComponent, normalizeChartType } from '~/framework/smart/charts/SharedChartFactory';
import type { ChartDataSource, FilterConfig } from '~/framework/smart/types/chart';

import { usePermission } from '~/contexts/AuthContext';
import { bindAnalysis } from '~/plugins/core-designer/components/report-designer/contract/analysisBinding';
const AnalysisReport = lazy(() => import('./AnalysisReport'));

interface ChatBiMetric {
  field: string;
  aggregation: string;
  alias?: string;
}

export interface ChatBiResult {
  analysisId?: string;
  historyRefreshed?: boolean;
  dataSource?: ChartDataSource;
  interpretation?: string;
  modelCode?: string;
  chartType?: string;
  chartConfig?: Record<string, unknown>;
  columnLabels?: Record<string, Record<string, string>>;
  fieldLabels?: Record<string, string>;
  columns?: string[];
  records?: Record<string, unknown>[];
  // Aggregate spec carried by the chat-bi tool — lets an ad-hoc chart be persisted as a
  // dashboard widget ("save as dashboard" bridge) without re-deriving it.
  dimensions?: string[];
  metrics?: ChatBiMetric[];
  total?: number;
  sql?: string;
  truncated?: boolean;
}

function widgetFor(type: string) {
  return type === 'number' ? 'smart-number-card' : 'smart-' + type + '-chart';
}
interface ChatBiResultCardProps {
  result: ChatBiResult;
  reportNarrative?: string;
  narrativePending?: boolean;
}

/**
 * Auto-detect label and value fields from data columns.
 * String columns → label (category axis), numeric columns → value.
 */
function inferFields(
  records: Record<string, unknown>[],
  columns: string[],
  chartConfig?: Record<string, unknown>,
): { labelField: string; valueField: string } {
  if (chartConfig?.labelField && chartConfig?.valueField) {
    return {
      labelField: chartConfig.labelField as string,
      valueField: chartConfig.valueField as string,
    };
  }

  if (records.length === 0 || columns.length === 0) {
    return { labelField: columns[0] || 'name', valueField: columns[1] || 'value' };
  }

  // Classify columns by the type of their first-row value
  const firstRow = records[0];
  const stringCols: string[] = [];
  const numericCols: string[] = [];

  for (const col of columns) {
    const val = firstRow[col];
    if (typeof val === 'number') {
      numericCols.push(col);
    } else {
      stringCols.push(col);
    }
  }

  // Label = first string column, Value = first numeric column
  const labelField = stringCols[0] || columns[0];
  const valueField = numericCols[0] || columns[1] || columns[0];

  return { labelField, valueField };
}

/**
 * Render a chat-bi result via the shared dashboard chart components (SharedChartFactory),
 * fed a {type:'static'} ChartDataSource — the chat card no longer carries its own ECharts
 * config (Slice D renderer convergence). The aggregate spec (dimensions/metrics) is carried
 * by the chat-bi tool; for a raw tool result it is inferred from the column types.
 * (useChartData resolves static sources synchronously, so the chart mounts with data.)
 */
function ChatBiChart({
  spec,
  select,
  chartType,
  records,
  columns,
  dimensions,
  metrics,
  chartConfig,
  labels,
}: {
  spec?: ChartSpec;
  select: (filters: FilterConfig[]) => void;
  chartType: string;
  records: Record<string, unknown>[];
  columns: string[];
  dimensions?: string[];
  metrics?: ChatBiMetric[];
  chartConfig?: Record<string, unknown>;
  labels: Record<string, string>;
}) {
  const { locale } = useI18n();
  const compactAxis = useMemo(
    () => ({
      type: 'value' as const,
      splitNumber: 2,
      ...(metrics?.length && metrics.every((m) => m.aggregation.startsWith('count'))
        ? { minInterval: 1 }
        : {}),
      axisLabel: {
        hideOverlap: true,
        formatter: (value: number) =>
          new Intl.NumberFormat(locale, {
            notation: 'compact',
            maximumSignificantDigits: 3,
          }).format(value),
      },
    }),
    [locale, metrics],
  );
  const dataSource = useMemo<ChartDataSource>(() => {
    const { labelField, valueField } = inferFields(records, columns, chartConfig);
    const effectiveDimensions =
      dimensions && dimensions.length > 0 ? dimensions : chartType === 'number' ? [] : [labelField];
    const effectiveMetrics =
      metrics && metrics.length > 0
        ? metrics
        : [{ field: valueField, aggregation: 'sum', alias: valueField }];
    return {
      type: 'static',
      staticData: records,
      dimensions: effectiveDimensions,
      metrics: effectiveMetrics,
    } as ChartDataSource;
  }, [chartType, records, columns, dimensions, metrics, chartConfig]);

  // Keep long business labels from consuming the narrow chat plot. Preserve the
  // original category data so the shared tooltip and persisted analysis stay exact.
  const categoryField =
    dataSource.dimensions?.[0] || inferFields(records, columns, chartConfig).labelField;
  const categoryAxis = {
    type: 'category' as const,
    data: records.map((record) => record[categoryField]),
    axisLabel: { width: 96, overflow: 'truncate' as const, hideOverlap: true },
  };
  const view = spec && analysisPresentation(spec);
  const orientation =
    spec?.visual?.orientation ??
    (chartConfig?.orientation === 'vertical' ? 'vertical' : 'horizontal');
  const chartOptions =
    chartType === 'bar'
      ? orientation === 'vertical'
        ? { yAxis: compactAxis, xAxis: categoryAxis }
        : { xAxis: compactAxis, yAxis: categoryAxis }
      : undefined;

  const widgetType = normalizeChartType(view?.widget ?? widgetFor(chartType));
  const ChartComponent = getChartComponent(widgetType);
  if (!ChartComponent) {
    return <DataTable records={records} columns={columns} labels={labels} />;
  }

  return (
    <Suspense
      fallback={
        <div className="flex h-[280px] items-center justify-center text-sm text-gray-400">
          Loading chart...
        </div>
      }
    >
      <ChartComponent
        orientation={chartType === 'bar' ? orientation : undefined}
        ring={spec?.visual?.donut}
        areaStyle={spec?.visual?.areaFill}
        linkage={spec?.interaction?.linkage}
        onLinkageEmit={select}
        chartOptions={
          view
            ? { ...chartOptions, color: view.colors, legend: { show: view.legend } }
            : chartOptions
        }
        metricLabels={labels}
        dataSource={dataSource}
        className="h-[280px] w-full"
        style={{ height: 280 }}
      />
    </Suspense>
  );
}

function DataTable({
  records,
  columns,
  labels = {},
  modelCode,
}: {
  records: Record<string, unknown>[];
  columns: string[];
  labels?: Record<string, string>;
  modelCode?: string;
}) {
  const { locale, t } = useI18n();
  const presentation = useBusinessFieldPresentation(modelCode, records);
  columns = columns.filter(
    (column) => !column.endsWith('_display') || !columns.includes(column.slice(0, -8)),
  );
  const numeric = new Set(
    columns.filter(
      (column) =>
        records.some((row) => typeof row[column] === 'number') &&
        records.every((row) => row[column] == null || typeof row[column] === 'number'),
    ),
  );
  const formats = Object.fromEntries(
    [...numeric].map((column) => [
      column,
      new Intl.NumberFormat(locale, {
        minimumFractionDigits: records.some(
          (row) => typeof row[column] === 'number' && !Number.isInteger(row[column]),
        )
          ? 2
          : 0,
        maximumFractionDigits: 20,
      }),
    ]),
  );
  return (
    <div className="max-h-[300px] overflow-auto">
      <table className="w-full min-w-max text-xs text-gray-700 dark:text-gray-300">
        <thead>
          <tr className="border-b border-gray-200 dark:border-gray-700">
            {columns.map((col) => (
              <th
                key={col}
                className={`px-2 py-1.5 font-medium whitespace-nowrap text-gray-500 dark:text-gray-400 ${numeric.has(col) ? 'text-right' : 'text-left'}`}
              >
                {presentation.label(col) || labels[col] || col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {records.map((row, i) => (
            <tr
              key={i}
              className="border-b border-gray-100 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-800/50"
            >
              {columns.map((col) => (
                <td
                  key={col}
                  className={`px-2 py-1.5 whitespace-nowrap ${numeric.has(col) ? 'text-right tabular-nums' : ''}`}
                >
                  {typeof row[col] === 'number' && formats[col]
                    ? formats[col].format(row[col])
                    : typeof row[col] === 'boolean'
                      ? row[col]
                        ? t('common.yes', undefined, locale.startsWith('zh') ? '是' : 'Yes')
                        : t('common.no', undefined, locale.startsWith('zh') ? '否' : 'No')
                      : String(presentation.value(col, row[col], row) ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Auto-infer chart type when not explicitly set.
 * - 1 string + 1 numeric column with ≤20 rows → bar chart (good for comparison)
 * - otherwise → table
 */
function inferChartType(records: Record<string, unknown>[], columns: string[]): string {
  if (records.length === 0 || columns.length < 2) return 'table';
  if (records.length > 20) return 'table';

  const firstRow = records[0];
  let hasString = false;
  let hasNumber = false;
  for (const col of columns) {
    if (typeof firstRow[col] === 'string') hasString = true;
    if (typeof firstRow[col] === 'number') hasNumber = true;
  }

  return hasString && hasNumber ? 'bar' : 'table';
}

export function ChatBiResultCard({
  result,
  reportNarrative,
  narrativePending = false,
}: ChatBiResultCardProps) {
  const { t } = useI18n();
  const [showSql, setShowSql] = useState(false);
  const resultViewRef = useAnalyticsResultView(result.analysisId);

  const { interpretation, chartConfig, columns = [], records = [], total, sql, truncated } = result;

  const effectiveColumns = useMemo(
    () => result.columns ?? Object.keys(result.records?.[0] ?? {}),
    [result.columns, result.records],
  );

  // Use explicit chartType if provided. If a raw tool result has records but no
  // column metadata, render as a table so all returned evidence fields remain visible.
  const initialType =
    result.chartType || (columns.length > 0 ? inferChartType(records, effectiveColumns) : 'table');

  const [choice, choose] = useState<string>(
    initialType === 'bar' && chartConfig?.orientation !== 'vertical'
      ? 'horizontalBar'
      : initialType,
  );
  const [theme, setTheme] = useState<Palette>('default');
  const [legend, setLegend] = useState(true);
  const [selection, select] = useState<FilterConfig[]>([]);
  const source = result.dataSource;
  const spec =
    source?.type === 'aggregate' && initialType !== 'number'
      ? analysisSpec(source, choice, theme, legend)
      : undefined;
  const chartType = spec?.type ?? initialType;
  const showChart = chartType !== 'table' && records.length > 0;
  const recordLabel =
    total === 1
      ? t('aurabot.chatbi.record', undefined, '条记录')
      : t('aurabot.chatbi.records', undefined, '条记录');

  // ── Ad-hoc → persisted bridge: save this chart as a dashboard widget ──
  const { dimensions = [], metrics = [] } = result;
  const [saving, setSaving] = useState(false);
  const [savedPid, setSavedPid] = useState<string | null>(null);
  const [savedCode, setSavedCode] = useState<string | null>(null);
  const text = useSmartText();
  const columnLabels: Record<string, string> = {};
  const aggregations: Record<string, string> = {
    count: text({ 'zh-CN': '数量', 'en-US': 'Count' }),
    sum: text({ 'zh-CN': '合计', 'en-US': 'Sum' }),
    avg: text({ 'zh-CN': '平均值', 'en-US': 'Average' }),
    min: text({ 'zh-CN': '最小值', 'en-US': 'Minimum' }),
    max: text({ 'zh-CN': '最大值', 'en-US': 'Maximum' }),
    count_distinct: text({ 'zh-CN': '去重数量', 'en-US': 'Distinct count' }),
  };
  for (const column of effectiveColumns) {
    const metric = (result.metrics || result.dataSource?.metrics || []).find((candidate) =>
      [candidate.alias, candidate.field, `${candidate.field}_${candidate.aggregation}`].includes(
        column,
      ),
    );
    const field = metric?.field || column;
    const fieldLabel = resolveFieldLabel(
      field,
      result.modelCode || result.dataSource?.modelCode || '',
      t,
    );
    const governed = text(result.columnLabels?.[column]);
    columnLabels[column] =
      governed || result.fieldLabels?.[column] ||
      (metric && aggregations[metric.aggregation]
        ? metric.aggregation === 'count' && field === 'pid'
          ? aggregations.count
          : `${fieldLabel} · ${aggregations[metric.aggregation]}`
        : fieldLabel);
  }
  const [reviewOpen, setReviewOpen] = useState(false);
  const manage = usePermission('report.definition.manage');
  const [reportPid, openReport] = useState('');
  const binding = useMemo(
    () => bindAnalysis(result.dataSource, effectiveColumns, result.analysisId),
    [result.dataSource, result.analysisId, effectiveColumns],
  );
  const dataSource = result.dataSource;
  const canReview = dataSource?.type === 'aggregate' && records.length > 0;
  const canSave = !!dataSource && records.length > 0 && !savedPid;

  function resetLinks() {
    setSavedPid(null);
    setSavedCode(null);
    openReport('');
    select([]);
  }
  const names: Record<AnalysisMark, [string, string]> = {
    table: ['表格', 'Table'],
    bar: ['柱状图', 'Columns'],
    horizontalBar: ['条形图', 'Bars'],
    line: ['折线图', 'Line'],
    area: ['面积图', 'Area'],
    pie: ['饼图', 'Pie'],
    donut: ['环图', 'Donut'],
  };
  const themes: Record<Palette, [string, string]> = {
    default: ['经典', 'Classic'],
    macarons: ['清新', 'Pastel'],
    vintage: ['复古', 'Vintage'],
    dark: ['暖色', 'Warm'],
    westeros: ['海洋', 'Ocean'],
  };
  const label = ([zh, en]: [string, string]) => text({ 'zh-CN': zh, 'en-US': en });
  const handleSaveDashboard = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      const title = String(
        interpretation || text({ 'zh-CN': '分析看板', 'en-US': 'Analysis dashboard' }),
      ).slice(0, 200);
      const widgetType = spec ? analysisPresentation(spec).widget : widgetFor(chartType);
      const widgets = [
        {
          id: 'chatbi_chart',
          type: widgetType,
          x: 0,
          y: 0,
          w: 6,
          h: 4,
          title,
          config: {
            title,
            dataSource,
            metricLabels: columnLabels,
            ...(spec ? analysisPresentation(spec).config : {}),
          },
        },
      ];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const dash: any = await dashboardService.create({
        title,
        scope: 'personal',
        widgets,
        sourceAnalysisId: result.analysisId,
      } as any);
      if (!dash?.pid || !dash?.code) throw new Error('Saved dashboard identity is missing');
      setSavedPid(dash.pid);
      setSavedCode(dash.code);
      toast.success(t('aurabot.chatbi.saved_as_dashboard', undefined, '已存为看板'));
    } catch {
      toast.error(t('aurabot.chatbi.save_failed', undefined, '存为看板失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mb-3 flex justify-start">
      <div
        ref={resultViewRef}
        data-testid="chatbi-result-card"
        data-analysis-id={result.analysisId}
        data-model-code={result.modelCode || result.dataSource?.modelCode}
        data-dimensions={(result.dimensions || result.dataSource?.dimensions || []).join(',')}
        data-chart-type={chartType}
        data-row-count={records.length}
        className="w-full max-w-[95%] overflow-hidden rounded-xl border border-indigo-200 bg-white shadow-sm dark:border-indigo-700 dark:bg-gray-800"
      >
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-indigo-100 bg-indigo-50 px-3 py-2 dark:border-indigo-800 dark:bg-indigo-900/20">
          <svg
            className="h-4 w-4 flex-shrink-0 text-indigo-500"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M3 3v18h18" />
            <path d="M7 16l4-8 4 4 4-6" />
          </svg>
          <span className="text-sm font-medium text-indigo-700 dark:text-indigo-300">
            {t('aurabot.chatbi.data_query', undefined, '数据查询')}
          </span>
          {total != null && (
            <span className="ml-auto text-xs text-indigo-400 dark:text-indigo-500">
              {total} {recordLabel}
              {truncated && ` (${t('aurabot.chatbi.truncated', undefined, '已截断')})`}
            </span>
          )}
        </div>

        {/* Interpretation */}
        {result.historyRefreshed && (
          <p className="mb-2 text-xs text-gray-500">
            {text({
              'zh-CN': '已按当前权限重新查询；建议仍关联原分析。',
              'en-US':
                'Data refreshed with current permissions; suggestions remain linked to the original analysis.',
            })}
          </p>
        )}
        {interpretation && (
          <div className="border-b border-gray-100 px-3 py-2 text-sm text-gray-600 dark:border-gray-700 dark:text-gray-300">
            {interpretation}
          </div>
        )}

        {spec && records.length > 0 && availableMarks(spec.dataSource).length > 1 && (
          <fieldset
            disabled={saving || reviewOpen}
            className="flex flex-wrap items-center gap-2 px-3 pt-2 text-xs"
          >
            <select
              className="rounded border bg-transparent p-1"
              data-testid="analysis-mark"
              aria-label={label(['图形', 'Chart'])}
              value={analysisPresentation(spec).mark}
              onChange={(e) => {
                resetLinks();
                choose(e.target.value);
              }}
            >
              {availableMarks(spec.dataSource).map((m) => (
                <option key={m} value={m}>
                  {label(names[m])}
                </option>
              ))}
            </select>
            {showChart && (
              <>
                <span className="flex gap-0.5" aria-hidden>
                  {palettes[theme].slice(0, 3).map((color) => (
                    <span
                      key={color}
                      className="size-2 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </span>
                <select
                  className="rounded border bg-transparent p-1"
                  data-testid="analysis-theme"
                  aria-label={label(['配色', 'Palette'])}
                  value={theme}
                  onChange={(e) => {
                    resetLinks();
                    setTheme(paletteFor(e.target.value));
                  }}
                >
                  {(Object.keys(themes) as Palette[]).map((k) => (
                    <option key={k} value={k}>
                      {label(themes[k])}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    data-testid="analysis-legend"
                    checked={legend}
                    onChange={(e) => {
                      resetLinks();
                      setLegend(e.target.checked);
                    }}
                  />
                  {label(['图例', 'Legend'])}
                </label>
              </>
            )}
          </fieldset>
        )}
        {/* Chart or Table */}
        <div data-testid="chatbi-chart-area" className="bg-white p-3 dark:bg-gray-800">
          {showChart ? (
            <ChatBiChart
              spec={spec}
              select={select}
              chartType={chartType}
              records={records}
              columns={effectiveColumns}
              dimensions={spec?.dataSource.dimensions ?? dimensions}
              metrics={spec?.dataSource.metrics ?? metrics}
              chartConfig={chartConfig}
              labels={columnLabels}
            />
          ) : (
            <DataTable
              records={records}
              columns={effectiveColumns}
              labels={columnLabels}
              modelCode={result.modelCode || result.dataSource?.modelCode}
            />
          )}
        </div>

        {result.analysisId && dataSource?.type === 'aggregate' && (
          <AnalyticsSuggestions analysisId={result.analysisId} query={dataSource} />
        )}
        {selection.length > 0 && (
          <div className="px-3 pb-2">
            <button className="text-xs underline" onClick={() => select([])}>
              {label(['清除临时选中', 'Clear temporary selection'])} ×
            </button>
            <DataTable
              records={records.filter((row) =>
                selection.every((f) => String(row[f.field]) === String(f.value)),
              )}
              columns={effectiveColumns}
              labels={columnLabels}
              modelCode={result.modelCode}
            />
          </div>
        )}
        {/* Actions: ad-hoc → persisted bridge (save this chart as a dashboard widget) */}
        {(canSave || savedPid || canReview) && (
          <div className="flex items-center justify-end gap-2 border-t border-gray-100 px-3 py-1.5 dark:border-gray-700">
            {reportPid && (
              <a
                data-testid="chatbi-saved-report"
                className="text-xs text-indigo-600 underline"
                href={'/report-designer/' + encodeURIComponent(reportPid)}
              >
                {text({ zh: '编辑报表', en: 'Edit report' })}
              </a>
            )}
            {canReview && (
              <button
                data-testid={manage && binding ? 'chatbi-save-report' : 'chatbi-review-analysis'}
                onClick={() => setReviewOpen(true)}
                disabled={narrativePending}
                className="rounded-md px-2 py-1 text-xs text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
              >
                {manage && binding
                  ? text({ zh: '生成报表', en: 'Create report' })
                  : text({ 'zh-CN': '核对分析', 'en-US': 'Review analysis' })}
              </button>
            )}
            {savedPid ? (
              <a
                data-testid="chatbi-saved-dashboard"
                href={`/dashboards/view/${encodeURIComponent(savedCode!)}`}
                className="text-xs font-medium text-green-600 underline dark:text-green-400"
              >
                {t('aurabot.chatbi.saved_as_dashboard', undefined, '已存为看板')} ✓
              </a>
            ) : (
              <button
                data-testid="chatbi-save-dashboard"
                onClick={handleSaveDashboard}
                disabled={saving}
                className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-indigo-600 transition-colors hover:bg-indigo-50 disabled:opacity-50 dark:text-indigo-400 dark:hover:bg-indigo-900/20"
              >
                <svg
                  className="h-3 w-3"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <rect x="3" y="3" width="7" height="7" />
                  <rect x="14" y="3" width="7" height="7" />
                  <rect x="14" y="14" width="7" height="7" />
                  <rect x="3" y="14" width="7" height="7" />
                </svg>
                {saving
                  ? t('aurabot.chatbi.saving', undefined, '保存中…')
                  : t('aurabot.chatbi.save_as_dashboard', undefined, '存为看板')}
              </button>
            )}
          </div>
        )}

        {/* SQL toggle */}
        {sql && (
          <div className="border-t border-gray-100 dark:border-gray-700">
            <button
              onClick={() => setShowSql(!showSql)}
              className="flex w-full items-center gap-1.5 px-3 py-1.5 text-xs text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-300"
            >
              <svg
                className="h-3 w-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <polyline points={showSql ? '18 15 12 9 6 15' : '6 9 12 15 18 9'} />
              </svg>
              {showSql ? 'Hide SQL' : 'Show SQL'}
            </button>
            {showSql && (
              <pre className="overflow-x-auto px-3 pb-2 text-xs whitespace-pre-wrap text-gray-500 dark:text-gray-400">
                {sql}
              </pre>
            )}
          </div>
        )}
      </div>
      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
          data-testid="analysis-report-review"
          onEscapeKeyDown={(event) => event.stopPropagation()}
        >
          <DialogHeader>
            <DialogTitle>
              {manage && binding
                ? text({ zh: '生成报表', en: 'Create report' })
                : text({ zh: '核对分析', en: 'Review analysis' })}
            </DialogTitle>
            <DialogDescription>
              {manage && binding
                ? text({
                    zh: '保存查询条件和指标，重新运行时读取最新授权数据。',
                    en: 'Keep the query and read authorized data on each run.',
                  })
                : text({
                    zh: '当前结果仅支持核对，请检查字段绑定及报表管理权限。',
                    en: 'Review only. Check field bindings and report permissions.',
                  })}
            </DialogDescription>
          </DialogHeader>
          {manage && binding ? (
            <Suspense fallback={<p>{text({ zh: '加载中…', en: 'Loading…' })}</p>}>
              <AnalysisReport
                key={JSON.stringify(binding)}
                binding={binding}
                labels={columnLabels}
                chart={spec ?? analysisSpec(binding.query as ChartDataSource, 'table')}
                initialTitle={interpretation || text({ zh: '问数分析', en: 'Analysis' })}
                narrative={narrativeWithoutTables(reportNarrative || interpretation || '')}
                done={(pid) => {
                  openReport(pid);
                  setReviewOpen(false);
                }}
              />
            </Suspense>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {effectiveColumns.map((field) => (
                  <span key={field} className="rounded border px-2 py-1 text-sm">
                    {columnLabels[field]}
                  </span>
                ))}
              </div>
              <p className="text-sm break-words whitespace-pre-wrap">
                {narrativeWithoutTables(reportNarrative || interpretation || '')}
              </p>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default ChatBiResultCard;
