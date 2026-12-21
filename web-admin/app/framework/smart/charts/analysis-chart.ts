import type { ChartDataSource } from '../types/chart';
import type { ChartSpec } from './chart-spec';
import { chartConfigToSpec } from './chart-spec-adapter';
import { paletteFor, palettes, type Palette } from './chart-palettes';

// Only offer marks with a lossless category/measure binding across all three surfaces.
export const analysisMarks = [
  'table',
  'horizontalBar',
  'bar',
  'line',
  'area',
  'pie',
  'donut',
] as const;
export type AnalysisMark = (typeof analysisMarks)[number];
export function availableMarks(source: ChartDataSource) {
  const count = source.metrics?.length ?? 0;
  return analysisMarks.filter(
    (mark) =>
      mark === 'table' ||
      (source.dimensions?.length === 1 &&
        count > 0 &&
        count <= 6 &&
        (count === 1 || (mark !== 'pie' && mark !== 'donut'))),
  );
}
export function analysisSpec(
  source: ChartDataSource,
  mark: string,
  theme: Palette = 'default',
  legend = true,
): ChartSpec {
  const choice = availableMarks(source).find((m) => m === mark) ?? 'table';
  const type =
    choice === 'horizontalBar'
      ? 'bar'
      : choice === 'area'
        ? 'line'
        : choice === 'donut'
          ? 'pie'
          : choice;
  const { spec } = chartConfigToSpec({
    id: 'chatbi_chart',
    title: '',
    type,
    dataSource: source,
    linkage:
      type === 'table'
        ? undefined
        : { enabled: true, emitFilter: true, receiveFilter: true, groupId: 'analysis' },
  });
  spec.visual = {
    legend,
    colorTokens: [theme],
    ...(type === 'bar'
      ? { orientation: choice === 'horizontalBar' ? 'horizontal' : 'vertical' }
      : {}),
    ...(type === 'pie' ? { donut: choice === 'donut' } : {}),
    ...(type === 'line' ? { areaFill: choice === 'area' } : {}),
  };
  return spec;
}
export function analysisPresentation(spec: ChartSpec) {
  const v = spec.visual;
  const theme = paletteFor(v?.colorTokens?.[0]);
  const legend = v?.legend !== false;
  const mark: AnalysisMark =
    spec.type === 'bar'
      ? v?.orientation === 'horizontal'
        ? 'horizontalBar'
        : 'bar'
      : spec.type === 'line'
        ? v?.areaFill
          ? 'area'
          : 'line'
        : spec.type === 'pie'
          ? v?.donut
            ? 'donut'
            : 'pie'
          : 'table';
  const colors = palettes[theme];
  return {
    mark,
    colors,
    legend,
    widget: 'smart-' + spec.type + '-chart',
    config:
      mark === 'table'
        ? {}
        : {
            style: { colorTheme: theme, showLegend: legend },
            linkage: spec.interaction?.linkage,
            visualization:
              spec.type === 'bar'
                ? { horizontal: mark === 'horizontalBar' }
                : spec.type === 'line'
                  ? { showArea: mark === 'area' }
                  : { donut: mark === 'donut' },
            ...(v?.orientation ? { orientation: v.orientation } : {}),
          },
  };
}
