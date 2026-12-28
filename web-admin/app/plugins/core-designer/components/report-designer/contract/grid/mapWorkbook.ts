import type { CellGridReport } from '../report';
import { Coordinates, GridError } from './coordinates';
import { view } from './workbook';
import { aggregate } from './GridProperties';
import { validateGrid } from './commands';

export type Binding = {
  tab: number;
  ref: string;
  field: string;
  groupMatch?: import('../report').GroupMatch[];
};

// Replace only a literal, preserving the imported cell ID used by formulas and styles.
export function mapWorkbook(base: CellGridReport, bindings: Binding[], period: string) {
  if (!bindings.length && !period) return base;
  let next = structuredClone(base);
  const seen = new Set<string>();
  for (const { tab, ref, field, groupMatch } of bindings) {
    next = view(next, tab);
    const index = new Coordinates(next.layout);
    const token = index.name + '!' + ref;
    if (!/^[A-Z]{1,3}[1-9]\d*$/.test(ref)) throw new GridError('ADDRESS', 0, token);
    let id: string;
    try {
      id = index.ref(ref, 0).cell;
    } catch {
      throw new GridError('REF', 0, token);
    }
    const point = index.point(id);
    const ds = next.datasets.find((d) => d.id === next.layout.dataset);
    if (
      seen.has(id) ||
      index.get(point)?.content.kind !== 'number' ||
      !ds?.fields.some((f) => f.id === field && ['decimal', 'integer'].includes(f.type))
    )
      throw new GridError('SLOT', 0, token);
    seen.add(id);
    if (groupMatch?.some((g) => !ds.fields.some((f) => f.id === g.field) || !g.value))
      throw new GridError('REF', 0, token);
    aggregate(next, point, field, 'sum', groupMatch);
  }
  next = view(next, base.layout.sheet?.position ?? 0);
  if (period) {
    const ds = next.datasets.find((d) => d.id === next.layout.dataset)!;
    if (
      !ds.fields.some((f) => f.type === 'date' && f.id === period) ||
      next.parameters.some((p) => p.id === 'period') ||
      ds.filters.some((f) => f.field === period)
    )
      throw new GridError('REF', 0, period);
    next.parameters.push({
      id: 'period',
      kind: 'dateRange',
      label: ds.fields.find((f) => f.id === period)!.label,
      input: 'user',
      required: true,
    });
    ds.filters.push({
      field: period,
      operator: 'between',
      value: { kind: 'param', param: 'period' },
      missing: 'reject',
    });
  }
  validateGrid(next.layout);
  return next;
}
