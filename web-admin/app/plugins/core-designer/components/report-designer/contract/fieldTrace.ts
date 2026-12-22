import type { Recipe } from './catalog';
import type { MetricExpr, Dataset } from './report';
import type { Kind } from './preparation';
import { formulaText } from './grid/language';

export type TraceNode = {
  index: number;
  kind: Kind | 'source' | 'join' | 'scope' | 'missing';
  label: string;
  operation?: string;
  detail?: string;
  dataset?: string;
  inputs: TraceNode[];
  controls: TraceNode[];
};

function references(expr: MetricExpr): string[] {
  const fields = new Set<string>();
  function visit(n: MetricExpr) {
    switch (n.kind) {
      case 'measure':
        fields.add(n.measure);
        break;
      case 'binary':
        visit(n.left);
        visit(n.right);
        break;
      case 'if':
        visit(n.condition);
        visit(n.then);
        visit(n.else);
        break;
      case 'abs':
      case 'round':
        visit(n.value);
        break;
    }
  }
  visit(expr);
  return [...fields];
}

function origin(ds: Dataset) {
  const s = ds.source;
  switch (s.kind) {
    case 'model':
      return s.modelCode;
    case 'namedQuery':
      return s.queryCode;
    case 'semantic':
      return s.modelCode + ' v' + s.version;
    case 'analysis':
      return s.query.semanticModelCode ?? s.query.modelCode;
    case 'aggregate':
      return s.queryRef + ' v' + s.version;
    default:
      return s.code + ' v' + s.version;
  }
}

// Bind inputs to their own stage. Reused field names must not create cycles.
export function fieldTrace(recipe: Recipe, end: number, selected: string) {
  const { datasets, measures } = recipe.document;
  const master = datasets[0];
  const physical = new Map<string, TraceNode>();
  const source = (dataset: string, id: string) => {
    const key = JSON.stringify([dataset, id]);
    const known = physical.get(key);
    if (known) return known;
    const ds = datasets.find((d) => d.id === dataset);
    const f = ds?.fields.find((v) => v.id === id);
    const node: TraceNode = {
      index: 0,
      kind: ds && f ? 'source' : 'missing',
      dataset,
      label: f?.label ?? id,
      detail: ds ? origin(ds) + ' · ' + id : id,
      inputs: [],
      controls: [],
    };
    physical.set(key, node);
    return node;
  };
  const controls: TraceNode[] = [];
  const scoped = new Set<string>();
  function scope(dataset: string, index: number) {
    if (scoped.has(dataset)) return;
    scoped.add(dataset);
    const ds = datasets.find((d) => d.id === dataset);
    for (const filter of ds?.filters ?? []) {
      controls.push({
        index,
        kind: 'scope',
        dataset,
        label: source(dataset, filter.field).label,
        operation: filter.operator,
        detail: filter.value.kind === 'param' ? filter.value.param : undefined,
        inputs: [source(dataset, filter.field)],
        controls: [],
      });
    }
  }
  scope(master.id, 0);
  let fields = new Map(master.fields.map((f) => [f.id, source(master.id, f.id)]));
  const missing = (label: string): TraceNode => ({
    index: 0,
    kind: 'missing',
    label,
    inputs: [],
    controls: [],
  });
  const read = (id: string) => fields.get(id) ?? missing(id);
  const joins = new Map(recipe.joins.map((j) => [j.dataset, j]));
  const resolved = new Set<string>();
  function link(dataset: string) {
    if (resolved.has(dataset)) return;
    resolved.add(dataset);
    scope(dataset, 0);
    const join = joins.get(dataset);
    if (!join) return;
    const parent = join.parent ?? master.id;
    link(parent);
    const keys = join.keys.flatMap((k) => [source(parent, k.master), source(dataset, k.detail)]);
    controls.push({
      index: 0,
      kind: 'join',
      dataset,
      label: parent + ' → ' + dataset,
      inputs: keys,
      controls: [],
    });
  }
  const definitions = new Map<string, () => TraceNode>();
  function measure(id: string): TraceNode {
    const make = definitions.get(id);
    if (!make) return read(id);
    definitions.delete(id);
    const node = make();
    fields.set(id, node);
    return node;
  }
  function metric(
    dataset: string,
    label: string,
    operation: string,
    inputs: TraceNode[],
    detail?: string,
  ): TraceNode {
    link(dataset);
    const join = joins.get(dataset);
    if (join?.weightField) inputs.push(source(join.parent ?? master.id, join.weightField));
    return {
      index: 0,
      kind: 'source',
      label,
      dataset,
      operation,
      inputs,
      controls: [],
      detail: [
        detail,
        join?.weightField ? '× ' + inputs.at(-1)?.label : join?.splitEqually ? '÷ N' : '',
      ]
        .filter(Boolean)
        .join(' · '),
    };
  }
  for (const m of measures)
    definitions.set(m.id, () => {
      switch (m.kind) {
        case 'aggregate':
          return metric(m.dataset, m.label, m.op, [source(m.dataset, m.field)]);
        case 'countRows':
          return metric(m.dataset, m.label, 'countRows', []);
        case 'metric':
          return metric(m.dataset, m.label, 'metric', [], m.metricCode + ' v' + m.version);
        case 'derived':
          return metric(
            m.dataset,
            m.label,
            'calculate',
            references(m.expr).map(measure),
            formulaText(m.expr),
          );
      }
    });
  for (const m of recipe.distincts ?? [])
    definitions.set(m.id, () =>
      metric(m.dataset, m.label, 'distinct', [source(m.dataset, m.field)]),
    );
  for (const m of recipe.summaries ?? [])
    definitions.set(m.id, () =>
      metric(m.dataset, m.label, m.op, [source(m.dataset, m.field), source(m.dataset, m.basis)]),
    );
  for (const m of recipe.ratios ?? [])
    definitions.set(m.id, () => ({
      index: 0,
      kind: 'source',
      label: m.label,
      operation: 'ratio',
      inputs: [measure(m.numerator), measure(m.denominator)],
      controls: [],
    }));
  for (const id of [...definitions.keys()]) measure(id);

  for (const [i, s] of (recipe.steps ?? []).slice(0, end).entries()) {
    const node = (
      label: string,
      inputs: TraceNode[],
      operation?: string,
      detail?: string,
    ): TraceNode => ({
      index: i + 1,
      kind: s.kind,
      label,
      operation,
      detail,
      inputs,
      controls: [],
    });
    switch (s.kind) {
      case 'calculate':
        fields.set(
          s.id,
          node(s.label, references(s.expr).map(read), undefined, formulaText(s.expr)),
        );
        break;
      case 'clean':
        if (s.op === 'dropBlank') controls.push(node(read(s.field).label, [read(s.field)], s.op));
        else
          fields.set(
            s.field,
            node(
              read(s.field).label,
              [read(s.field)],
              s.op,
              s.op === 'replace' ? s.find + ' → ' + s.value : s.op === 'fill' ? s.value : undefined,
            ),
          );
        break;
      case 'filter':
        controls.push(node(read(s.field).label, [read(s.field)], s.op, s.value));
        break;
      case 'sort':
        controls.push(node(read(s.field).label, [read(s.field)], s.direction));
        break;
      case 'dedupe':
        controls.push(node(s.keys.map((k) => read(k).label).join(' + '), s.keys.map(read)));
        break;
      case 'append':
        scope(s.dataset, i + 1);
        for (const [id, input] of fields) {
          const extra = source(s.dataset, s.mapping[id]);
          fields.set(
            id,
            node(input.label, [input, extra], undefined, s.dataset + ' · ' + extra.label),
          );
        }
        break;
      case 'group':
      case 'pivot': {
        const keys = s.keys.map(read);
        const next = new Map(s.keys.map((k) => [k, read(k)]));
        controls.push(node(keys.map((k) => k.label).join(' + '), keys, 'keys'));
        if (s.kind === 'group') {
          for (const m of s.metrics) next.set(m.id, node(m.label, [read(m.field)], m.op));
        } else {
          for (const c of s.columns) {
            const out = node(c.value, [read(s.field)], s.op, read(s.axis).label + ' = ' + c.value);
            out.controls.push(read(s.axis));
            next.set(c.id, out);
          }
        }
        fields = next;
        break;
      }
      case 'unpivot': {
        const columns = s.columns.map(read);
        if (s.dropNull) controls.push(node(s.label, columns, 'dropBlank'));
        for (const c of s.columns) fields.delete(c);
        fields.set(s.id, node(s.label, columns, undefined, s.columns.join(' + ')));
        fields.set(s.axis, node(s.axis, [], 'columnNames', s.columns.join(' / ')));
        break;
      }
    }
  }

  // Walk the shared graph once per role, keeping value and row influences distinct.
  const values = new Set<TraceNode>();
  const context = new Set<TraceNode>();
  function walk(node: TraceNode, role: Set<TraceNode>) {
    if (role.has(node)) return;
    role.add(node);
    for (const input of node.inputs) walk(input, role);
    for (const control of node.controls) walk(control, context);
  }
  walk(read(selected), values);
  for (const c of controls) walk(c, context);
  const order = (a: TraceNode, b: TraceNode) => b.index - a.index;
  return {
    values: [...values].sort(order),
    context: [...context].filter((c) => !values.has(c)).sort(order),
  };
}
