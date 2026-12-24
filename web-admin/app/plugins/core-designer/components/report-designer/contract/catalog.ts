import { appended, type Transform, type Stage } from './preparation';
import { blank, uid, write } from './grid/commands';
import { newBlockReport } from './blockCommands';
import { request } from '../services/reportDesignerService';
import type { BlockReport, Dataset, Measure, Field, ReportDocument } from './report';
export const api = '/api/report-datasets';
export type Recipe = {
  document: BlockReport;
  joins: Join[];
  steps?: Transform[];
  distributed?: boolean;
  positions?: Record<string, Point>;
  ratios?: { id: string; label: string; numerator: string; denominator: string }[];
  summaries?: {
    id: string;
    label: string;
    dataset: string;
    field: string;
    op: 'weighted' | 'opening' | 'closing';
    basis: string;
  }[];
  distincts?: { id: string; label: string; dataset: string; field: string }[];
};
export type Point = { x: number; y: number };
export type Join = {
  splitEqually?: boolean;
  weightField?: string;
  parent?: string;
  dataset: string;
  keys: { master: string; detail: string }[];
  unique: boolean;
  rejectOrphans: boolean;
  fillZero: boolean;
};
export type Revision = {
  code: string;
  title: string;
  revision: number;
  action: 'DRAFT' | 'PUBLISH' | 'ROLLBACK' | 'WITHDRAW';
  restoredFrom?: number;
  author: number;
  created: string;
};
export type Inspection = {
  cost?: {
    inputBudget: number;
    projectedBytes: number;
    inputRows: number;
    partialRows: number;
    spillRuns: number;
    spillBytes: number;
  };
  stages?: Stage[];
  exchange?: {
    partitions: number;
    reused: number;
    sqlOperators: number;
    sqlStatements: number;
    workers: number;
    retries: number;
    materialized: boolean;
  };
  fields: Field[];
  grain: string[];
  count: number;
  plan?: {
    parent?: string;
    dataset: string;
    input: number;
    linked: number;
    groups: number;
    outputs: string[];
    keys: Join['keys'];
  }[];
  quality: {
    cardinality?: string;
    dataset: string;
    rows: number;
    matched: number;
    missing: number;
    orphans: number;
    duplicateKeys: number;
  }[];
  issues: string[];
  sample: Record<string, unknown>[];
};
export type CatalogSource = {
  code: string;
  title: string;
  version: string;
  fields: { id: string; type: string; sortable: boolean }[];
  metrics: { code: string; version: string; labels?: Record<string, string> }[];
};
export const post = <T>(suffix: string, value: unknown) =>
  request<T>(api + suffix, { method: 'POST', body: JSON.stringify(value) });
export const inspect = (recipe: Recipe, through?: number) =>
  post<Inspection>('/preflight' + (through === undefined ? '' : '?through=' + through), recipe);
export function current(history: Revision[]) {
  const entry = history.find((v) => v.action !== 'DRAFT');
  return entry?.action === 'WITHDRAW' ? undefined : entry;
}
export function attach(
  recipe: Recipe | undefined,
  ds: Dataset,
  metrics: Measure[],
  title: string,
): Recipe {
  if (!recipe)
    return {
      document: {
        ...blank(title, ds),
        measures: metrics,
        layout: {
          kind: 'block',
          blocks: [{ kind: 'richText', id: uid(), runs: [{ text: title }] }],
        },
      },
      joins: [],
    };
  const doc = recipe.document;
  const master = doc.datasets[0];
  return {
    ...recipe,
    document: { ...doc, datasets: [...doc.datasets, ds], measures: [...doc.measures, ...metrics] },
    joins: [
      ...recipe.joins,
      {
        parent: master.id,
        dataset: ds.id,
        unique: false,
        rejectOrphans: true,
        fillZero: true,
        keys: master.grain.map((id) => ({ master: id, detail: ds.grain.includes(id) ? id : '' })),
      },
    ],
  };
}
export function ready(recipe: Recipe) {
  return (
    recipe.joins.length === recipe.document.datasets.length - 1 &&
    recipe.joins.every((j) => {
      const ds = recipe.document.datasets.find((d) => d.id === j.dataset)!;
      if (appended(recipe, j.dataset)) return true;
      const source = parentOf(recipe, j);
      return (
        ds &&
        source &&
        allowed(recipe, source.id, ds.id) &&
        (!j.weightField ||
          (!j.splitEqually &&
            !j.unique &&
            source.fields.some(
              (f) => f.id === j.weightField && (f.type === 'decimal' || f.type === 'integer'),
            ))) &&
        j.keys.length > 0 &&
        j.keys.every(
          (k) =>
            k.master &&
            k.detail &&
            ds.fields.some(
              (f) =>
                !f.nullable &&
                source.fields.some((x) => x.id === k.master && !x.nullable) &&
                f.id === k.detail &&
                f.type === source.fields.find((x) => x.id === k.master)?.type,
            ),
        ) &&
        ['master', 'detail'].every(
          (k) =>
            new Set(j.keys.map((pair) => pair[k as 'master' | 'detail'])).size === j.keys.length,
        ) &&
        (recipe.document.measures.some((m) => m.dataset === ds.id) ||
          recipe.joins.some((e) => e.parent === ds.id) ||
          recipe.distincts?.some((d) => d.dataset === ds.id) === true ||
          recipe.summaries?.some((d) => d.dataset === ds.id) === true)
      );
    })
  );
}
export function shared(
  v: Pick<Revision, 'code' | 'revision'>,
  result: Inspection,
  id = 'main',
): Dataset {
  return {
    id,
    source: { kind: 'shared', code: v.code, version: v.revision },
    fields: result.fields,
    grain: result.grain,
    filters: [],
    orderBy: [],
  };
}
export function reportFrom(v: Revision, result: Inspection, grid: boolean): ReportDocument {
  const ds = shared(v, result);
  const base = blank(v.title, ds);
  const block = newBlockReport(base);
  if (!grid) return block;
  base.measures = block.measures;
  const f = ds.fields.find((x) => x.id === ds.grain[0])!;
  write(base.layout, { r: 0, c: 0 }, { kind: 'text', text: f.label });
  write(
    base.layout,
    { r: 1, c: 0 },
    { kind: 'dimension', field: f.id, expand: 'down', order: 'source' },
  );
  base.measures.slice(0, 9).forEach((m, i) => {
    write(base.layout, { r: 0, c: i + 1 }, { kind: 'text', text: m.label });
    write(base.layout, { r: 1, c: i + 1 }, { kind: 'measure', measure: m.id });
  });
  return base;
}

// Never replace a binding whose keys or column identities changed under a saved report.
export function compatible(ds: Dataset, next: Inspection) {
  return (
    next.issues.length === 0 &&
    ds.grain.length === next.grain.length &&
    ds.grain.every((key, i) => key === next.grain[i]) &&
    ds.fields.every((field) =>
      next.fields.some(
        (n) => n.id === field.id && n.type === field.type && n.nullable === field.nullable,
      ),
    )
  );
}

export function parentOf(r: Recipe, j: Join) {
  return r.document.datasets.find((d) => d.id === (j.parent ?? r.document.datasets[0].id))!;
}
export function allowed(r: Recipe, parent: string, child: string) {
  const root = r.document.datasets[0].id;
  if (
    appended(r, parent) ||
    appended(r, child) ||
    child === root ||
    !r.document.datasets.some((d) => d.id === parent)
  )
    return false;
  const seen = new Set([child]);
  while (parent !== root) {
    if (seen.has(parent)) return false;
    seen.add(parent);
    parent = r.joins.find((j) => j.dataset === parent)?.parent ?? root;
  }
  return true;
}
export function connect(r: Recipe, parent: string, child: string, master: string, detail: string) {
  const from = r.document.datasets
    .find((d) => d.id === parent)
    ?.fields.find((f) => f.id === master);
  const to = r.document.datasets.find((d) => d.id === child)?.fields.find((f) => f.id === detail);
  if (
    !allowed(r, parent, child) ||
    !from ||
    !to ||
    from.nullable ||
    to.nullable ||
    from.type !== to.type
  )
    return;
  return {
    ...r,
    joins: r.joins.map((j) =>
      j.dataset === child
        ? {
            ...j,
            parent,
            weightField: parentOf(r, j).id === parent ? j.weightField : undefined,
            keys: [
              ...(parentOf(r, j).id === parent
                ? j.keys.filter((k) => k.detail && k.master !== master && k.detail !== detail)
                : []),
              { master, detail },
            ],
          }
        : j,
    ),
  };
}
export function arrange(r: Recipe) {
  const lanes = new Map<number, number>();
  const positions: Record<string, Point> = {};
  for (const d of r.document.datasets) {
    let depth = 0,
      edge = r.joins.find((j) => j.dataset === d.id);
    while (edge && depth < 8) {
      depth++;
      const p = parentOf(r, edge);
      edge = r.joins.find((j) => j.dataset === p.id);
    }
    const y = lanes.get(depth) ?? 24;
    positions[d.id] = { x: 20 + depth * 270, y };
    lanes.set(depth, y + 226);
  }
  return positions;
}

// Recommend only on a single parent key. Composite mappings remain explicit.
export function joinOptions(r: Recipe) {
  return r.joins
    .flatMap((j) => {
      const parent = parentOf(r, j),
        child = r.document.datasets.find((d) => d.id === j.dataset);
      if (
        !child ||
        parent.grain.length !== 1 ||
        j.keys.length > 1 ||
        !allowed(r, parent.id, j.dataset)
      )
        return [];
      const master = parent.fields.find((f) => f.id === parent.grain[0]);
      if (!master || master.nullable) return [];
      return child.fields
        .filter((f) => child.grain.includes(f.id) && !f.nullable && f.type === master.type)
        .map((f) => ({
          parent: parent.id,
          child: child.id,
          master: master.id,
          detail: f.id,
          type: f.type,
          exact: f.id === master.id || f.label === master.label,
        }));
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact));
}
