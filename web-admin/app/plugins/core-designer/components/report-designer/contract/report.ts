// Generated from report.schema.json by check.cjs --write. Validate runtime data separately.

export type SymbolId = string;

export type DecimalText = string;

export type Scalar = string | number | boolean;

export type Color = string;

export type OutputFormat = 'pdf' | 'xlsx' | 'html' | 'markdown' | 'json';

export type Format = {
  kind: 'number' | 'currency' | 'percent' | 'text' | 'date';
  scale?: number;
  grouping?: boolean;
  unit?: string;
};

export type Style = {
  id: SymbolId;
  bold?: boolean;
  fontPt?: number;
  color?: Color;
  fill?: Color;
  align?: 'left' | 'center' | 'right';
  wrap?: boolean;
  border?: 'none' | 'all' | 'bottom' | 'top';
};

export type Margin = {
  top: number;
  bottom: number;
  left: number;
  right: number;
};

export type Paper =
  | {
      kind: 'standard';
      size: 'A3' | 'A4' | 'A5' | 'letter' | 'legal';
    }
  | {
      kind: 'custom';
      widthMm: number;
      heightMm: number;
    };

export type Page = {
  paper: Paper;
  orientation: 'portrait' | 'landscape';
  marginMm: Margin;
  fit: 'width' | 'actual';
  maxDataRows: number;
  keepGroup: boolean;
  subtotalSource?: string;
  requireCharts?: boolean;
  keepTotal: boolean;
};

export type BandItem =
  | {
      kind: 'text';
      text: string;
      align: 'left' | 'center' | 'right';
    }
  | {
      kind: 'token';
      token: 'title' | 'pageNumber' | 'pageCount' | 'runDate';
      align: 'left' | 'center' | 'right';
    }
  | {
      kind: 'image';
      assetCode: SymbolId;
      align: 'left' | 'center' | 'right';
    };

export type Band = {
  heightMm: number;
  items: Array<BandItem>;
  variants?: {
    first?: Array<BandItem>;
    last?: Array<BandItem>;
    odd?: Array<BandItem>;
    even?: Array<BandItem>;
  };
};

export type Bands = {
  header?: Band;
  footer?: Band;
};

export type Option = {
  label: string;
  value: string;
};

export type Parameter =
  | {
      id: SymbolId;
      label: string;
      required: boolean;
      input: 'user' | 'route';
      kind: 'text';
      default?: string;
      readOnly?: boolean;
      multiple?: boolean;
      defaultFrom?: SymbolId;
      requiredWhen?: InputCondition;
      readOnlyWhen?: InputCondition;
      visibleWhen?: InputCondition;
      disabledWhen?: InputCondition;
      clearWhen?: InputCondition;
      validWhen?: InputCondition;
      validationMessage?: string;
    }
  | {
      id: SymbolId;
      label: string;
      required: boolean;
      input: 'user' | 'route';
      kind: 'number';
      default?: DecimalText;
      readOnly?: boolean;
      defaultFrom?: SymbolId;
      requiredWhen?: InputCondition;
      readOnlyWhen?: InputCondition;
      visibleWhen?: InputCondition;
      disabledWhen?: InputCondition;
      clearWhen?: InputCondition;
      validWhen?: InputCondition;
      validationMessage?: string;
      defaultFormula?: string;
    }
  | {
      id: SymbolId;
      label: string;
      required: boolean;
      input: 'user' | 'route';
      kind: 'date';
      default?: string;
      readOnly?: boolean;
      defaultFrom?: SymbolId;
      requiredWhen?: InputCondition;
      readOnlyWhen?: InputCondition;
      visibleWhen?: InputCondition;
      disabledWhen?: InputCondition;
      clearWhen?: InputCondition;
      validWhen?: InputCondition;
      validationMessage?: string;
    }
  | {
      id: SymbolId;
      label: string;
      required: boolean;
      input: 'user' | 'route';
      kind: 'dateRange';
      default?: {
        start: string;
        end: string;
      };
      readOnly?: boolean;
      period?: ReportPeriod;
      defaultFrom?: SymbolId;
      requiredWhen?: InputCondition;
      readOnlyWhen?: InputCondition;
      visibleWhen?: InputCondition;
      disabledWhen?: InputCondition;
      clearWhen?: InputCondition;
      validWhen?: InputCondition;
      validationMessage?: string;
    }
  | {
      id: SymbolId;
      label: string;
      required: boolean;
      input: 'user' | 'route';
      kind: 'select';
      options: Array<Option>;
      default?: string;
      readOnly?: boolean;
      defaultFrom?: SymbolId;
      requiredWhen?: InputCondition;
      readOnlyWhen?: InputCondition;
      visibleWhen?: InputCondition;
      disabledWhen?: InputCondition;
      clearWhen?: InputCondition;
      validWhen?: InputCondition;
      validationMessage?: string;
    };

export type Argument =
  | {
      kind: 'param';
      param: SymbolId;
    }
  | {
      kind: 'literal';
      value: Scalar;
    };

export type NamedArgument = {
  name: SymbolId;
  value: Argument;
};

export type Source =
  | {
      kind: 'model';
      modelCode: SymbolId;
    }
  | {
      kind: 'namedQuery';
      queryCode: SymbolId;
      args: Array<NamedArgument>;
    }
  | {
      kind: 'semantic';
      modelCode: SymbolId;
      version: string;
    }
  | {
      kind: 'aggregate';
      queryRef: SymbolId;
      version: string;
    }
  | {
      kind: 'dataset';
      code: SymbolId;
      version: string;
    }
  | {
      kind: 'shared';
      code: SymbolId;
      version: number;
    }
  | {
      kind: 'analysis';
      analysisId?: string;
      query: AnalysisQuery;
    };

export type Field = {
  id: SymbolId;
  label: string;
  type: 'string' | 'date' | 'decimal' | 'integer' | 'boolean';
  nullable: boolean;
  displayField?: SymbolId;
};

export type Filter = {
  field: SymbolId;
  operator: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le' | 'between' | 'in';
  value: Argument;
  missing: 'omit' | 'reject';
};

export type Sort = {
  field: SymbolId;
  direction: 'asc' | 'desc';
};

export type Dataset = {
  id: SymbolId;
  source: Source;
  fields: Array<Field>;
  grain: Array<SymbolId>;
  filters: Array<Filter>;
  orderBy: Array<Sort>;
};

export type MetricRef = {
  kind: 'measure';
  measure: SymbolId;
};

export type MetricExpr =
  | MetricRef
  | {
      kind: 'number';
      value: DecimalText;
    }
  | {
      kind: 'binary';
      op:
        | 'add'
        | 'sub'
        | 'mul'
        | 'div'
        | 'eq'
        | 'ne'
        | 'lt'
        | 'le'
        | 'gt'
        | 'ge';
      left: MetricExpr;
      right: MetricExpr;
    }
  | {
      kind: 'if';
      condition: MetricExpr;
      then: MetricExpr;
      else: MetricExpr;
    }
  | {
      kind: 'round';
      value: MetricExpr;
      scale: number;
    }
  | {
      kind: 'abs';
      value: MetricExpr;
    };

export type CellRef = {
  kind: 'cell';
  cell: SymbolId;
  columnMode: 'absolute' | 'relative';
  rowMode: 'absolute' | 'relative';
  spill?: true;
};

export type CellSet =
  | CellRef
  | {
      kind: 'range';
      start: CellRef;
      end: CellRef;
    };

export type CellExpr =
  | CellRef
  | {
      kind: 'number';
      value: DecimalText;
    }
  | {
      kind: 'binary';
      op:
        | 'add'
        | 'sub'
        | 'mul'
        | 'div'
        | 'eq'
        | 'ne'
        | 'lt'
        | 'le'
        | 'gt'
        | 'ge';
      left: CellExpr;
      right: CellExpr;
    }
  | {
      kind: 'if';
      condition: CellExpr;
      then: CellExpr;
      else: CellExpr;
    }
  | {
      kind: 'round';
      value: CellExpr;
      scale: number;
    }
  | {
      kind: 'abs';
      value: CellExpr;
    }
  | {
      kind: 'reduce';
      op: 'sum' | 'avg' | 'min' | 'max' | 'count';
      over: CellSet;
    }
  | {
      kind: 'lookup';
      op: 'vlookup' | 'xlookup' | 'sumifs' | 'index' | 'match';
      args: Array<
        | CellExpr
        | {
            kind: 'range';
            start: CellRef;
            end: CellRef;
          }
        | {
            kind: 'literal';
            text: string;
            operand?: CellRef;
          }
        | {
            kind: 'omitted';
          }
      >;
    }
  | ArrayExpr;

export type Measure =
  | {
      id: SymbolId;
      label: string;
      dataset: SymbolId;
      format: Format;
      kind: 'aggregate';
      op: 'sum' | 'avg' | 'min' | 'max' | 'count';
      field: SymbolId;
      rules?: Array<Threshold>;
      groupMatch?: Array<GroupMatch>;
    }
  | {
      id: SymbolId;
      label: string;
      dataset: SymbolId;
      format: Format;
      kind: 'countRows';
      rules?: Array<Threshold>;
    }
  | {
      id: SymbolId;
      label: string;
      dataset: SymbolId;
      format: Format;
      kind: 'metric';
      metricCode: SymbolId;
      version: string;
      rules?: Array<Threshold>;
    }
  | {
      id: SymbolId;
      label: string;
      dataset: SymbolId;
      format: Format;
      kind: 'derived';
      expr: MetricExpr;
      rules?: Array<Threshold>;
    };

export type Drill = {
  target: 'report' | 'model';
  code: SymbolId;
  mapping: Array<{
    field: SymbolId;
    parameter: SymbolId;
  }>;
};

export type Column = {
  field: SymbolId;
  label: string;
  headings?: Array<string>;
  widthMm?: number;
  format?: Format;
  style?: SymbolId;
};

export type Series = {
  measure: SymbolId;
  mark: 'bar' | 'line' | 'area' | 'slice';
  axis: 'left' | 'right';
  color: Color;
};

export type RichTextBlock = {
  kind: 'richText';
  id: SymbolId;
  title?: string;
  style?: SymbolId;
  breakBefore?: boolean;
  keepTogether?: boolean;
  runs: Array<{
    text: string;
    style?: SymbolId;
  }>;
};

export type CardsBlock = {
  kind: 'cards';
  id: SymbolId;
  title?: string;
  style?: SymbolId;
  breakBefore?: boolean;
  keepTogether?: boolean;
  dataset: SymbolId;
  drill?: Drill;
  measures: Array<SymbolId>;
  columns: number;
};

export type ChartBlock = {
  kind: 'chart';
  id: SymbolId;
  title?: string;
  style?: SymbolId;
  breakBefore?: boolean;
  keepTogether?: boolean;
  dataset: SymbolId;
  drill?: Drill;
  category: SymbolId;
  shape: 'cartesian' | 'horizontalBar' | 'pie' | 'donut';
  series: Array<Series>;
  heightMm: number;
  legend: boolean;
};

export type TableBlock = {
  kind: 'table';
  id: SymbolId;
  title?: string;
  style?: SymbolId;
  breakBefore?: boolean;
  keepTogether?: boolean;
  dataset: SymbolId;
  drill?: Drill;
  repeatHeader: boolean;
  grandTotal: boolean;
  columns: Array<Column>;
  totals: Array<SymbolId>;
};

export type GroupBlock = {
  kind: 'groupedTable';
  id: SymbolId;
  title?: string;
  style?: SymbolId;
  breakBefore?: boolean;
  keepTogether?: boolean;
  dataset: SymbolId;
  drill?: Drill;
  repeatHeader: boolean;
  grandTotal: boolean;
  groups: Array<{
    field: SymbolId;
    subtotal: boolean;
    breakAfter?: boolean;
  }>;
  measures: Array<SymbolId>;
};

export type PivotBlock = {
  kind: 'crossTab';
  id: SymbolId;
  title?: string;
  style?: SymbolId;
  breakBefore?: boolean;
  keepTogether?: boolean;
  dataset: SymbolId;
  drill?: Drill;
  repeatHeader: boolean;
  grandTotal: boolean;
  rows: Array<SymbolId>;
  columns: Array<SymbolId>;
  measures: Array<SymbolId>;
  rowTotals: boolean;
  columnTotals: boolean;
};

export type BarcodeBlock = {
  kind: 'barcode';
  id: SymbolId;
  title?: string;
  style?: SymbolId;
  breakBefore?: boolean;
  keepTogether?: boolean;
  symbology: 'code128' | 'code39' | 'ean13' | 'ean8' | 'upc' | 'itf14' | 'qr';
  value: Argument;
  widthMm: number;
  heightMm: number;
  showText: boolean;
};

export type WatermarkBlock = {
  kind: 'watermark';
  id: SymbolId;
  title?: string;
  style?: SymbolId;
  breakBefore?: boolean;
  keepTogether?: boolean;
  text: string;
  opacity: number;
  degrees: number;
  repeat: boolean;
};

export type BreakBlock = {
  kind: 'pageBreak';
  id: SymbolId;
};

export type Block =
  | RichTextBlock
  | CardsBlock
  | ChartBlock
  | TableBlock
  | GroupBlock
  | PivotBlock
  | BarcodeBlock
  | WatermarkBlock
  | BreakBlock;

export type BlockLayout = {
  kind: 'block';
  blocks: Array<Block>;
};

export type Parent =
  | {
      mode: 'none';
    }
  | {
      mode: 'auto';
    }
  | {
      mode: 'explicit';
      cell: SymbolId;
    };

export type Scope = {
  left: Parent;
  top: Parent;
};

export type Content =
  | {
      kind: 'text';
      text: string;
    }
  | {
      kind: 'number';
      value: DecimalText;
    }
  | {
      kind: 'parameter';
      param: SymbolId;
    }
  | {
      kind: 'dimension';
      field: SymbolId;
      expand: 'down' | 'right';
      order: 'source' | 'asc' | 'desc';
    }
  | {
      kind: 'measure';
      measure: SymbolId;
    }
  | {
      kind: 'formula';
      expr: CellExpr;
    }
  | BandMember
  | AxisMember
  | DetailField
  | DetailAggregate
  | WindowValue
  | SubreportValue;

export type Cell = {
  id: SymbolId;
  row: SymbolId;
  column: SymbolId;
  content: Content;
  scope: Scope;
  style?: SymbolId;
  format?: Format;
  drill?: Drill;
  rules?: Array<CellRule>;
  chart?: GridChart;
  breakWhen?: {
    op: 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'ne';
    threshold: number;
  };
};

export type Merge = {
  anchor: SymbolId;
  rowSpan: number;
  columnSpan: number;
};

export type GridRegion = {
  id: SymbolId;
  firstRow: SymbolId;
  lastRow: SymbolId;
  firstColumn: SymbolId;
  lastColumn: SymbolId;
  lanes: number;
  laneHeaderRows?: number;
  flow: 'down' | 'across';
};

export type Imprint = {
  png?: string;
  printImage: boolean;
  dx: number;
  dy: number;
  fields: Array<{
    cell: SymbolId;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
};

export type GridLayout = {
  kind: 'cellGrid';
  dataset: SymbolId;
  rows: Array<{
    id: SymbolId;
    heightMm: number;
    keepWithNext?: boolean;
    breakAfter?: boolean;
  }>;
  columns: Array<{
    id: SymbolId;
    widthMm: number;
  }>;
  cells: Array<Cell>;
  merges: Array<Merge>;
  repeatHeaderRows: number;
  freeze: {
    rows: number;
    columns: number;
  };
  imprint?: Imprint;
  regions?: Array<GridRegion>;
  analytics?: GridAnalytics;
  sheet?: {
    name: string;
    position: number;
  };
  tabs?: Array<{
    layout: GridLayout;
    page: Page;
  }>;
  printArea?: {
    firstRow: SymbolId;
    lastRow: SymbolId;
    firstColumn: SymbolId;
    lastColumn: SymbolId;
  };
  analysis?: GridAnalysis;
};

export type Policy = {
  locale: string;
  timeZone: string;
  currency: string;
  rounding: 'halfUp' | 'halfEven';
  divisionByZero: 'null' | 'error';
  snapshot: 'required' | 'bestEffort';
  formats: Array<OutputFormat>;
};

export type AnalysisBucket = {
  field: SymbolId;
  members: Array<string>;
  label?: string;
};

export type AnalysisOrder = {
  axes: Array<SymbolId>;
  measure: SymbolId;
  direction: 'asc' | 'desc';
  top: number;
  remainder?: string;
};

export type BlockReport = {
  analysisBuckets?: Array<AnalysisBucket>;
  analysisOrder?: AnalysisOrder;
  $schema: 'auraboot://schemas/report/v2.1';
  version: '2.1.0';
  title: string;
  description?: string;
  policy: Policy;
  page: Page;
  bands: Bands;
  parameters: Array<Parameter>;
  datasets: Array<Dataset>;
  measures: Array<Measure>;
  styles: Array<Style>;
  layout: BlockLayout;
  execution?: ExecutionPolicy;
  panel?: ParameterPanel;
  charts?: Array<NativeChart>;
  chartRefreshSeconds?: number;
  stage?: ReportStage;
  fill?: EntryForm;
  readerView?: {
    view: 'table' | 'bar' | 'line';
    sort: 'source' | 'asc' | 'desc';
    top: number;
    rank: number;
  };
};

export type CellGridReport = {
  analysisBuckets?: Array<AnalysisBucket>;
  analysisOrder?: AnalysisOrder;
  $schema: 'auraboot://schemas/report/v2.1';
  version: '2.1.0';
  title: string;
  description?: string;
  policy: Policy;
  page: Page;
  bands: Bands;
  parameters: Array<Parameter>;
  datasets: Array<Dataset>;
  measures: Array<Measure>;
  styles: Array<Style>;
  layout: GridLayout;
  execution?: ExecutionPolicy;
  panel?: ParameterPanel;
  charts?: Array<NativeChart>;
  chartRefreshSeconds?: number;
  fill?: EntryForm;
  stage?: ReportStage;
  workbookProof?: WorkbookProof;
};

export type ReportDocument = BlockReport | CellGridReport;

export type Threshold = {
  op: 'lt' | 'le' | 'eq' | 'ne' | 'gt' | 'ge';
  value: DecimalText;
  style: SymbolId;
};

export type ReportTemplate = {
  format: 'auraboot.report-template';
  version: 2;
  dsl: ReportDocument;
};

export type ExecutionPolicy = {
  storage: 'sparse' | 'auto';
  refresh: 'full' | 'incrementalPreferred';
  maxLogical: number;
  maxStored: number;
  maxWindow: number;
  maxExport: number;
};

export type RepeatBand = {
  id: SymbolId;
  firstRow: SymbolId;
  lastRow: SymbolId;
  anchor: SymbolId;
  parentBand?: SymbolId;
  relation?: SymbolId;
  empty: 'omit' | 'placeholder';
  keepTogether: boolean;
};

export type JoinKey = {
  master: SymbolId;
  detail: SymbolId;
};

export type DetailRelation = {
  id: SymbolId;
  dataset: SymbolId;
  keys: Array<JoinKey>;
  cardinality: 'oneToOne' | 'oneToMany';
  orphans: 'reject' | 'ignore';
  empty: 'null' | 'zero';
};

export type MonthAxis = {
  id: SymbolId;
  field: SymbolId;
  period: SymbolId;
  levels: Array<'year' | 'quarter' | 'month'>;
  domain: 'calendar' | 'observed';
  direction: 'asc' | 'desc';
};

export type GridAnalytics = {
  bands: Array<RepeatBand>;
  relations: Array<DetailRelation>;
  axes: Array<MonthAxis>;
};

export type WindowOperation =
  | {
      op: 'nth';
      index: number;
    }
  | {
      op: 'lag';
      offset: number;
      skipNulls: boolean;
    }
  | {
      op: 'growth';
      months: number;
      missing: 'null';
    }
  | {
      op: 'runningSum';
      frame: 'unboundedToCurrent';
    }
  | {
      op: 'rank';
      ties: 'competition' | 'dense';
      direction: 'asc' | 'desc';
    }
  | {
      op: 'movingAverage';
      months: number;
    }
  | {
      op: 'yearToDate';
      startMonth: number;
    };

export type WindowValue = {
  kind: 'window';
  input: SymbolId;
  axis: SymbolId;
  partitionBy: Array<SymbolId>;
  orderBy: SymbolId;
  at: 'current' | 'lastPeriod';
  operation: WindowOperation;
};

export type SubreportValue = {
  kind: 'subreport';
  reportCode: SymbolId;
  revision: number;
  relation: SymbolId;
  bindings: Array<SubreportBinding>;
};

export type BandMember = {
  kind: 'bandMember';
  field: SymbolId;
};

export type AxisMember = {
  kind: 'axisMember';
  axis: SymbolId;
  level: 'year' | 'quarter' | 'month';
};

export type DetailField = {
  kind: 'detailField';
  relation: SymbolId;
  field: SymbolId;
};

export type DetailAggregate = {
  kind: 'detailAggregate';
  relation: SymbolId;
  measure: SymbolId;
};

export type SubreportBinding =
  | {
      parameter: SymbolId;
      field: SymbolId;
    }
  | {
      parameter: SymbolId;
      param: SymbolId;
    };

export type CellRule = {
  op: 'lt' | 'le' | 'eq' | 'ne' | 'gt' | 'ge' | 'always' | 'formula';
  value?: DecimalText;
  style?: SymbolId;
  expr?: CellExpr;
  stop?: boolean;
  disabled?: boolean;
  hide?: 'row' | 'column';
  visual?: 'bar' | 'scale' | 'icons';
  low?: Color;
  mid?: Color;
  high?: Color;
  minimum?: DecimalText;
  maximum?: DecimalText;
  icons?: 'arrows' | 'lights';
  domainId?: SymbolId;
  cuts?: Array<DecimalText>;
  absoluteCuts?: boolean;
};

export type ArrayExpr =
  | {
      kind: 'array';
      op: 'filter';
      input: CellSet | ArrayExpr;
      include: CellSet;
      compare?: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le';
      criterion?:
        | {
            kind: 'literal';
            text: string;
          }
        | CellExpr;
      fallback?:
        | {
            kind: 'literal';
            text: string;
          }
        | CellExpr;
    }
  | {
      kind: 'array';
      op: 'unique';
      input: CellSet | ArrayExpr;
      byColumn?: boolean;
      once?: boolean;
    }
  | {
      kind: 'array';
      op: 'sort';
      input: CellSet | ArrayExpr;
      index?: number;
      order?: 1 | -1;
      byColumn?: boolean;
    };

export type GridAnalysis = {
  levels: Array<SymbolId>;
  details: Array<SymbolId>;
  amount?: SymbolId;
  trigger?: SymbolId;
  jump?: {
    pid: string;
    mapping: Array<{
      field: SymbolId;
      parameter: SymbolId;
    }>;
  };
};

export type PanelControl = {
  parameter: SymbolId;
  widget:
    | 'auto'
    | 'chips'
    | 'search'
    | 'slider'
    | 'toggle'
    | 'monthRange'
    | 'lookup'
    | 'organization'
    | 'department'
    | 'member';
  span: number;
  section?: string;
  choices?: Array<Option>;
  minimum?: string;
  maximum?: string;
  step?: string;
  hidden?: boolean;
  disabled?: boolean;
  lookup?: {
    dataset: SymbolId;
    valueField: SymbolId;
    labelField: SymbolId;
    dependsOn?: SymbolId;
    filterField?: SymbolId;
    parentField?: SymbolId;
  };
};

export type PanelValue = {
  fromKind: 'event' | 'parameter' | 'literal';
  parameter?: SymbolId;
  text?: string;
  transform?:
    | 'identity'
    | 'upper'
    | 'lower'
    | 'trim'
    | 'year'
    | 'start'
    | 'end'
    | 'add'
    | 'multiply';
  operand?: string;
};

export type PanelCondition = {
  left: PanelValue;
  op: 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge' | 'contains' | 'empty' | 'filled';
  right: PanelValue;
};

export type PanelAction = {
  kind:
    | 'set'
    | 'clear'
    | 'reset'
    | 'show'
    | 'hide'
    | 'enable'
    | 'disable'
    | 'refresh';
  parameter?: SymbolId;
  value?: PanelValue;
};

export type PanelRule = {
  event: 'load' | 'change' | 'pick' | 'dashboard' | 'click' | 'brush' | 'drill';
  source?: SymbolId;
  label?: string;
  match?: 'all' | 'any';
  conditions: Array<PanelCondition>;
  actions: Array<PanelAction>;
  enabled?: boolean;
  stopOnMatch?: boolean;
  title?: string;
};

export type PanelDashboard = {
  pid: string;
  group: string;
  field: SymbolId;
  parameter: SymbolId;
};

export type ParameterPanel = {
  columns: number;
  controls: Array<PanelControl>;
  rules: Array<PanelRule>;
  dashboard?: PanelDashboard;
};

export type NativeChart = {
  id: SymbolId;
  title: string;
  dataset: SymbolId;
  levels: Array<SymbolId>;
  aggregate: 'count' | 'sum' | 'avg' | 'min' | 'max';
  field?: SymbolId;
  mark:
    | 'bar'
    | 'line'
    | 'area'
    | 'horizontalBar'
    | 'pie'
    | 'donut'
    | 'scatter'
    | 'bubble'
    | 'radar'
    | 'funnel'
    | 'waterfall'
    | 'heatmap'
    | 'gauge'
    | 'region'
    | 'track'
    | 'flow';
  color: Color;
  group: SymbolId;
  channels?: {
    x?: SymbolId;
    y?: SymbolId;
    size?: SymbolId;
    order?: SymbolId;
    toX?: SymbolId;
    toY?: SymbolId;
  };
  goal?: number;
  regions?: Array<{
    key: string;
    level?: SymbolId;
    label?: string;
    rings: Array<Array<Array<number>>>;
    parent?: string;
  }>;
};

export type GridSeries = {
  source: SymbolId;
  end?: SymbolId;
  label: string;
  axis: 'left' | 'right';
  mark: 'bar' | 'line';
  color: string;
};

export type GridChart = {
  category: SymbolId;
  categoryEnd?: SymbolId;
  title?: string;
  titleCell?: SymbolId;
  labels?: boolean;
  threshold?: DecimalText;
  rightThreshold?: DecimalText;
  stack?: 'none' | 'stacked' | 'percent';
  floating?: {
    rows: number;
    columns: number;
    layer: number;
  };
  series: Array<GridSeries>;
};

export type PeriodUnit =
  | 'day'
  | 'month'
  | 'quarter'
  | 'year'
  | 'fiscalYear'
  | 'fiscalQuarter'
  | 'fiscalMonth'
  | 'fiscal445';

export type ReportPeriod = {
  unit: PeriodUnit;
  firstMonth: number;
  anchor?: string;
  formula?: string;
  offset?: number;
};

export type EntryColumn = {
  field: SymbolId;
  cell?: SymbolId;
  required: boolean;
  initial?: string;
  choices?: Array<string>;
  minimum?: number;
  maximum?: number;
  formula?: {
    left: SymbolId;
    right: SymbolId;
    op: 'add' | 'subtract' | 'multiply' | 'divide';
  };
  region?: {
    dataset: SymbolId;
    field: SymbolId;
    mode: 'broadcast' | 'row' | 'sum' | 'count';
  };
};

export type EntryTable = {
  dataset: SymbolId;
  title: string;
  single: boolean;
  columns: Array<EntryColumn>;
  link?: JoinKey;
  unique?: SymbolId;
};

export type EntryForm = {
  review: boolean;
  workflowKey?: string;
  tables: Array<EntryTable>;
};

export type ReportStage = {
  seconds: number;
  theme: 'paper' | 'night' | 'ocean';
  effect: 'none' | 'fade' | 'slide';
  items: Array<{
    id: SymbolId;
    page: number;
    x: number;
    y: number;
    w: number;
    h: number;
    bundle?: number;
  }>;
};

export type InputTest = {
  source: SymbolId;
  op:
    | 'present'
    | 'empty'
    | 'eq'
    | 'ne'
    | 'gt'
    | 'ge'
    | 'lt'
    | 'le'
    | 'contains';
  value?: string;
  compareTo?: SymbolId;
};

export type InputGroup = {
  match: 'all' | 'any' | 'none';
  terms: Array<InputCondition>;
};

export type InputCondition = InputTest | InputGroup;

export type AnalysisQuery = {
  type: 'aggregate';
  modelCode: SymbolId;
  semanticModelCode?: SymbolId;
  dimensions?: Array<string>;
  metrics: Array<{
    field: string;
    aggregation: 'count' | 'count_distinct' | 'sum' | 'avg' | 'max' | 'min';
    alias?: string;
  }>;
  filters?: Array<{
    field: string;
    operator:
      | 'eq'
      | 'ne'
      | 'gt'
      | 'gte'
      | 'lt'
      | 'lte'
      | 'in'
      | 'not_in'
      | 'like';
    value: Scalar | Array<Scalar>;
    logic?: 'and';
  }>;
  orderBy?: Array<{
    field: string;
    direction: 'asc' | 'desc';
  }>;
  timeRange?: {
    field: string;
    preset:
      | 'ytd'
      | 'mtd'
      | 'qtd'
      | 'last_7_days'
      | 'last_30_days'
      | 'last_month'
      | 'custom';
    from?: string;
    to?: string;
  };
  limit: number;
};

export type ImportCheck = {
  id: SymbolId;
  ref: string;
  content: Content;
  chart?: GridChart;
  field?: SymbolId;
  fieldType?: 'integer' | 'decimal';
  original?: DecimalText;
  locked?: boolean;
  formula?: string;
  groupMatch?: Array<GroupMatch>;
  appearance?: Style;
  format?: Format;
};

export type ImportSheet = {
  name: string;
  dataset: SymbolId;
  page: Page;
  headers: number;
  breaks: Array<SymbolId>;
  merges: Array<Merge>;
  checks: Array<ImportCheck>;
  widths?: Array<number>;
  heights?: Array<number>;
};

export type WorkbookProof = {
  sheets: Array<ImportSheet>;
  omissions: Array<string>;
  archive?: string;
  digest?: string;
  inputs?: Array<{
    id: SymbolId;
    value: string;
  }>;
};

export type GroupMatch = {
  field: SymbolId;
  value: string;
};
