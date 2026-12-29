import { hasAggregateModel } from '../../utils/aggregateModel';
/**
 * SmartPieChart Component
 *
 * A pie/donut chart component using ECharts.
 * Supports ring (donut) mode and interactive drill-down/linkage.
 */

import React, { useMemo, useCallback } from 'react';
import ReactECharts from './EChartsHost';
import type { EChartsOption } from 'echarts';
import { useChartData } from '~/framework/smart/hooks/useChartData';
import type {
  ChartDataSource,
  DrillDownConfig,
  LinkageConfig,
  FilterConfig,
} from '~/framework/smart/types/chart';
import { cn } from '~/utils/cn';
import { ChartEmptyState } from './ChartEmptyState';
import { dimensionLabel } from '~/framework/smart/utils/chartLabels';
import { enrichDrillDownFilters } from '~/framework/smart/utils/drillDownFilters';
import { hasIncompleteChartFilters } from '~/framework/smart/utils/chartFilterState';
import { useSmartText } from '~/utils/i18n';

/**
 * Props for SmartPieChart component
 */
export interface SmartPieChartProps {
  /** Chart title */
  title?: string;
  /** Data source configuration */
  dataSource: ChartDataSource;
  /** Enable donut/ring mode */
  ring?: boolean;
  /** Inner radius for ring mode (percentage or pixels) */
  innerRadius?: string | number;
  /** Outer radius (percentage or pixels) */
  outerRadius?: string | number;
  /** Show percentage labels */
  showLabel?: boolean;
  /** Label position */
  labelPosition?: 'inside' | 'outside';
  /** Enable rose (nightingale) chart mode */
  roseType?: boolean | 'radius' | 'area';
  /** Drill-down configuration */
  drillDown?: DrillDownConfig;
  /** Linkage configuration */
  linkage?: LinkageConfig;
  /** Callback when drill-down is triggered */
  onDrillDown?: (filters: FilterConfig[]) => void;
  /** Callback when linkage filter is emitted */
  onLinkageEmit?: (filters: FilterConfig[]) => void;
  /** Linkage filters from other charts */
  linkageFilters?: FilterConfig[];
  /** Auto-refresh interval in milliseconds (0 = disabled) */
  refreshInterval?: number;
  /** Custom CSS class */
  className?: string;
  /** Custom inline styles */
  style?: React.CSSProperties;
  /** Custom ECharts options to merge */
  chartOptions?: Partial<EChartsOption>;
}

/**
 * SmartPieChart - A pie/donut chart component with ECharts
 *
 * @example
 * // Basic pie chart
 * <SmartPieChart
 *   title="Orders by Status"
 *   dataSource={{
 *     type: 'aggregate',
 *     modelCode: 'order',
 *     dimensions: ['status'],
 *     metrics: [{ field: 'id', aggregation: 'count', alias: 'count' }],
 *   }}
 * />
 *
 * @example
 * // Donut chart with labels
 * <SmartPieChart
 *   title="Revenue by Category"
 *   dataSource={{
 *     type: 'aggregate',
 *     modelCode: 'product',
 *     dimensions: ['category'],
 *     metrics: [{ field: 'revenue', aggregation: 'sum', alias: 'revenue' }],
 *   }}
 *   ring
 *   showLabel
 *   labelPosition="outside"
 * />
 */
/**
 * Check if data source is configured enough to fetch data
 */
function isDataSourceConfigured(dataSource: ChartDataSource): boolean {
  if (!dataSource) return false;
  switch (dataSource.type) {
    case 'aggregate':
      return hasAggregateModel(dataSource) && !!dataSource.metrics?.length;
    case 'namedQuery':
      return !!dataSource.queryCode;
    case 'static':
      return true;
    default:
      return false;
  }
}

export const SmartPieChart: React.FC<SmartPieChartProps> = ({
  title,
  dataSource,
  ring = false,
  innerRadius = '50%',
  outerRadius = '70%',
  showLabel = true,
  labelPosition = 'outside',
  roseType = false,
  drillDown,
  linkage,
  onDrillDown,
  onLinkageEmit,
  linkageFilters,
  refreshInterval,
  className,
  style,
  chartOptions,
}) => {
  const text = useSmartText();
  const isConfigured = isDataSourceConfigured(dataSource);
  const incompleteFilters =
    ['aggregate', 'namedQuery'].includes(dataSource.type) &&
    hasIncompleteChartFilters(dataSource.filters);

  const { data, loading, error } = useChartData({
    dataSource,
    linkageFilters: linkage?.receiveFilter ? linkageFilters : undefined,
    refreshInterval,
    enabled: isConfigured,
  });
  const isEmpty = !loading && !error && !data?.rows?.length;

  /**
   * Handle chart click events for drill-down and linkage
   */
  const handleChartClick = useCallback(
    (params: { name?: string; data?: { name?: string; value?: number }; dataIndex?: number }) => {
      if (!data?.meta?.dimensions?.length) return;

      const dimension = data.meta.dimensions[0];
      const clickedRow = params.dataIndex == null ? undefined : data.rows[params.dataIndex];
      const clickedValue = clickedRow?.[dimension] ?? params.name ?? params.data?.name;

      if (!clickedValue) return;

      const filter: FilterConfig = {
        field: dimension,
        operator: 'eq',
        value: clickedValue,
      };

      // Handle drill-down
      if (drillDown?.enabled && onDrillDown) {
        const row =
          clickedRow ?? data.rows.find((candidate) => candidate[dimension] === clickedValue);
        onDrillDown(enrichDrillDownFilters(filter, row, drillDown));
      }

      // Handle linkage
      if (linkage?.enabled && linkage?.emitFilter && onLinkageEmit) {
        onLinkageEmit([filter]);
      }
    },
    [data, drillDown, linkage, onDrillDown, onLinkageEmit],
  );

  /**
   * Build ECharts options from data
   */
  const options: EChartsOption = useMemo(() => {
    if (!data?.rows?.length) {
      return {
        title: title ? { text: title, left: 'center', textStyle: { fontSize: 14 } } : undefined,
        series: [
          {
            type: 'pie',
            data: [],
          },
        ],
      };
    }

    const dimensions = data.meta?.dimensions || [];
    const metrics = data.meta?.metrics || [];
    const dimensionKey = dimensions[0];
    const metricKey = metrics[0];

    // Build pie data: { name, value } pairs
    const pieData = data.rows.map((row) => ({
      name: dimensionLabel(data.meta, dimensionKey, row[dimensionKey]),
      value: Number(row[metricKey]) || 0,
    }));

    // Calculate rose type value
    const roseTypeValue = roseType === true ? 'radius' : roseType || undefined;

    const centerTotal = ring && !roseType && innerRadius === '50%' &&
      dataSource.type === 'aggregate' && dataSource.metrics?.length === 1 &&
      dataSource.metrics[0].aggregation === 'sum' &&
      data.rows.every(row => row[metricKey] != null && Number.isFinite(Number(row[metricKey])) && Number(row[metricKey]) >= 0)
      ? pieData.reduce((sum, item) => sum + item.value, 0) : undefined;
    const totalLabel = centerTotal?.toLocaleString('en-US', {maximumFractionDigits: 6});
    const baseOptions: EChartsOption = {
      ...(totalLabel && totalLabel.length <= 10 ? {graphic: {
        type: 'text' as const, left:'center', top:'middle', silent:true,
        style:{text:'Σ  ' + totalLabel, fill:'#617395',fontSize: totalLabel.length > 7 ? 14 : 17,fontWeight:600}
      }} : {}),
      title: title
        ? {
            text: title,
            left: 'center',
            textStyle: { fontSize: 14, fontWeight: 500 },
          }
        : undefined,
      tooltip: {
        trigger: 'item',
        formatter: '{b}: {c} ({d}%)',
      },
      legend: {
        orient: 'horizontal',
        bottom: 0,
        // Small distributions should expose every category, even in a narrow
        // designer canvas. Keep paging for larger catalogs to bound legend height.
        type: pieData.length <= 6 ? 'plain' : 'scroll',
        left: 'center',
        width: '90%',
        icon: 'circle',
        itemHeight: 9,
        itemWidth: 9,
        itemGap: 10,
        textStyle: { fontSize: 11 },
        tooltip: { show: true },
      },
      series: [
        {
          name: title || 'Data',
          type: 'pie',
          radius: ring ? [innerRadius, outerRadius] : outerRadius,
          center: ['50%', '50%'],
          roseType: roseTypeValue,
          data: pieData,
          ...(ring && !roseType && pieData.length <= 12 ? {padAngle: 1.5, itemStyle: {borderRadius: 5}} : {}),
          label: {
            show: showLabel,
            position: labelPosition,
            formatter: labelPosition === 'inside' ? '{d}%' : '{b}: {d}%',
          },
          labelLine: {
            show: showLabel && labelPosition === 'outside',
          },
          emphasis: {
            itemStyle: {
              shadowBlur: 10,
              shadowOffsetX: 0,
              shadowColor: 'rgba(0, 0, 0, 0.5)',
            },
          },
          animationType: 'scale',
          animationEasing: 'elasticOut',
        },
      ],
    };

    // Merge with custom options
    return chartOptions ? { ...baseOptions, ...chartOptions } : baseOptions;
  }, [
    data,
    dataSource,
    title,
    ring,
    innerRadius,
    outerRadius,
    showLabel,
    labelPosition,
    roseType,
    chartOptions,
  ]);

  /**
   * ECharts event handlers
   */
  const onEvents = useMemo(
    () => ({
      click: handleChartClick,
    }),
    [handleChartClick],
  );

  // Not configured state
  if (!isConfigured) {
    return (
      <div
        className={cn(
          'flex items-center justify-center rounded-lg border border-dashed border-gray-300 bg-white p-4',
          className,
        )}
        style={{ minHeight: 0, ...style }}
      >
        <div className="text-center">
          <div className="mb-3 text-4xl text-gray-400">🥧</div>
          <div className="font-medium text-gray-500">{title || '饼图'}</div>
          <div className="mt-1 text-sm text-gray-400">请在右侧配置数据源</div>
        </div>
      </div>
    );
  }

  if (incompleteFilters) {
    return (
      <div
        className={cn(
          'flex items-center justify-center rounded-lg border border-dashed border-gray-300 bg-white p-4',
          className,
        )}
        style={style}
        role="status"
        data-testid="chart-filter-draft"
      >
        <p className="text-center text-sm text-gray-500">
          {text({ zh: '请补全筛选条件后预览', en: 'Complete the filter conditions to preview' })}
        </p>
      </div>
    );
  }

  // Loading state
  if (loading) {
    return (
      <div
        className={cn(
          'flex items-center justify-center rounded-lg border border-gray-200 bg-white p-4',
          className,
        )}
        style={{ minHeight: 0, ...style }}
      >
        <div className="flex flex-col items-center gap-2">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />
          <span className="text-sm text-gray-500">Loading...</span>
        </div>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div
        className={cn(
          'flex items-center justify-center rounded-lg border border-red-200 bg-white p-4',
          className,
        )}
        style={{ minHeight: 0, ...style }}
        role="alert"
      >
        <div className="text-center">
          <div className="mb-2 text-lg text-red-500">Failed to load chart</div>
          <div className="text-sm text-gray-500">{error.message}</div>
        </div>
      </div>
    );
  }

  if (isEmpty) {
    return (
      <ChartEmptyState
        title={title || 'No distribution data yet'}
        description="Breakdown slices will appear after the first grouped records arrive."
        variant="pie"
        className={className}
      />
    );
  }

  return (
    <div className={cn('rounded-lg border border-gray-200 bg-white p-4', className)} style={style} role={title ? 'img' : undefined} aria-label={title}>
      <ReactECharts
        option={options}
        style={{ height: '100%', minHeight: 0 }}
        onEvents={onEvents}
        notMerge
      />
    </div>
  );
};

export default SmartPieChart;
