/**
 * SharedChartFactory — unified chart component registry.
 *
 * Single source of truth for all chart type → component mappings.
 * Used by both DSL ChartBlockRenderer and Dashboard WidgetRenderer.
 * Lazy charts and synchronous first-screen widgets share one registry.
 */

import React from 'react';
// Only contributed charts need the plugin kernel and schema validator.
const LazyContributedComponent = React.lazy(() =>
  import('~/framework/extensions/contributed-components').then(module => ({
    default: module.LazyContributedComponent,
  })),
);

type ChartComponent = React.ComponentType<any> | React.LazyExoticComponent<React.ComponentType<any>>;

const MyProcessWidget = (props: Record<string, unknown>) =>
  React.createElement(LazyContributedComponent, { contributionId: 'workflow-my-process-widget', ...props });
const ProcessStatsWidget = (props: Record<string, unknown>) =>
  React.createElement(LazyContributedComponent, { contributionId: 'workflow-process-stats-widget', ...props });
const PipelineWidget = (props: Record<string, unknown>) =>
  React.createElement(LazyContributedComponent, { contributionId: 'sales-pipeline-widget', ...props });
const LeadsWidget = (props: Record<string, unknown>) =>
  React.createElement(LazyContributedComponent, { contributionId: 'sales-leads-widget', ...props });
const ActivitiesWidget = (props: Record<string, unknown>) =>
  React.createElement(LazyContributedComponent, { contributionId: 'sales-activities-widget', ...props });

const CHART_REGISTRY = new Map<string, ChartComponent>();
const REGISTRY_LISTENERS = new Set<() => void>();
let registrationVersion = 0;

// Register all 23 chart types (lazy imports with named export resolution)
function reg(type: string, loader: () => Promise<{ default: React.ComponentType<any> }>) {
  CHART_REGISTRY.set(type, React.lazy(loader));
}

/**
 * Registers a plugin-owned widget under a chart/widget type. Plugins own
 * their workbench widgets; the framework factory must not import them
 * (2026-11-14 boundary cleanup). Same wrapping semantics as the built-ins.
 * Notifies subscribers: a plugin's entry module can be evaluated after a
 * surface has already rendered its type as unknown (plugin boot is async).
 */
export function registerChartComponent(
  type: string,
  component: React.ComponentType<any>,
  options?: { synchronous?: boolean },
) {
  // Opt in only for components whose render path cannot suspend. Replacing
  // the registration restores the default lazy boundary automatically.
  if (options?.synchronous) CHART_REGISTRY.set(type, component);
  else regSync(type, component);
  registrationVersion += 1;
  REGISTRY_LISTENERS.forEach((listener) => listener());
}

/**
 * Changes each time a plugin registers a component. Read it with
 * useSyncExternalStore together with subscribeChartRegistry to render again
 * when a type arrives after the first lookup.
 */
export function getChartRegistryVersion(): number {
  return registrationVersion;
}

/**
 * Subscribe to plugin registrations. Returns the unsubscribe function.
 */
export function subscribeChartRegistry(listener: () => void): () => void {
  REGISTRY_LISTENERS.add(listener);
  return () => {
    REGISTRY_LISTENERS.delete(listener);
  };
}

function regSync(type: string, component: React.ComponentType<any>) {
  CHART_REGISTRY.set(
    type,
    React.lazy(async () => ({
      default: component,
    })),
  );
}

reg('bar', () =>
  import('~/framework/smart/components/charts/SmartBarChart').then((m) => ({ default: m.SmartBarChart })),
);
reg('line', () =>
  import('~/framework/smart/components/charts/SmartLineChart').then((m) => ({ default: m.SmartLineChart })),
);
reg('pie', () =>
  import('~/framework/smart/components/charts/SmartPieChart').then((m) => ({ default: m.SmartPieChart })),
);
reg('area', () =>
  import('~/framework/smart/components/charts/SmartAreaChart').then((m) => ({ default: m.SmartAreaChart })),
);
reg('radar', () =>
  import('~/framework/smart/components/charts/SmartRadarChart').then((m) => ({ default: m.SmartRadarChart })),
);
reg('scatter', () =>
  import('~/framework/smart/components/charts/SmartScatterChart').then((m) => ({
    default: m.SmartScatterChart,
  })),
);
reg('funnel', () =>
  import('~/framework/smart/components/charts/SmartFunnelChart').then((m) => ({
    default: m.SmartFunnelChart,
  })),
);
reg('gauge', () =>
  import('~/framework/smart/components/charts/SmartGaugeChart').then((m) => ({ default: m.SmartGaugeChart })),
);
reg('heatmap', () =>
  import('~/framework/smart/components/charts/SmartHeatmapChart').then((m) => ({
    default: m.SmartHeatmapChart,
  })),
);
reg('treemap', () =>
  import('~/framework/smart/components/charts/SmartTreemapChart').then((m) => ({
    default: m.SmartTreemapChart,
  })),
);
reg('map', () =>
  import('~/framework/smart/components/charts/SmartMapChart').then((m) => ({ default: m.SmartMapChart })),
);
reg('spc', () =>
  import('~/framework/smart/components/charts/SmartSPCChart').then((m) => ({ default: m.SmartSPCChart })),
);
reg('pareto', () =>
  import('~/framework/smart/components/charts/SmartParetoChart').then((m) => ({
    default: m.SmartParetoChart,
  })),
);
reg('gantt', () =>
  import('~/framework/smart/components/charts/SmartGanttChart').then((m) => ({ default: m.SmartGanttChart })),
);
reg('waterfall', () =>
  import('~/framework/smart/components/charts/SmartWaterfallChart').then((m) => ({
    default: m.SmartWaterfallChart,
  })),
);
reg('filter-bar', () =>
  import('~/framework/smart/components/charts/SmartFilterBar').then((m) => ({
    default: m.SmartFilterBar,
  })),
);
reg('table', () =>
  import('~/framework/smart/components/charts/SmartTableChart').then((m) => ({ default: m.SmartTableChart })),
);
reg('number-card', () =>
  import('~/framework/smart/components/charts/SmartNumberCard').then((m) => ({ default: m.SmartNumberCard })),
);
reg('progress', () =>
  import('~/framework/smart/components/charts/SmartProgress').then((m) => ({ default: m.SmartProgress })),
);
reg('leaderboard', () =>
  import('~/framework/smart/components/charts/SmartLeaderboard').then((m) => ({
    default: m.SmartLeaderboard,
  })),
);
reg('rich-text', () =>
  import('~/framework/smart/components/charts/SmartRichText').then((m) => ({ default: m.SmartRichText })),
);
reg('image', () =>
  import('~/framework/smart/components/charts/SmartImage').then((m) => ({ default: m.SmartImage })),
);
reg('iframe', () =>
  import('~/framework/smart/components/charts/SmartIframe').then((m) => ({ default: m.SmartIframe })),
);
reg('countdown', () =>
  import('~/framework/smart/components/charts/SmartCountdown').then((m) => ({ default: m.SmartCountdown })),
);
reg('calendar', () =>
  import('~/framework/smart/components/charts/SmartCalendar').then((m) => ({ default: m.SmartCalendar })),
);
reg('wordcloud', () =>
  import('~/framework/smart/components/charts/SmartWordCloudChart').then((m) => ({
    default: m.SmartWordCloudChart,
  })),
);
reg('combo', () =>
  import('~/framework/smart/components/charts/SmartComboChart').then((m) => ({
    default: m.SmartComboChart,
  })),
);
reg('nps', () =>
  import('~/framework/smart/components/charts/SmartNpsChart').then((m) => ({
    default: m.SmartNpsChart,
  })),
);
reg('gallery', () =>
  import('~/framework/smart/components/charts/SmartGallery').then((m) => ({
    default: m.SmartGallery,
  })),
);
reg('kanban', () =>
  import('~/framework/smart/components/charts/SmartKanban').then((m) => ({
    default: m.SmartKanban,
  })),
);

// Workbench widgets
regSync('my-process', MyProcessWidget);
regSync('process-stats', ProcessStatsWidget);
regSync('pipeline', PipelineWidget);
regSync('leads', LeadsWidget);
regSync('activities', ActivitiesWidget);

/**
 * Get a lazy-loaded chart component by type.
 * Returns null if type is not registered.
 */
export function getChartComponent(chartType: string): ChartComponent | null {
  return CHART_REGISTRY.get(chartType) ?? null;
}

/**
 * Get all supported chart type names.
 */
export function getSupportedChartTypes(): string[] {
  return [...CHART_REGISTRY.keys()];
}

/**
 * Check if a chart type is registered.
 */
export function isValidChartType(type: string): boolean {
  return CHART_REGISTRY.has(type);
}

/**
 * Normalize chart type from Dashboard widget format to registry key.
 * 'smart-bar-chart' → 'bar'
 * 'smart-number-card' → 'number-card'
 * 'smart-progress' → 'progress'
 * 'bar' → 'bar' (no-op for DSL format)
 */
export function normalizeChartType(type: string): string {
  let normalized = type;
  if (normalized.startsWith('smart-')) {
    normalized = normalized.slice(6); // Remove 'smart-'
  }
  if (normalized.endsWith('-chart')) {
    normalized = normalized.slice(0, -6); // Remove '-chart'
  }
  return normalized;
}
