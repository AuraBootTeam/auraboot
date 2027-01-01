import type { CardRowSelection } from '../runtime/expression/row-selection';
import type { AuthoritativeSourceConfig } from './source-state';
export type {
  AuthoritativeSourceConfig,
  SourceStateField,
  SourceStateIndicator,
  SourceStateTone,
} from './source-state';
import type { RowProjection } from '../runtime/expression/row-projection';
import type { WorkspaceCellPresentation } from '../runtime/renderers/WorkspaceCells';
import type { CrossFieldRule, RuleOverride } from '../validation/crossFieldRuleTypes';
/**
 * 统一 DSL Schema 类型定义
 * 基于 final.v1.0 DSL 结构
 */

import type { LinkageRule } from '~/framework/meta/schemas/linkage-types';

// 多语言文本类型
// 注意: 此类型应与 i18n-renderer.ts 中的定义保持一致
// Single source: the published DSL contract (packages/dsl-types, >=0.0.2).
// The renderer consumes the record form through ResolvedLocalizedText /
// getLocalizedText — derived views, not a second definition.
import type { LocalizedText } from '@auraboot/dsl-types';
export type { LocalizedText } from '@auraboot/dsl-types';
/** Record-form view for consumers that require a locale map (not a bare string). */
export type ResolvedLocalizedText = Exclude<LocalizedText, string>;

/** Optional shared workspace shell. Omission preserves the existing shell. */
export interface WorkspaceShellConfig {
  useThemeTokens?: boolean;
  headerHeight?: number;
  /** Optional height at the declared mobile sidebar breakpoint. */
  mobileHeaderHeight?: number;
  sidebar?: {
    expandedWidth?: number;
    compactWidth?: number;
    compactBreakpoint?: number;
    collapsedWidth?: number;
    mobileBreakpoint?: number;
    brandHeight?: number;
  };
}

/** Open page extensions with typed shared presentation options. */
export interface PageExtensionConfig {
  [key: string]: any;
  workspaceShell?: WorkspaceShellConfig;
  /** Custom composed lists may supply their own individual panel surfaces. */
  resultsSurface?: 'panel' | 'canvas';
  detailHeaderLayout?: LayoutConfig;
  detailBodyOrder?: 'schema';
  /** Opt into tighter workspace detail spacing without changing the navigation shell. */
  detailAsideWidth?: 'wide';
  mobileTitleInShell?: boolean;
  detailWorkspaceDensity?: 'compact';
  /** Overrides the utility action menu default for standalone detail pages. */
  compactHeaderActions?: boolean;
}

// Layout 配置
export interface LayoutConfig {
  span?: number; // Width of a designer form or tab in the parent grid
  type?: 'grid' | 'stack'; // Layout mode: 'grid' (12-col) or 'stack' (vertical). Default: 'stack'
  cols?: number; // Grid column count (default 12, only for type='grid')
  /** Optional compact grid; existing grids are unchanged when omitted. */
  compactCols?: number;
  compactBreakpoint?: number;
  columnTemplate?: string; // Optional CSS grid-template-columns override
  gridTemplateColumns?: string; // Alias for columnTemplate
  colGap?: number; // Column gap in px (default 16)
  rowGap?: number; // Row gap in px (default 16)
  gap?: number; // Stack gap in px (only for type='stack')
}

/** Visible artwork bounds in the original image's pixel coordinate system. */
export interface CardImageViewport {
  width: number;
  height: number;
  viewBox: [number, number, number, number];
}

/** Optional legacy business activity query; named sources use the owning runtime DMS. */
export interface BusinessActivityDataSource {
  endpoint?: string;
  url?: string;
  method?: 'get' | 'post';
  queryCode?: string;
  params?: Record<string, unknown>;
}

export interface BusinessActivityRecordMapping {
  pid?: string;
  occurredAt?: string;
  status?: string;
  priority?: string;
  role?: string;
  objectModel?: string;
  objectRecord?: string;
  activityType?: string;
  subject?: string;
  content?: string;
  actorName?: string;
  fromState?: string;
  toState?: string;
  changes?: string;
  linkId?: string;
}

export interface BusinessActivityRecordLink {
  label: LocalizedText;
  to: string;
  permissionCode: string;
}

/** An actual nullable field of each business history row, displayed read-only when present. */
export interface BusinessActivityDetailField {
  field: string;
  label: string | LocalizedText;
  dictCode?: string;
}

export interface BusinessActivitySnapshotField extends BusinessActivityDetailField {}

// Block 配置 (新 DSL)
export interface CardDraftRows {
  identityFields: string[];
  preserveFields: string[];
  preserveWhen?: string;
}

export interface CardGroupRows {
  /** Omit only when parent rows already reside in the declared form array. */
  dataSource?: string;
  field: string;
  identityField: string;
  titleField: string;
  summaryFields?: FieldConfig[];
  asideFields?: FieldConfig[];
  asideDetailsFields?: FieldConfig[];
  asideDetailsLabel?: string | LocalizedText;
  footerFields?: FieldConfig[];
  footerLayout?: 'grid' | 'inline';
  detailsPlacement?: 'before-items' | 'after-items';
  detailsFields?: FieldConfig[];
  detailsLabel?: string | LocalizedText;
  fields?: FieldConfig[];
  emptyText?: string | LocalizedText;
  draftRows?: CardDraftRows;
}

export interface BlockConfig {
  region?: string;
  /** Width in the containing designer form grid. */
  span?: number;
  id: string;
  blockType: string; // block 类型: form-section, form-buttons, table, filters 等
  title?: string | LocalizedText;
  layout?: BlockLayoutConfig;
  visibleWhen?: string;
  /** Existing block visibility and named-source permission gate. */
  permissionCode?: string;
  className?: string;
  props?: Record<string, any> & { sourceState?: AuthoritativeSourceConfig };
  imageField?: string;
  imageViewports?: Record<string, CardImageViewport>;

  // 表单相关
  fields?: FieldConfig[];
  /** Opt-in filters behavior: reset only declared filter fields before the onReset action. */
  resetFieldsOnReset?: boolean;
  /** Optional card-grid inner field layout; existing cards retain stacked fields. */
  fieldsLayout?: LayoutConfig;
  /** Explicit card-row selection; eligibility derives from current exact positive facts. */
  rowSelection?: CardRowSelection;
  /** Fit card-grid tracks to the available width, collapsing unused tracks. */
  autoFitColumns?: boolean;
  /** Reserve unused adaptive tracks so a short row does not stretch each card. */
  autoFillColumns?: boolean;
  /** Optional adaptive-card minimum in logical pixels, bounded to 180..640. */
  minCardWidth?: number;
  /** Accessible native disclosure groups retain mounted row inputs when closed. */
  collapsibleGroups?: boolean;
  groupsDefaultOpen?: boolean | 'first';
  /** Limit only the group summary; full detail fields remain available. */
  groupDescriptionLines?: 1 | 2;
  /** Visual emphasis derived from the current row; does not select or allocate it. */
  cardEmphasisWhen?: string;
  /** Optional semantic tones keyed by the raw card badge value. */
  badgeTones?: Record<string, string>;
  groupDescriptionField?: string;
  /** Boolean row fact: highlight a group if any member requires attention. */
  groupWarningField?: string;
  /** Join child cards to explicit parent rows, including parents without children. */
  groupRows?: CardGroupRows;
  /** Render nested child arrays while preserving the parent data source for grouping. */
  childrenField?: string;
  /** Reuse the same bound rows as cards, document lines, or a read-only table. */
  itemPresentation?: 'cards' | 'rows' | 'table' | 'timeline';
  collectionDialog?: {
    title: string | LocalizedText;
    headerFields?: FieldConfig[];
    footerFields?: FieldConfig[];
    buttons: ButtonConfig[];
    dismissAction: ButtonConfig;
    /** Restore focus to the focused opener after leaving this collection. */
    restoreTriggerFocus?: boolean;
    /** Compress the collection summary and frame at mobile widths. */
    compactOnMobile?: boolean;
  };
  primaryField?: string;
  primarySupportingField?: string;
  /** Separate an editing area from the preceding card facts. */
  separatedFields?: string[];
  fieldDensity?: 'default' | 'compact';
  groupBadgeField?: string;
  groupLayout?: 'cards' | 'divided';
  /** Reconcile refreshed facts by stable identity while preserving declared draft fields. */
  draftRows?: CardDraftRows;
  cardActions?: ButtonConfig[];
  /** Per-group local search never removes rows from the submitted draft array. */
  searchFields?: string[];
  searchPlaceholder?: string | LocalizedText;
  buttons?: ButtonConfig[];

  // 表格相关
  /** Nested record array on the current API snapshot. */
  rowsField?: string;
  /** Optional, pre-aggregated series for a metric queue. */
  history?: { field: string; title: string | LocalizedText };
  table?: TableConfig;
  columns?: number | ColumnConfig[];
  rowActions?: ButtonConfig[];
  /** Nested native blocks for the focused row, independent of checkbox selection. */
  detailBlocks?: BlockConfig[];
  /** Desktop data field after which row actions appear. Unknown fields keep the trailing position. */
  rowActionsAfter?: string;
  dataSource?: string | DataSourceConfig;
  /** Business-only history reads an existing named source and never requests audit activities. */
  businessOnly?: boolean;
  businessDataSource?: string | BusinessActivityDataSource;
  businessRecordMapping?: BusinessActivityRecordMapping;
  businessRecordLink?: BusinessActivityRecordLink;
  businessStateDictCode?: string;
  businessDetailFields?: BusinessActivityDetailField[];
  businessSnapshotFields?: BusinessActivitySnapshotField[];
  timelinePagination?: PaginationConfig;
  compact?: boolean;
  previewLimit?: number;

  // List tabs
  /** Optional unified panel around tab navigation and its content. */
  surface?: 'bare' | 'card';
  tabs?: ListTabConfig[] | DetailTabConfig[];

  // Sub-table (master-detail)
  subTable?: SubTableConfig;

  // Monthly grid (12-month pivot on child model)
  monthlyGrid?: MonthlyGridConfig;

  // Sort and summary
  defaultSort?: DefaultSortConfig;
  summary?: SummaryConfig;

  // 布局相关
  gap?: string | number;

  // 其他属性
  component?: string;
  [key: string]: any;
}

export interface BlockLayoutConfig {
  width?: number; // Designer table column width in pixels
  span?: number;
  gap?: number; // Spacing between columns in a form layout
  col?: number; // Start column (0-based, 0..cols-1)
  colSpan?: number; // Number of columns (1..cols, default 12)
  rowSpan?: number; // Number of rows (>= 1, default 1)
  order?: number; // Stable flow order for auto-layout
  row?: number; // Locked row position (optional, advanced)
  columns?: number; // Internal sub-column count (for form-section grids)
  colGap?: number;
  rowGap?: number;
}

// DataSource 配置
export interface PaginationRequestConfig {
  /**
   * Nonempty object-key paths; unsafe, overlapping and identity paths are rejected.
   * @maxItems 8
   */
  pageNumPath: [string, ...string[]];
  /** @maxItems 8 */
  pageSizePath: [string, ...string[]];
}

export interface DataSourceConfig {
  /** Detail pages skip this source unless the viewer has at least one listed permission. */
  anyPermissionCodes?: string[];
  /** Opt in only for side-effect-free command projections in the same synchronous batch. */
  shareReadBatch?: boolean;
  /** For named queries and opt-in shareReadBatch API projections. Explicit reloads always request fresh rows. */
  coalesceStateReads?: boolean;
  id?: string;
  type?: 'api' | 'static' | 'namedQuery'; // 'namedQuery' delegates to nq:{queryCode} format
  /** Optional model scope for runtime reloads after same-model mutations. */
  modelCode?: string;
  endpoint?: string; // Default: '/api/datasource/list'
  method?: 'get' | 'post' | 'put' | 'delete'; // Default: 'get'
  params?: string | Record<string, any>;
  body?: string | Record<string, any>;
  autoFetch?: boolean; // Default: true
  pagination?: boolean;
  /** Opt in a read-only list command when its page refreshes after an SSE gap. */
  refreshOnReconnect?: boolean;
  /** Explicit placement of runtime pageNum/pageSize, without changing other request inputs. */
  paginationRequest?: PaginationRequestConfig;
  /** Defaults to optionList. Use raw to retain an API object's explicit paging or business metadata. */
  adaptor?: string;
  /** Explicit path inside completed command data; no fallback. */
  dataPath?: string;
  /** Optional safe projection before commandArray rows seed a scoped form. */
  rowProjection?: RowProjection;
  rowIdentityField?: string;
  /** Options require this total to equal the complete array length. */
  totalPath?: string;
  /** Optional boolean path; false disables the corresponding option. */
  selectableField?: string;
  valueField?: string; // Default: 'value'
  labelField?: string; // Default: 'name'
  data?: any[]; // For static type only
  dependOn?: string[];
  // NamedQuery-specific fields (when type = 'namedQuery')
  queryCode?: string; // Named query code
  searchField?: string; // Field for keyword search
  maxItems?: number; // Max items to return (default: 200)
  // 'records' returns raw query rows (multi-column aggregate rows) instead of the default
  // option format ({key,value,label} for dropdowns). Use for metric-strip / KPI sources that
  // read raw columns via valueField (e.g. SELECT COUNT(*) AS total_devices ...).
  format?: 'records' | 'options'; // Default: options
}

// Handler 配置
export interface HandlerConfig {
  type: 'flow' | 'builtin' | 'script';
  name?: string;
  steps?: FlowStep[];
  code?: string;
}

export interface FlowStep {
  id?: string;
  type?: 'if' | 'loop' | 'action';
  action?: string;
  target?: string;
  args?: Record<string, any>;
  condition?: string;
  trueNext?: string;
  falseNext?: string;
  next?: string;
  method?: string;
  endpoint?: string;
  body?: any;
  params?: any;
  level?: 'success' | 'error' | 'warning' | 'info';
  content?: string;
  payload?: any;
  channel?: string;
  /** Request body template (supports variable interpolation) */
  bodyTemplate?: Record<string, unknown>;
  /** Success message to display after step execution */
  successMessage?: string;
}

// Field 配置（用于表单）
export interface FieldConfig {
  field: string;
  /** Read-only inspector path and presentation; values stay in the parent record. */
  path?: string;
  valueType?: string;
  dataType?: string;
  format?: string;
  valueMap?: Record<string, string | LocalizedText>;
  label?: string | LocalizedText;
  /** Business input guidance localized by the controlled renderer. */
  placeholder?: string | LocalizedText;
  component?: string; // optional: inferred from dataType
  /** Field data type hint (e.g. 'number', 'text', 'date') */
  type?: string;
  readOnly?: boolean;
  required?: boolean;
  /** Inline options for select/radio components */
  options?: Array<{ value: string; label: any }>;
  layout?: BlockLayoutConfig;
  props?: Record<string, any>;
  validation?: ValidationRule[];
  dataSource?: string | DataSourceConfig; // 支持直接引用 dataSource ID
  dependOn?: string[];
  /**
   * Mirror this field's value to a page state key (e.g. `statusFilter`) so data
   * sources that read `${state.<bindState>}` (filter/search inputs feeding a
   * list query) receive it. Without this the value only lives in form scope.
   */
  bindState?: string;
  optionsWhen?: string;
  visibleWhen?: string;
  enableWhen?: string;
  disableWhen?: string;
  readOnlyWhen?: string;
  valueWhen?: string;
  onChangeSource?: string; // 监听哪个字段的变化
  autoFetch?: boolean; // 是否自动加载数据
  events?: Record<string, EventConfig>;
  span?: number;
  dictCode?: string; // 绑定的字典编码，自动使用 SmartSelect 并加载字典数据
  /** Grid column span for this field (shorthand for layout.colSpan) */
  colSpan?: number;
  /** Reference fields only: show a "+ 新建" affordance to inline-create a target-model record and auto-select it. Default false. */
  allowCreate?: boolean;
  /** Override the create command code. Defaults to `${targetModel}:create`. */
  createCommand?: string;
  /** Override the DSL form pageKey used by inline quick-create. Defaults to `${targetModel}_new`. */
  createPageKey?: string;
  /** Override the permission code used to show inline-create. Defaults to createCommand. */
  createPermission?: string;
  /** Initial values for inline-create. Exact `${form.<field>}` expressions resolve from the parent form. */
  createInitialValues?: Record<string, unknown>;
  /** Reserved (deferred): restrict the create form to a subset of fields. Not yet honored — full target-model form is rendered. */
  createFields?: string[];
}

export interface ValidationRule {
  type: string;
  message: string | LocalizedText;
  pattern?: string;
  min?: number;
  max?: number;
}

// Event 配置
export interface EventConfig {
  handler: string;
  args?: Record<string, any>;
}

// Column 配置（用于列表）
export interface ColumnConfig {
  /** Dynamic list visibility and reference lookup. APIs enforce access separately. */
  permissionCode?: string;
  /** Optional disclosure for long read-only text; the complete value remains available. */
  textPreviewLength?: number;
  verticalAlign?: 'top' | 'middle' | 'bottom';
  /** Localized placeholder for explicitly empty values, including empty arrays. */
  emptyText?: string | LocalizedText;
  /** Structured, reusable business cell presentation. */
  presentation?: WorkspaceCellPresentation;
  field: string;
  label?: string | LocalizedText; // optional: resolved by i18n Resolver from model displayName
  /** Runtime personalization may reorder but never hide this baseline field. */
  mandatory?: boolean;

  // Layout
  align?: 'left' | 'center' | 'right';
  width?: number | string;
  ellipsis?: boolean;
  /** Text renderer: preserve line breaks and wrap long identifiers without HTML interpretation. */
  multiline?: boolean;
  fixed?: 'left' | 'right'; // sticky column

  // Format
  format?: string; // 'currency' | 'percent' | 'number'
  /** Maximum displayed fractional digits for numeric cells; defaults to 2 when omitted. */
  precision?: number;
  readOnly?: boolean;

  /**
   * Column summary/footer aggregate (T10). When set, the list table renders a
   * footer row showing this column's aggregate over the current page's rows:
   * - 'sum' / 'avg' / 'min' / 'max' operate on numeric/currency values
   * - 'count' counts non-null values (any type)
   * NOTE: aggregates cover the CURRENT page only; cross-page totals would need a
   * backend aggregation endpoint (out of scope). Setting this on any column
   * implicitly enables the summary footer (see TableConfig.showSummaryRow).
   */
  aggregate?: 'sum' | 'avg' | 'count' | 'min' | 'max';

  // 排序
  sortable?: boolean;
  sorter?: 'string' | 'number' | string;
  sorterKey?: string;

  // 筛选
  filters?: Array<{ text: string; value: any }>;
  filterMultiple?: boolean;

  // 值类型
  valueType?:
    | 'text'
    | 'boolean'
    | 'date'
    | 'datetime'
    | 'time'
    | 'currency'
    | 'tag'
    | 'progress'
    | 'rating'
    | 'image'
    | 'user_identity'
    | 'reference'
    | 'button'
    | 'url'
    | 'email'
    | 'color'
    | 'link';

  /**
   * Enable inline editing for this column.
   * [semantic requiresCommand:update]
   * [semantic incompatibleFieldRoles:status]
   */
  editable?: boolean;

  // Required marker (for sub-table add form validation)
  required?: boolean;

  // 自定义渲染
  render?: string | Record<string, unknown>;
  /** Custom cell renderer registry key. Keep valueType reserved for built-in semantic types. */
  cellRenderer?: string;

  // 操作列
  isActionColumn?: boolean;
  buttons?: ButtonConfig[];

  // Tag map for valueType: 'tag' — maps raw value to { label, color }
  tagMap?: Record<string, { label: string | LocalizedText; color: string }>;

  // 字典配置
  dictCode?: string; // 绑定的字典编码，自动显示字典标签而非原始值
  dictValueSeparator?: string; // Opt-in delimiter for multiple dictionary values

  // Currency code for valueType: 'currency' (default: 'cny')
  currencyCode?: string;

  // Inline validation rules for sub-table columns
  validation?: ValidationRule[];

  // Min/max numeric constraints (shorthand for validation)
  min?: number;
  max?: number;
  pattern?: string;

  /** Visual render type hint (e.g. 'TAG', 'PROGRESS', 'BOOLEAN') */
  renderType?: string;
  /** Alternative render mode (e.g. 'tag') */
  renderAs?: string;
  /** Tag rendering configuration (boolean tag: trueLabel/falseLabel + colors) */
  tagConfig?: Record<string, unknown>;
}

export interface UploadedFilesInputConfig {
  /** @minimum 1
   * @maximum 10
   * @multipleOf 1
   */
  maxCount: number;
  /** File chooser/type hint; server byte validation remains authoritative. */
  accept: string;
  /** @minimum 1
   * @multipleOf 1
   */
  maxBytes?: number;
}

export interface CommandInputFieldConfig {
  field: string;
  label?: string | LocalizedText;
  /** Optional business section rendered by the shared command dialog. */
  group?: string | LocalizedText;
  helpText?: string | LocalizedText;
  placeholder?: string | LocalizedText;
  type?: string;
  /** Configuration for type: uploaded-files; its submitted value is public file PID[]. */
  uploadedFiles?: UploadedFilesInputConfig;
  /** Static dictionary used to populate select/segmented choice fields. */
  dictCode?: string;
  required?: boolean;
  [key: string]: unknown;
}

export interface CommandInputPreview {
  command: string;
  label: string | LocalizedText;
  title: string | LocalizedText;
  failureHint?: string | LocalizedText;
  fields: Array<{
    field: string;
    label: string | LocalizedText;
    format?: 'datetime' | 'duration';
    values?: Record<string, LocalizedText>;
  }>;
}

export interface CommandInputPresentation {
  /** Optional heading and layout for the retained result, independent of the input summary. */
  resultTitle?: string | LocalizedText;
  resultColumns?: 1 | 2;
  /** Keep this command input draft until the native executor reports its result. */
  waitForResult?: boolean;
  /** Keep only these scalar receipt fields visible after a confirmed command. Requires waitForResult. */
  resultFields?: Array<{
    field: string;
    label: string | LocalizedText;
    values?: Record<string, LocalizedText>;
  }>;
  /** Maximum pixel width, clamped to the viewport by the shared dialog. */
  width?: number;
  showClose?: boolean;
  /** Omission preserves backdrop cancellation for existing prompts. */
  closeOnBackdrop?: boolean;
  /** An explicit check of the current draft before the user can submit it. */
  preview?: CommandInputPreview;
  /** A summary-only dialog may omit the duplicate footer cancel action. */
  showCancel?: boolean;
  summary?: {
    columns?: 1 | 2;
    fields: Array<{ field: string; label?: string | LocalizedText; dictCode?: string }>;
  };
}

/** Remote input metadata for the explicit command.execute dispatchers. */
export interface CommandInputSourceConfig {
  endpoint: string;
  /** Explicit response paths copied into the captured business payload, never the command envelope. */
  payloadBindings?: Record<string, string>;
}

export interface CommandInputFormConfig {
  inputFields?: CommandInputFieldConfig[];
  inputFieldsTitle?: string | LocalizedText;
  inputFieldsSubmitLabel?: string | LocalizedText;
  inputFieldsPresentation?: CommandInputPresentation;
}

/** Existing-record command options shared by toolbar and sub-table actions. */
export interface CommandActionConfig extends CommandInputFormConfig {
  /** Defaults to true for legacy actions; false sends only configured and prompted fields. */
  includeRecordPayload?: boolean;
  payload?: Record<string, unknown>;
  operationType?: 'create' | 'update' | 'delete' | 'CREATE' | 'UPDATE' | 'DELETE';
  expectedVersion?: number | string;
  idempotent?: boolean;
}

// Action definition — unified button behavior
export type ActionDef =
  | ({
      type: 'command';
      command: string;
      download?: { fileIdField: string };
      /** Protected PDF preview; cannot be combined with an automatic download. */
      preview?: { fileIdField: string; contentType: 'application/pdf' };
    } & CommandActionConfig)
  | ({ type: 'state_transition'; command: string } & CommandActionConfig)
  | ({ type: 'bulk_command'; command: string } & CommandInputFormConfig)
  | ({ type: 'bulk_state_transition'; command: string } & CommandInputFormConfig)
  | {
      /** Execute the same command once per selected record with an exact target PID. */
      type: 'bulk_record_command';
      command: string;
      operationType?: 'UPDATE' | 'DELETE';
    }
  | {
      /** Collect one DSL field value, then execute the command once per exact target PID. */
      type: 'bulk_field_command';
      command: string;
      input: FieldConfig;
      operationType?: 'UPDATE' | 'DELETE';
    }
  | {
      type: 'navigate';
      to: string;
      command?: string;
      hardReload?: boolean;
      presentation?: { mode: 'modal'; width?: number };
    }
  | { type: 'builtin'; name: string }
  | {
      type: 'flow';
      steps: FlowStep[];
      /** False when steps own refresh and must retain parent drafts. */ refresh?: boolean;
    }
  | { type: 'flow'; handler: string }
  | {
      type: 'workflow';
      /** Provider-owned workflow definition key. */
      workflowKey: string;
      /** Field name on the source record that provides the businessKey */
      businessKeyField: string;
      feedback?: string;
      /**
       * Variable name → expression mapping. Expression grammar:
       * - "$.field" / "$.parent.child" — JSONPath-style record lookup (dot paths only)
       * - Any non-"$"-prefixed value — treated as literal
       * Bracket syntax ("$.list[0]") is rejected by the platform dispatcher.
       */
      variables?: Record<string, string>;
    };

// Button 配置
export interface ButtonConfig {
  /** Pin a text input above the detail body and prefill this command dialog field. */
  pinnedInputField?: string;
  code: string;
  /** Runtime personalization may reorder but never hide this baseline action. */
  mandatory?: boolean;
  /** Designer-authored shorthand for common toolbar buttons. */
  preset?: string;
  /** @deprecated Use `label` for i18n display text. Kept for backward compatibility. */
  action?: string | ActionDef; // Legacy: i18n key string. New: ActionDef object.
  content?: string | LocalizedText;
  label?: string | LocalizedText;
  primary?: boolean;
  danger?: boolean;
  variant?: 'default' | 'primary' | 'danger' | 'link';
  icon?: string;
  /**
   * Row actions only — render this button inline in the action column instead of
   * collapsing it into the "⋮" overflow menu. At most 3 buttons are laid out
   * inline (ux-design-system.md §3). When no button opts in, the first visible
   * one is rendered inline, preserving the historical behaviour.
   */
  inline?: boolean;
  visibleWhen?: string;
  enableWhen?: string;
  disableWhen?: string;
  disabled?: boolean;
  /** @deprecated Use `action: { type: "flow", handler }` instead. */
  handler?: string;
  /** @deprecated Use `action: { type: "flow", handler }` for onClick handlers. */
  events?: Record<string, EventConfig>;

  // Unified action definition (new DSL format)
  /** Confirmation prompt i18n key — shown before executing the action. */
  confirm?: string | LocalizedText;
  /** Explicit confirmation style; omitted follows the button danger/variant intent. */
  confirmVariant?: 'default' | 'danger';

  // Business shortcut properties (legacy — migrate to action: ActionDef)
  /** @deprecated Use `action: { type: "command", command }` instead. */
  commandCode?: string;
  /** @deprecated Use `action: { type: "navigate", to }` instead. */
  navigateTo?: string;
  /** @deprecated Use `confirm` instead. */
  confirmMessageKey?: string;
  permissionCode?: string; // Permission control
  /** Every listed permission is required in addition to permissionCode. */
  permissionCodes?: string[];
  /** Custom report code (for report generation buttons) */
  reportCode?: string;

  /** @deprecated Use `action: { type: "flow", steps: [{ action: "api.request", ... }] }` instead. */
  apiAction?: {
    endpoint: string; // URL template, supports {pid} placeholder
    method?: 'post' | 'put' | 'delete' | 'patch'; // defaults to POST
    successMessage?: string | LocalizedText;
  };
}

// Table 配置
/** Lazy, read-only child records; the parent list and its navigation remain independent. */
export interface RowExpansionConfig {
  endpoint: string;
  titleField?: string;
  label?: string | LocalizedText;
  rowKey?: string;
  pageParam?: string;
  sizeParam?: string;
  pageIndexBase?: 0 | 1;
  pageSize?: number;
  columns: Array<{
    field: string;
    label: string | LocalizedText;
    multiline?: boolean;
    width?: number;
  }>;
}

export interface TableConfig {
  /** Stack labeled fields for flat, read-only list pages in narrow containers. */
  mobileLayout?: 'cards';
  /** Render the block title and existing block buttons together above the rows. */
  showTitle?: boolean;
  /** Optional panel minimum height, including heading, for balanced master-detail layouts. */
  minHeight?: number;
  rowKey?: string;
  dataSource?: string;
  maxHeight?: number | string;
  density?: 'default' | 'compact';
  pagination?: PaginationConfig;
  selection?: SelectionConfig;
  /** Permission-aware controls for the generic edit/delete/export bulk bar. */
  bulkCapabilities?: {
    edit?: boolean | { enabled?: boolean; permissionCode?: string };
    delete?: boolean | { enabled?: boolean; permissionCode?: string };
    export?: boolean | { enabled?: boolean; permissionCode?: string };
  };
  /** DSL-configured business bulk actions, executed through commands. */
  bulkActions?: ButtonConfig[];
  columns: ColumnConfig[];
  /** Row-level action buttons (displayed in each row) */
  rowActions?: ButtonConfig[];
  /** Tree configuration — enables hierarchical expandable rows */
  treeConfig?: TreeConfig;
  rowExpansion?: RowExpansionConfig;
  /**
   * Show the column summary/footer row (T10). Defaults to showing the footer
   * automatically when any column declares an `aggregate`; set explicitly to
   * `false` to suppress it, or `true` to force it. The footer aggregates the
   * current page's rows only (see ColumnConfig.aggregate).
   */
  showSummaryRow?: boolean;
}

export interface PaginationConfig {
  /** Dynamic model lists default to an extra row probe. */
  countMode?: 'onDemand' | 'exact' | 'none';
  /** Explicit opt-in for paged API data sources on a table block. */
  mode?: 'server';
  /** Hide pagination only on the first page when the entire result fits. */
  hideOnSinglePage?: boolean;
  /** Use the declared response field; request parameters remain pageNum/pageSize. */
  pageField?: 'pageNum' | 'current' | 'page';
  pageSize?: number;
  pageSizeOptions?: number[];
  showTotal?: boolean;
  showSizeChanger?: boolean;
  showQuickJumper?: boolean;
  /** Opt-in server pagination for a data-source table block. API parameters bind these state keys. */
  server?: {
    pageState: string;
    pageSizeState: string;
    /** Context paths whose changes return the queue to page one, e.g. state.selectedStore.pid. */
    resetOn?: string[];
  };
}

export interface SelectionConfig {
  mode: 'single' | 'multiple';
  bind: string;
  defaultFirst?: boolean;
  initialRouteKey?: string;
  keyField?: string;
  /**
   * Renders exclusive multiple-selection rows as one decision card per group.
   * The bound value remains an array containing at most one row per group.
   */
  presentation?: 'table' | 'grouped-radio' | 'navigation' | 'select' | 'tabs';
  descriptionField?: string;
  labelField?: string;
  countField?: string;
  searchPlaceholder?: string | LocalizedText;
  /**
   * Field whose value defines an exclusive selection group. In multiple mode,
   * selecting another row with the same value replaces the previous row.
   */
  exclusiveBy?: string;
  /** Field rendered as the radio option label in grouped-radio presentation. */
  optionLabelField?: string;
  /**
   * Explicit boolean field marking a business recommendation. Automatic grouped
   * selection is enabled only when `safeField` is configured as well.
   */
  recommendedField?: string;
  /**
   * Explicit boolean field proving that the recommendation is safe and reversible.
   * A row is preselected only when both configured fields are strictly `true`.
   */
  safeField?: string;
  detailBind?: string;
  /** Only show multi-select when at least one batch operation is authorized. */
  batchAnyPermission?: string[];
  /** Clear stale selections on page changes. A separate detailBind receives row clicks. */
  pageLocal?: boolean;
  idsBind?: string;
  idField?: string;
}

// List Tabs filter configuration
export interface ListTabConfig {
  key: string;
  label: string | LocalizedText;
  filter?: TabFilterExpression | null;
  /** Detail tab blocks (present only when tab is a DetailTabConfig in a union context) */
  blocks?: BlockConfig[];
}

export interface TabFilterExpression {
  field: string;
  operator: 'EQ' | 'NE' | 'IN' | 'not_in';
  value: any;
}

// Default sort configuration
export interface DefaultSortConfig {
  field: string;
  order: 'asc' | 'desc';
}

// Summary/aggregation configuration
export interface SummaryConfig {
  position?: 'top' | 'bottom';
  fields: SummaryFieldConfig[];
}

export interface SummaryFieldConfig {
  field: string;
  aggregation: 'sum' | 'avg' | 'count' | 'min' | 'max';
  label?: string | LocalizedText;
}

// Sub-table configuration (for master-detail forms)
export interface SubTableConfig {
  presentation?: {
    kind: 'collection' | 'focus';
    title?: string | LocalizedText;
    titleField: string;
    descriptionField?: string;
    dateField?: string;
    statusField: string;
    completedValues: string[];
    ownerField?: string;
  };
  childModel: string;
  parentField: string;
  readOnly?: boolean;
  /** Overrides automatic first-column pinning for a read-only table. */
  pinFirstColumn?: boolean;
  /** Stack labeled cells and keep actions visible on narrow, read-only lists. */
  mobileLayout?: 'cards';
  editableWhen?: string;
  columns: ColumnConfig[];
  /** Parent-record actions rendered above the child collection, including when it is empty. */
  toolbarActions?: ButtonConfig[];
  /** Row-scoped actions. Their command target is the selected child record. */
  actions?: ButtonConfig[];
  /** @deprecated Use actions. Kept for imported DSL compatibility. */
  rowActions?: ButtonConfig[];
  summary?: SummaryConfig;
  resolveVia?: ResolveViaConfig;
  /**
   * Values merged into create payloads before editable row input.
   * String values support the same `${recordPid}` / `${record.field}` templates as sub-table data sources.
   */
  defaultValues?: Record<string, unknown>;
  addCommandCode?: string;
  /** Custom add button configuration */
  addButton?: ButtonConfig | boolean;
  /** Default sort for sub-table rows */
  defaultSort?: DefaultSortConfig;
  commands?: {
    create?: string;
    delete?: string;
    update?: string;
  };
  /** Enable DnD drag sorting */
  sortable?: boolean;
  /** Sort order field name (default: 'sort_order') */
  sortField?: string;
  /** Tree configuration — enables hierarchical display + drag reparent */
  treeConfig?: TreeConfig;
  /**
   * Enable inline editing of existing rows (default: true when commands.update exists).
   * [semantic requiresCommand:update]
   */
  allowInlineEdit?: boolean;
  /** If specified, only these column fields are editable inline */
  editableColumns?: string[];
  /** Enable row-level validation on inline edit (default: false) */
  rowValidation?: boolean;
  /**
   * Cross-row validation rules (e.g., total amount <= budget).
   * [semantic requiresInlineEdit:true]
   */
  crossRowRules?: CrossRowValidationRule[];
  emptyState?: {
    title?: string | LocalizedText;
    description?: string | LocalizedText;
    actionLabel?: string | LocalizedText;
  };
}

/** Cross-row validation rule for sub-tables */
export interface CrossRowValidationRule {
  /** Unique identifier */
  id: string;
  /** Field to aggregate */
  field: string;
  /** Aggregation function */
  aggregation: 'sum' | 'avg' | 'count' | 'min' | 'max';
  /** Comparison operator */
  operator: 'lte' | 'gte' | 'LT' | 'GT' | 'EQ';
  /** Threshold value or field reference from parent record (e.g., "${record.budget}") */
  value: number | string;
  /** Error message (i18n key or LocalizedText) */
  message: string | LocalizedText;
}

export interface TreeConfig {
  /** Optional nested children array; pagination counts root records. */
  childrenField?: string;
  /** Self-referencing field (e.g., 'parent_id') */
  parentField: string;
  /** Max nesting depth (default: 5) */
  maxDepth?: number;
  /** Initially expand all nodes (default: true) */
  defaultExpanded?: boolean;
}

export interface ResolveViaConfig {
  model: string;
  parentField: string;
  filterField: string;
  filterValue: string;
  /** Intermediate (junction) model code */
  intermediateModel?: string;
  /** Foreign key on intermediate model pointing to parent */
  intermediateParentField?: string;
  /** Additional filter condition on intermediate model */
  filterCondition?: {
    field: string;
    operator: string;
    value: unknown;
  };
}

export interface MonthlyGridMetricConfig {
  field: string;
  label?: string | LocalizedText;
}

export interface MonthlyGridConfig {
  parentModel: string;
  parentField: string;
  parentDisplayField?: string;
  parentSortField?: string;
  childModel: string;
  childParentField: string;
  monthField?: string;
  metrics: MonthlyGridMetricConfig[];
  resolveVia?: {
    intermediateModel: string;
    intermediateParentField: string;
    filterCondition?: {
      field: string;
      operator: string;
      value: any;
    };
  };
  editableWhen?: string;
  summary?: SummaryConfig;
}

// Detail tabs configuration (for detail page tab navigation)
export interface DetailTabConfig {
  region?: string;
  key: string;
  label: string | LocalizedText;
  blocks: BlockConfig[];
  layout?: LayoutConfig;
  /** Permission required to render this tab. Absent means the tab is not permission-gated. */
  permissionCode?: string;
  system?: boolean;
  /** List tab filter (present only when tab is a ListTabConfig in a union context) */
  filter?: TabFilterExpression | null;
}

// Page-level data source configuration (for namedQuery-backed pages)
export interface PageDataSourceConfig {
  /** Data source type: "table" (default), "namedQuery", or "api" */
  type: 'table' | 'namedQuery' | 'api';
  /** Named query code (when type = "namedQuery") */
  queryCode?: string;
  /** Optional version (null = latest) */
  version?: number | null;
  /** API endpoint (when type = "api") */
  endpoint?: string;
  /** Optional detail endpoint template, e.g. "/api/items/{pid}" */
  detailEndpoint?: string;
  /** HTTP method (when type = "api", default: "get") */
  method?: 'get' | 'post';
  /** Whether the API supports pagination (default: true) */
  pagination?: boolean;
}

// 统一 Schema 接口
export interface UnifiedSchema {
  kind: 'page' | 'list' | 'form' | 'detail' | 'page_layout';
  version: string;
  /** DSL schema format version (single integer, default 1). */
  schemaVersion?: number;
  id: string;
  /** Runtime page key from PageSchemaDTO.pageKey. */
  pageKey?: string;
  /** Immutable runtime-version identity used to partition schema caches. */
  runtime?: {
    source: 'PAGE_SCHEMA' | 'AUTHORING_RELEASE';
    releasePid?: string | null;
    channelVersion: number;
    sourceVersion: number;
    snapshotChecksum?: string | null;
    cacheKey: string;
  };
  title: string | LocalizedText;
  /** Page name (from PageSchemaDTO.name; effective name fallback when title is missing). */
  name?: string;
  description?: string | LocalizedText;

  /** DSL Profile — "admin" | "storefront" | "portal" (default: "admin") */
  profile?: string;

  // Model Code (e.g., "store", "device")
  modelCode?: string;

  // Model Category (DOCUMENT, MASTER, TRANSACTION, REFERENCE, ENTITY, ACTIVITY)
  modelCategory?: string;

  /** Default command associated with the page, when provided by PageSchemaDTO. */
  commandCode?: string;

  /**
   * Convention-resolved CRUD command codes for this page's model, keyed by
   * operation type (create/update/delete). Server-attached so standard
   * create/edit/delete forms route through the business command without
   * per-page config or a URL `?commandCode=` param. Absent/empty → the runtime
   * falls back to the dynamic CRUD API.
   */
  commands?: Record<string, string>;

  // Page-level data source (overrides default model table query)
  dataSource?: PageDataSourceConfig;

  // State Binding
  stateBinding?: Record<string, string>;

  // Layout
  layout: LayoutConfig;
  blocks: BlockConfig[];

  // Field-level Data Sources
  dataSources?: Record<string, DataSourceConfig>;

  // Event Handlers
  handlers?: Record<string, HandlerConfig>;

  // Events
  events?: Record<string, EventConfig>;

  // Theme
  theme?: ThemeConfig;

  // Component Registry
  components?: Record<string, string>;

  // Initial State
  state?: Record<string, any>;

  // Linkage Rules
  linkageRules?: LinkageRule[];

  // Cross-field validation rules (model-level baseline)
  rules?: CrossFieldRule[];

  // Command-level rule overrides (loaded per command)
  ruleOverrides?: RuleOverride[];

  // Multi-view support — when true, show view type tabs (Table/Kanban/Calendar/etc.)
  // Default: false (only table view, no view switcher)
  enableMultiView?: boolean;

  /** Page-level runtime options propagated from PageSchemaDTO.extension.options. */
  options?: Record<string, unknown>;

  // Page-level extension properties (e.g., showShare, showReport for detail pages)
  extension?: PageExtensionConfig;

  /**
   * Optional override for the edit-mode record-prefill fetch. When set, the form
   * loads the existing record from this endpoint instead of the default
   * `/api/dynamic/<modelCode>/<recordPid>`. Required for skipTableCreation models
   * whose reads are served by a custom REST endpoint (e.g. `/api/qr/{recordPid}`).
   * `{recordPid}` / `${recordPid}` / `{pid}` / `${pid}` in `endpoint` are
   * interpolated with the URL record pid.
   */
  recordSource?: { endpoint: string; method?: string };
}

export interface ThemeConfig {
  tokens?: Record<string, string>;
}

// 表单专用 Schema
export interface FormSchema extends UnifiedSchema {
  kind: 'form';
}

// 列表专用 Schema
export interface ListSchema extends UnifiedSchema {
  kind: 'list';
}

// 页面专用 Schema
export interface UnifiedPageSchema extends UnifiedSchema {
  kind: 'page';
}

// 详情专用 Schema
export interface DetailSchema extends UnifiedSchema {
  kind: 'detail';
}

// 页面布局专用 Schema
export interface PageLayoutSchema extends UnifiedSchema {
  kind: 'page_layout';
}
