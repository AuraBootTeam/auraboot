/**
 * Dashboard Designer Types
 */

import type { EnhancedGridCellConfig } from '~/framework/smart/types/dashboard';
import type { DrillDownConfig } from '~/framework/smart/types/chart';
import type {
  PropertySchema as SharedPropertySchema,
  ValidationResult as SharedValidationResult,
  ValidationError as SharedValidationError,
} from '~/shared/designer';
import type { LocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';

/**
 * Dashboard scope
 */
export type DashboardScope = 'personal' | 'team' | 'global';

/**
 * Dashboard status
 */
export type DashboardStatus = 'draft' | 'published';

export type DashboardText = string | LocalizedText;

/**
 * Widget type
 */
export type WidgetType =
  | 'smart-exploration'
  | 'smart-filter-bar'
  | 'smart-number-card'
  | 'smart-bar-chart'
  | 'smart-line-chart'
  | 'smart-pie-chart'
  | 'smart-area-chart'
  | 'smart-funnel-chart'
  | 'smart-scatter-chart'
  | 'smart-radar-chart'
  | 'smart-table-chart'
  | 'smart-gauge-chart'
  | 'smart-progress'
  | 'smart-heatmap-chart'
  | 'smart-treemap-chart'
  | 'smart-map-chart'
  | 'smart-rich-text'
  | 'smart-image'
  | 'smart-iframe'
  | 'smart-countdown'
  | 'smart-leaderboard'
  | 'smart-pareto-chart'
  | 'smart-spc-chart'
  | 'smart-gantt-chart'
  | 'smart-waterfall-chart'
  | 'smart-calendar'
  // New widgets
  | 'smart-gallery'
  | 'smart-kanban'
  | 'smart-wordcloud-chart'
  | 'smart-combo-chart'
  | 'smart-nps-chart'
  // Workbench widgets
  | 'smart-inbox'
  | 'smart-recent'
  | 'smart-shortcuts'
  | 'smart-stats-row'
  | 'smart-calendar'
  | 'smart-announcement'
  | 'smart-quick-note'
  | 'smart-stats-card';

/**
 * Data source type for widgets
 */
export type DataSourceType = 'aggregate' | 'namedQuery' | 'static';

/**
 * Metric aggregation type
 */
export type AggregationType = 'count' | 'sum' | 'avg' | 'min' | 'max';

/**
 * Metric configuration
 */
export interface MetricConfig {
  field: string;
  /** The semantic compiler owns aggregation when this is none. */
  aggregation: AggregationType | 'none';
  alias?: string;
}

/**
 * Filter configuration
 */
export interface FilterConfig {
  field: string;
  operator: string;
  value: unknown;
}

/**
 * Data source configuration
 */
export interface DataSourceConfig {
  type: DataSourceType;
  // For aggregate type
  modelCode?: string;
  dimensions?: string[];
  metrics?: MetricConfig[];
  filters?: FilterConfig[];
  // For namedQuery type
  queryCode?: string;
  parameters?: Record<string, unknown>;
  // For static type (inline data, no API fetch)
  staticData?: Record<string, unknown>[];
  /**
   * When set, routes the aggregate request through SemanticQueryService
   * (backend PR #377). Metric codes may be bare or qualified as
   * `<semanticModelCode>.<metric_code>`. Leave blank for the raw SQL path.
   */
  semanticModelCode?: string;
  timeRange?: import('~/framework/smart/types/chart').SemanticTimeRange;
  orderBy?: { field: string; direction: string }[];
  limit?: number;
}

/**
 * Linkage configuration for chart interaction
 */
export interface LinkageConfig {
  /** Whether linkage is enabled */
  enabled?: boolean;
  /** Linkage group ID - widgets in the same group can communicate */
  groupId?: string;
  /** Whether this widget receives filters from other widgets */
  receiveFilter?: boolean;
  /** Whether this widget emits filters when clicked */
  emitFilter?: boolean;
  /** Field to use for emitting filter (dimension field) */
  emitField?: string;
}

/**
 * Style settings for chart visualization
 */
export interface StyleSettings {
  colorTheme?: string;
  showTitle?: boolean;
  showLegend?: boolean;
  legendPosition?: 'top' | 'bottom' | 'left' | 'right';
  showLabel?: boolean;
  labelPosition?: 'inside' | 'outside' | 'top' | 'left' | 'right';
  borderRadius?: number;
  backgroundColor?: string;
}

/**
 * Widget configuration
 */
export interface WidgetConfig {
  title: DashboardText;
  dataSource?: DataSourceConfig;
  visualization?: Record<string, unknown>;
  /** Native chart option overrides, merged with authored appearance. */
  chartOptions?: Record<string, unknown>;
  /** Legacy chart presentation flags, overridden by visualization when supplied. */
  ring?: boolean;
  showLabel?: boolean;
  style?: StyleSettings;
  linkage?: LinkageConfig;
  /** Filter bar field definitions (smart-filter-bar only) */
  filterFields?: unknown;
  drillDown?: DrillDownConfig;
  refreshInterval?: number;
  /**
   * Optional model-table shorthand. When the widget config supplies
   * `modelCode` (and table-style columns below) instead of an explicit
   * dataSource, chart components like SmartTableChart fetch the latest rows
   * from the dynamic-list API.
   */
  modelCode?: string;
  /** Optional widget-level table config (column order, labels, alignment). */
  table?: Record<string, unknown>;
  /** Optional record filters for model-table widgets. */
  filters?: FilterConfig[];
  /** Optional default sort applied by model-table widgets. */
  defaultSort?: { field: string; order: 'asc' | 'desc' };
  /** Model-table paging and presentation options. */
  pageSize?: number;
  showPagination?: boolean;
  sortable?: boolean;
  striped?: boolean;
  /** Localized guidance for an empty table data source. */
  emptyMessage?: DashboardText;
  /**
   * Multi-KPI configuration for `smart-number-card`. Each entry binds one column from
   * the data source row to a labelled tile; `label` carries the human-readable eyebrow
   * (string or LocalizedText) so the card never falls back to the raw query field code.
   */
  cards?: Array<Record<string, unknown>>;
  /** Pick a specific column for a single-value number card (vs. the first metric). */
  metricField?: string;
  /** Number-card value formatting / presentation passthrough. */
  format?: 'number' | 'currency' | 'percent';
  precision?: number;
  currency?: string;
  prefix?: string;
  suffix?: string;
  color?: string;
  icon?: string;
  /** Single-card eyebrow override (string or LocalizedText). */
  label?: DashboardText;
  trend?: Record<string, unknown>;
  /** Allow the current user to replace and reorder authored shortcut defaults. */
  personalizable?: boolean;
}

/**
 * Dashboard widget
 */
export interface Widget extends EnhancedGridCellConfig {
  id: string;
  type: WidgetType;
  config: WidgetConfig;
}

/**
 * Layout configuration
 */
export interface LayoutConfig {
  screen?: import('../screen/deck').Deck;
  columns: 12 | 24;
  rowHeight: number;
  gap: number;
  compactType?: 'vertical' | 'horizontal' | null;
}

/**
 * Dashboard definition
 */
export interface Dashboard {
  id?: string;
  pid?: string;
  tenantId?: number;
  code?: string;
  title: string;
  description?: string;
  scope: DashboardScope;
  ownerId?: string;
  teamId?: string;
  layoutConfig: LayoutConfig;
  widgets: Widget[];
  status: DashboardStatus;
  isDefault?: boolean;
  sortOrder?: number;
  /** Owning folder (dashboard module) PID; null = unassigned. */
  modulePid?: string | null;
  extension?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;
}

/**
 * Dashboard create request
 */
export interface DashboardCreateRequest {
  code?: string;
  title: string;
  description?: string;
  scope?: DashboardScope;
  teamId?: string;
  layoutConfig?: LayoutConfig;
  widgets?: Widget[];
  isDefault?: boolean;
  sortOrder?: number;
  /** Owning folder (dashboard module) PID; null = unassigned. */
  modulePid?: string | null;
  extension?: Record<string, unknown>;
}

/**
 * Dashboard update request
 */
export interface DashboardUpdateRequest {
  title?: string;
  description?: string;
  scope?: DashboardScope;
  teamId?: string;
  layoutConfig?: LayoutConfig;
  widgets?: Widget[];
  isDefault?: boolean;
  sortOrder?: number;
  /** Owning folder (dashboard module) PID; null = unassigned. */
  modulePid?: string | null;
  extension?: Record<string, unknown>;
}

/**
 * Dashboard query request
 */
export interface DashboardQueryRequest {
  title?: string;
  scope?: DashboardScope;
  status?: DashboardStatus;
  pageNum?: number;
  pageSize?: number;
}

export type WidgetTier = 'oss' | 'enterprise';

/**
 * Widget definition for registry
 */
export interface WidgetDefinition {
  type: WidgetType;
  /** OSS 基础能力或 Enterprise 高级能力。缺省由 resolveWidgetTier 推断。 */
  tier?: WidgetTier;
  label: DashboardText;
  icon: string;
  category: string;
  categoryLabel?: DashboardText;
  description?: DashboardText;
  defaultConfig: Partial<WidgetConfig>;
  defaultSize: {
    w: number;
    h: number;
    minW?: number;
    minH?: number;
    maxW?: number;
    maxH?: number;
  };
  configSchema?: PropertySchema[];
}

/**
 * Property schema for widget configuration.
 * Dashboard metadata accepts plain legacy strings and locale maps.
 */
export type PropertySchema = SharedPropertySchema<DashboardText>;

/**
 * Validation result
 */
export type ValidationResult = SharedValidationResult;

/**
 * Validation error (widgetId is an alias for elementId)
 */
export interface ValidationError extends SharedValidationError {
  widgetId?: string;
}
