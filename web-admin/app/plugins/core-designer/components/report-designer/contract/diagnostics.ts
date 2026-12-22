import type { Label } from './inspection';
import type { ReportDocument, CellExpr } from './report';
import { Coordinates } from './grid/coordinates';
import { formulaText } from './grid/language';

export type Metric = 'ROWS' | 'MISSING' | 'REPEATED' | 'SCANNED' | 'MILLIS' | 'COST';
export type PolicyRule = {
  name: string;
  scope: 'all' | 'block' | 'cellGrid';
  metric: Metric;
  comparison: 'ABOVE' | 'BELOW';
  threshold: number;
  penalty: number;
  blocking: boolean;
};
export type Settings = { editable: boolean; policy: { revision: number; rules: PolicyRule[] } };
export type Read = {
  sheet: string;
  dataset: number;
  history: boolean;
  strategy: string;
  scanned: number;
  rows: number;
  missing: number;
  repeated: number;
  millis: number;
  unavailable: boolean;
  plan: { kind: string; depth: number; rows: number; cost: number }[];
};
export type Audit = {
  pid?: string;
  title: string;
  revision: number;
  mode: string;
  reads: Read[];
  policyRevision: number;
  failure?: string;
  assessment?: {
    score: number;
    blocked: boolean;
    issues: { read: number; kind: string; rule?: string; deduction: number; blocking: boolean }[];
  };
};
export function validRule(r: PolicyRule) {
  return (
    !!r.name.trim() &&
    r.name.length <= 60 &&
    Number.isFinite(r.threshold) &&
    r.threshold >= 0 &&
    r.threshold <= 1e12 &&
    Number.isInteger(r.penalty) &&
    r.penalty >= 1 &&
    r.penalty <= 100 &&
    (!r.blocking || !['MILLIS', 'COST'].includes(r.metric))
  );
}
export function advice(key: string, t: Label) {
  const hints: Record<string, string> = {
    EMPTY: t(
      '未读取到记录，请核对参数范围、权限和关联条件。',
      'Check parameter range, access and join conditions.',
    ),
    MISSING: t(
      '存在空值或空白文本，请核对可空字段和清洗步骤。',
      'Review nullable fields and cleaning steps.',
    ),
    GRAIN: t(
      '分组键重复，汇总报表可能正常。请核对关联基数，避免重复计数。',
      'Repeated group keys may be valid. Check join cardinality before aggregating.',
    ),
    SLOW: t(
      '读取较慢，缩小日期范围或将稳定结果物化后复用。',
      'Narrow the time range or materialize stable results.',
    ),
    PUSHDOWN: t(
      '返回比例低，优先把筛选和聚合下推到数据源。',
      'Push filters and grouping down to the data source.',
    ),
    SCAN: t(
      '检测到顺序扫描。小表通常合理，大表请核对筛选列索引和统计信息。',
      'Sequential scans can suit small tables. Check filter indexes and statistics on large tables.',
    ),
    SORT: t(
      '排序规模较大，减少排序键或核对复合索引顺序。',
      'Reduce sort keys or check composite index order.',
    ),
    JOIN: t(
      '高成本嵌套循环，请检查关联键索引并预聚合。',
      'Check join-key indexes and pre-aggregate before a costly nested loop.',
    ),
  };
  return (
    hints[key] ?? t('检查自定义阈值与数据范围。', 'Check the custom threshold and data range.')
  );
}

// Only propose a semantic change for a plain cell denominator; the user must accept it.
export function formulaRepair(doc: ReportDocument, id: string) {
  if (doc.layout.kind !== 'cellGrid' || doc.policy.divisionByZero !== 'error') return;
  const idx = new Coordinates(doc.layout);
  if (!idx.owners.has(id)) return;
  const content = idx.byId(id).content;
  if (content.kind !== 'formula') return;
  const expr = content.expr;
  if (expr.kind !== 'binary' || expr.op !== 'div' || expr.right.kind !== 'cell' || expr.right.spill)
    return;
  const zero: CellExpr = { kind: 'number', value: '0' };
  const guarded: CellExpr = {
    kind: 'if',
    condition: { kind: 'binary', op: 'eq', left: expr.right, right: zero },
    then: zero,
    else: expr,
  };
  return {
    before: formulaText(expr, idx),
    after: formulaText(guarded, idx),
    change: (draft: ReportDocument) => {
      if (draft.layout.kind === 'cellGrid')
        new Coordinates(draft.layout).byId(id).content = { kind: 'formula', expr: guarded };
    },
  };
}
