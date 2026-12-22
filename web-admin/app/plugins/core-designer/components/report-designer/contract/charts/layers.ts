import type { NativeChart } from '../report';
type Regions = NonNullable<NativeChart['regions']>;
export function layer(regions: Regions, levels: string[], level: string) {
  return regions.filter((r) => (r.level ?? levels[0]) === level);
}

export function layerRows(
  chart: NativeChart,
  path: (string | null)[],
  rows: { key: string | null }[],
) {
  if (chart.mark !== 'region' || !chart.regions?.length)
    return { regions: undefined, missing: [], names: new Map<string, string>() };
  const regions = layer(chart.regions, chart.levels, chart.levels[path.length]).filter(
    (r) => !r.parent || r.parent === path.at(-1),
  );
  const names = new Map(regions.map((r) => [r.key, r.label ?? r.key]));
  const keys = new Set(rows.map((row) => row.key));
  return {
    regions: path.length ? regions.filter((r) => r.parent || keys.has(r.key)) : regions,
    names,
    missing: rows.filter((row) => row.key === null || !names.has(row.key)).map((r) => r.key),
  };
}
