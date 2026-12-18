import type { Recipe } from './catalog';
import type { Field, MetricExpr } from './report';
import { parseFormula } from './grid/language';
import { GridError } from './grid/coordinates';
import { numeric } from './modeling';

export const kinds = [
  'clean',
  'filter',
  'sort',
  'dedupe',
  'calculate',
  'append',
  'group',
  'pivot',
  'unpivot',
] as const;
export type Kind = (typeof kinds)[number];
export type Metric = { field: string; op: string; id: string; label: string };
export type Transform =
  | { kind: 'clean' | 'filter'; field: string; op: string; value: string; find: string }
  | { kind: 'sort'; field: string; direction: 'asc' | 'desc' }
  | { kind: 'dedupe'; keys: string[] }
  | { kind: 'calculate'; id: string; label: string; expr: MetricExpr }
  | { kind: 'append'; dataset: string; mapping: Record<string, string> }
  | { kind: 'group'; scaled?: boolean; keys: string[]; metrics: Metric[] }
  | {
      kind: 'pivot';
      keys: string[];
      field: string;
      op: string;
      axis: string;
      columns: { id: string; value: string }[];
    }
  | {
      kind: 'unpivot';
      columns: string[];
      axis: string;
      id: string;
      label: string;
      dropNull: boolean;
    };
export type Stage = {
  index: number;
  kind: Kind | 'source';
  pass: number;
  input: number;
  output: number;
  fields: Field[];
  grain: string[];
  sample: Record<string, unknown>[];
};
export function appended(r: Recipe, id: string) {
  return r.steps?.some((s) => s.kind === 'append' && s.dataset === id) ?? false;
}
export function expression(source: string, fields: Field[]) {
  try {
    const result = parseFormula(
      source,
      fields.filter(numeric).map((f) => f.id),
    );
    return { expr: result.expr, dependencies: [...new Set(result.references.map((r) => r.id))] };
  } catch (e) {
    if (e instanceof GridError) return { error: e.code, at: e.at + 1 };
    throw e;
  }
}
const column = (id: string, label: string): Field => ({
  id,
  label,
  type: 'decimal',
  nullable: true,
});
export function projection(recipe: Recipe, end: number) {
  const root = recipe.document.datasets[0];
  let fields = [
    ...root.fields,
    ...recipe.document.measures
      .filter((m) => m.dataset !== root.id || m.kind === 'metric')
      .map((m) => column(m.id, m.label)),
    ...(recipe.distincts ?? []).map((m) => column(m.id, m.label)),
    ...(recipe.summaries ?? []).map((m) => column(m.id, m.label)),
    ...(recipe.ratios ?? []).map((m) => column(m.id, m.label)),
  ];
  let grain = root.grain;
  for (const s of recipe.steps?.slice(0, end) ?? []) {
    switch (s.kind) {
      case 'calculate':
        fields.push(column(s.id, s.label));
        break;
      case 'group':
      case 'pivot':
        grain = s.keys;
        fields = grain.flatMap((k) =>
          fields.filter((f) => f.id === k).map((f) => ({ ...f, nullable: false })),
        );
        fields.push(
          ...(s.kind === 'group'
            ? s.metrics.map((m) => column(m.id, m.label))
            : s.columns.map((c) => column(c.id, c.value))),
        );
        break;
      case 'unpivot': {
        const type = fields.find((f) => f.id === s.columns[0])?.type ?? 'decimal';
        fields = fields.filter((f) => !s.columns.includes(f.id));
        fields.push(
          { id: s.axis, label: s.axis, type: 'string', nullable: false },
          { ...column(s.id, s.label), type },
        );
        grain = [...grain, s.axis];
        break;
      }
    }
  }
  return { fields, grain };
}
export function move(steps: Transform[], from: number, to: number) {
  const copy = [...steps];
  if (from >= 0 && from < copy.length && to >= 0 && to < copy.length)
    copy.splice(to, 0, copy.splice(from, 1)[0]);
  return copy;
}
export function validName(id: string) {
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(id);
}
