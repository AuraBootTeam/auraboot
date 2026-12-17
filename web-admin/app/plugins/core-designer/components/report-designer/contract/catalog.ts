import { blank, uid, write } from './grid/commands';
import { newBlockReport } from './blockCommands';
import { request } from '../services/reportDesignerService';
import type { BlockReport, Dataset, Measure, Field, ReportDocument } from './report';
export const api = '/api/report-datasets';
export type Recipe = { document: BlockReport; joins: Join[] };
export type Join = {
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
  fields: Field[];
  grain: string[];
  count: number;
  quality: {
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
  metrics: { code: string; version: string }[];
};
export const post = <T>(suffix: string, value: unknown) =>
  request<T>(api + suffix, { method: 'POST', body: JSON.stringify(value) });
export const inspect = (recipe: Recipe) => post<Inspection>('/preflight', recipe);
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
    document: { ...doc, datasets: [...doc.datasets, ds], measures: [...doc.measures, ...metrics] },
    joins: [
      ...recipe.joins,
      {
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
  return recipe.joins.every((j) => {
    const ds = recipe.document.datasets.find((d) => d.id === j.dataset)!;
    return (
      j.keys.length > 0 &&
      j.keys.every(
        (k) =>
          k.master &&
          k.detail &&
          ds.fields.some(
            (f) =>
              !f.nullable &&
              f.id === k.detail &&
              f.type === recipe.document.datasets[0].fields.find((x) => x.id === k.master)?.type,
          ),
      ) &&
      ['master', 'detail'].every(
        (k) => new Set(j.keys.map((pair) => pair[k as 'master' | 'detail'])).size === j.keys.length,
      ) &&
      recipe.document.measures.some((m) => m.dataset === ds.id)
    );
  });
}
export function shared(v: Revision, result: Inspection, id = 'main'): Dataset {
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
