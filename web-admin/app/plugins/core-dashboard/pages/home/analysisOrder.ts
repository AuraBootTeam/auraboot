import type { AnalysisOrder } from '~/plugins/core-designer/components/report-designer/contract/report';

export const MAX_TOP = 10000;
export const sorts = ['source', 'asc', 'desc'] as const;
type Ranking = {
  rows: string[];
  columns: string[];
  measures: { id: string }[];
  rank?: string;
  top: number;
  sort: (typeof sorts)[number];
};
export function dimensions(p: Pick<Ranking, 'rows' | 'columns'>) {
  return [...p.rows, ...p.columns];
}
export function rankMeasure(p: Pick<Ranking, 'rank' | 'measures'>) {
  return p.rank ?? p.measures[0].id;
}
export function ordering(p: Ranking): AnalysisOrder | undefined {
  if (!p.top && p.sort === 'source') return;
  return {
    axes: dimensions(p),
    measure: rankMeasure(p),
    direction: p.sort === 'asc' ? 'asc' : 'desc',
    top: p.top,
  };
}
export function ranked<T extends { values: Record<string, number | null> }>(
  p: Ranking,
  groups: T[],
): T[] {
  const order = ordering(p);
  if (!order) return groups;
  return [...groups]
    .sort((a, b) => {
      const x = a.values[order.measure],
        y = b.values[order.measure];
      return x == null
        ? Number(y != null)
        : y == null
          ? -1
          : order.direction === 'asc'
            ? x - y
            : y - x;
    })
    .slice(0, order.top || groups.length);
}
