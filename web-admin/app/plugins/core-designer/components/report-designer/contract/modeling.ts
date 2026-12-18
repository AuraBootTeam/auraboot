import type { Dataset, Field, MetricExpr, Parameter, ReportDocument } from './report';
export type Binary = Extract<MetricExpr, { kind: 'binary' }>['op'];
export const symbols: Record<Binary, string> = {
  add: '+',
  sub: '−',
  mul: '×',
  div: '÷',
  eq: '=',
  ne: '≠',
  lt: '<',
  le: '≤',
  gt: '>',
  ge: '≥',
};
export function decimal(s: string) {
  return s.length <= 48 && /^-?(0|[1-9][0-9]*)([.][0-9]+)?$/.test(s);
}
export function numeric(f: Field) {
  return f.type === 'decimal' || f.type === 'integer';
}
export function parameterKind(f: Field, range: boolean) {
  if (f.type === 'date') return range ? 'dateRange' : 'date';
  return numeric(f) ? 'number' : 'text';
}
export function validDefault(p: Parameter) {
  const v = p.default;
  if (v === undefined) return true;
  if (typeof v === 'object') return !!v.start && !!v.end && v.start <= v.end;
  return p.kind === 'number' ? decimal(v) : !!v.trim();
}
export function formulaText(e: MetricExpr, doc: ReportDocument): string {
  const show = (x: MetricExpr) => formulaText(x, doc);
  switch (e.kind) {
    case 'measure':
      return doc.measures.find((m) => m.id === e.measure)?.label ?? '?';
    case 'number':
      return e.value;
    case 'abs':
      return 'ABS(' + show(e.value) + ')';
    case 'round':
      return 'ROUND(' + show(e.value) + ', ' + e.scale + ')';
    case 'if':
      return 'IF(' + [e.condition, e.then, e.else].map(show).join(', ') + ')';
    case 'binary':
      return '(' + show(e.left) + ' ' + symbols[e.op] + ' ' + show(e.right) + ')';
  }
}
export function validFormula(expr: MetricExpr, doc: ReportDocument, ds: Dataset) {
  let count = 0,
    refs = 0;
  const ids = new Set(doc.measures.filter((m) => m.dataset === ds.id).map((m) => m.id));
  function visit(e: MetricExpr, depth: number, condition = false): boolean {
    if (depth > 10 || ++count > 127) return false;
    const comparison = e.kind === 'binary' && !['add', 'sub', 'mul', 'div'].includes(e.op);
    if (condition !== comparison) return false;
    switch (e.kind) {
      case 'measure':
        refs++;
        return ids.has(e.measure);
      case 'number':
        return decimal(e.value);
      case 'abs':
        return visit(e.value, depth + 1);
      case 'round':
        return (
          Number.isInteger(e.scale) && e.scale >= 0 && e.scale <= 12 && visit(e.value, depth + 1)
        );
      case 'if':
        return (
          visit(e.condition, depth + 1, true) &&
          visit(e.then, depth + 1) &&
          visit(e.else, depth + 1)
        );
      case 'binary':
        return visit(e.left, depth + 1) && visit(e.right, depth + 1);
    }
  }
  return visit(expr, 1) && refs > 0;
}

// Exclude the edited measure and its transitive dependents, regardless of declaration order.
export function operands(doc: ReportDocument, dataset: string, editing?: string) {
  const reverse = new Map<string, string[]>();
  function walk(e: MetricExpr, id: string) {
    switch (e.kind) {
      case 'measure': {
        const targets = reverse.get(e.measure) ?? [];
        targets.push(id);
        reverse.set(e.measure, targets);
        break;
      }
      case 'binary':
        walk(e.left, id);
        walk(e.right, id);
        break;
      case 'if':
        walk(e.condition, id);
        walk(e.then, id);
        walk(e.else, id);
        break;
      case 'round':
      case 'abs':
        walk(e.value, id);
        break;
    }
  }
  for (const m of doc.measures) if (m.kind === 'derived') walk(m.expr, m.id);
  const blocked = new Set(editing ? [editing] : []);
  for (const id of blocked) for (const dependent of reverse.get(id) ?? []) blocked.add(dependent);
  return doc.measures.filter((m) => m.dataset === dataset && !blocked.has(m.id));
}
