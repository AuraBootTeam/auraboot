import type { ChartDataSource } from '~/framework/smart/types/chart';
import type { AnalysisQuery } from './report';

export type Analysis = { query: AnalysisQuery; analysisId?: string; columns: string[] };

// Strip DTO nulls, never drop a populated query clause. The report schema checks the
// complete object again before trial and save, including unsupported nested fields.
export function bindAnalysis(
  source: ChartDataSource | undefined,
  columns: string[],
  analysisId?: string,
): Analysis | undefined {
  if (source?.type !== 'aggregate' || !source.modelCode || !source.metrics?.length) return;
  const query = JSON.parse(
    JSON.stringify({ ...source, limit: source.limit ?? 100 }, (_, v) =>
      v === null ? undefined : v,
    ),
  ) as AnalysisQuery;
  if (
    Object.keys(query).some(
      (k) =>
        ![
          'type',
          'modelCode',
          'semanticModelCode',
          'timeRange',
          'filters',
          'metrics',
          'dimensions',
          'orderBy',
          'limit',
        ].includes(k),
    )
  )
    return;
  if (
    !Number.isInteger(query.limit) ||
    query.limit < 1 ||
    query.limit > 1000 ||
    (!query.semanticModelCode && query.timeRange)
  )
    return;
  if (query.semanticModelCode && query.metrics.some((m) => m.alias && m.alias !== m.field)) return;
  const keys = [
    ...(query.dimensions ?? []),
    ...query.metrics.map(
      (m) => m.alias || (query.semanticModelCode ? m.field : m.field + '_' + m.aggregation),
    ),
  ];
  if (
    keys.length !== columns.length ||
    new Set(keys.map((k) => k.toLowerCase())).size !== keys.length ||
    keys.some((k) => !columns.includes(k))
  )
    return;
  return { query, columns: keys, analysisId };
}
