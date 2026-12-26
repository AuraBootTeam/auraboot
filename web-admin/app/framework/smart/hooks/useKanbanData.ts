/**
 * useKanbanData Hook
 *
 * React hook for fetching and managing Kanban board data.
 * Groups data by a specified field to create columns and supports
 * optimistic updates for card movements.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { chartDataService } from '~/shared/services/chartDataService';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import type {
  KanbanDataSource,
  KanbanColumn,
  KanbanCard,
  KanbanAggregation,
} from '~/framework/smart/types/kanban';
import type { AggregateQueryRequest, FilterConfig } from '~/framework/smart/types/chart';
import { getPublicRecordKey } from '~/framework/meta/utils/publicRecordId';

/**
 * Options for the useKanbanData hook
 */
export interface UseKanbanDataOptions {
  /** Kanban data source configuration */
  dataSource: KanbanDataSource;
  /** Linkage filter conditions from other components */
  linkageFilters?: FilterConfig[];
  /** Whether to enable data fetching (default: true) */
  enabled?: boolean;
  /**
   * Optional dict-derived enum items used to render the full set of columns
   * (including stages with no cards yet) in dict-defined order. When provided,
   * columns are seeded from `groupByDictItems` first; rows whose group value
   * is not in the dict produce trailing fallback columns. When omitted, the
   * legacy data-derived behaviour applies — only stages with cards render.
   */
  groupByDictItems?: { value: string; label: string }[];
  /**
   * Page key used as the dynamic API resource segment for persistence.
   * When provided, moveCard PUTs `/api/dynamic/{pageKey}/{recordPid}` to
   * persist the column change with optimistic-update + rollback semantics.
   * When omitted, moveCard remains purely optimistic (back-compat).
   */
  pageKey?: string;
  /**
   * Optional callback invoked when persistence fails (server returned a
   * non-success Result code or the network call rejected). The optimistic
   * update is rolled back before this is called.
   */
  onMoveError?: (error: { code: string; message: string }) => void;
}

/**
 * Move error reported to the onMoveError callback.
 */
export interface KanbanMoveError {
  code: string;
  message: string;
}

/**
 * Return type for the useKanbanData hook
 */
export interface UseKanbanDataResult {
  /** Kanban columns with grouped cards */
  columns: KanbanColumn[];
  /** Loading state */
  loading: boolean;
  /** Error object if request failed */
  error: Error | null;
  /** Function to manually trigger data refresh */
  refetch: () => Promise<void>;
  /**
   * Move a card between columns with optimistic update.
   *
   * When the hook is configured with a `pageKey`, the change is persisted via
   * PUT `/api/dynamic/{pageKey}/{recordPid}` and rolled back on failure. The
   * returned promise resolves regardless of success/failure; failures are
   * surfaced through `onMoveError` to keep the call site simple.
   */
  moveCard: (
    cardId: string,
    sourceColumnId: string,
    targetColumnId: string,
    targetIndex: number,
  ) => Promise<void>;
}

/**
 * Calculate aggregation value for a set of cards
 */
function calculateAggregation(cards: KanbanCard[], aggregation: KanbanAggregation): number {
  const { field, function: aggFunc } = aggregation;

  if (aggFunc === 'count') {
    return cards.length;
  }

  const values = cards.map((card) => card[field]).filter((v): v is number => typeof v === 'number');

  if (values.length === 0) {
    return 0;
  }

  switch (aggFunc) {
    case 'sum':
      return values.reduce((sum, v) => sum + v, 0);
    case 'avg':
      return values.reduce((sum, v) => sum + v, 0) / values.length;
    case 'min':
      return Math.min(...values);
    case 'max':
      return Math.max(...values);
    default:
      return 0;
  }
}

/**
 * Hook for fetching and managing Kanban board data
 *
 * @param options - Hook configuration options
 * @returns Object containing columns, loading state, error, refetch, and moveCard functions
 *
 * @example
 * // Basic usage
 * const { columns, loading, error, moveCard } = useKanbanData({
 *   dataSource: {
 *     type: 'aggregate',
 *     modelCode: 'task',
 *     groupByField: 'status',
 *     titleField: 'title',
 *   },
 * });
 *
 * @example
 * // With linkage filters
 * const { columns, refetch } = useKanbanData({
 *   dataSource: {
 *     type: 'aggregate',
 *     modelCode: 'task',
 *     groupByField: 'status',
 *     titleField: 'title',
 *     aggregations: [{ field: 'storyPoints', function: 'sum', label: 'Points' }],
 *   },
 *   linkageFilters: [{ field: 'projectId', operator: 'eq', value: '123' }],
 * });
 */
export function useKanbanData(options: UseKanbanDataOptions): UseKanbanDataResult {
  const {
    dataSource,
    linkageFilters,
    enabled = true,
    pageKey,
    onMoveError,
    groupByDictItems,
  } = options;

  const [rawData, setRawData] = useState<Record<string, unknown>[]>([]);
  const [aggregateRows, setAggregateRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const { groupByField, idField = 'pid', aggregations } = dataSource;

  /**
   * Fetch data from the API
   */
  const fetchData = useCallback(async () => {
    // Superseded requests must not commit rows or clear the next loading state.
    abortControllerRef.current?.abort();
    // Skip fetch when disabled
    if (!enabled) {
      setLoading(false);
      return;
    }

    // Handle static data source
    if (dataSource.type === 'static' && dataSource.staticData) {
      setLoading(false);
      setError(null);
      setRawData(dataSource.staticData);
      setAggregateRows([]);
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const isCurrent = () => mountedRef.current && !controller.signal.aborted;

    setLoading(true);
    setError(null);

    try {
      let rows: Record<string, unknown>[] = [];

      if (dataSource.type === 'aggregate' && dataSource.modelCode) {
        // Fetch authoritative per-column totals, then materialize a bounded
        // card sample for every non-empty column. A single pageSize=500 list
        // request makes a large board silently report partial totals.
        const slug = dataSource.modelCode;
        const allFilters = [...(dataSource.filters || []), ...(linkageFilters || [])];
        const aggregateMetrics = [
          { field: idField, aggregation: 'count' as const, alias: 'kanban_total_count' },
          ...(aggregations || [])
            .filter((aggregation) => aggregation.function !== 'count')
            .map((aggregation, index) => ({
              field: aggregation.field,
              aggregation: aggregation.function,
              alias: `kanban_aggregation_${index}`,
            })),
        ];
        const aggregateResponse = await chartDataService.fetchChartData({
          type: 'aggregate',
          modelCode: slug,
          dimensions: [groupByField],
          metrics: aggregateMetrics,
          filters: allFilters,
          limit: 1000,
        });
        if (!isCurrent()) return;
        const totals = aggregateResponse.rows || [];
        const perColumnLimit = Math.min(Math.max(dataSource.limit || 50, 1), 500);
        const cardPages = await Promise.all(
          totals.map(async (totalRow) => {
            const groupValue = totalRow[groupByField];
            const listFilters = [
              ...allFilters.map((filter) => ({
                fieldName: filter.field,
                operator: filter.operator?.toUpperCase() || 'EQ',
                value: filter.value,
              })),
              {
                fieldName: groupByField,
                operator: groupValue === null || groupValue === undefined ? 'IS_NULL' : 'EQ',
                value: groupValue,
              },
            ];
            const result = await fetchResult<any>(`/api/dynamic/${slug}/list`, {
              method: 'get',
              params: {
                pageSize: String(perColumnLimit),
                pageNum: '1',
                filters: JSON.stringify(listFilters),
              },
            });
            if (!ResultHelper.isSuccess(result) || !result.data?.records) {
              throw new Error(
                result.desc || `Failed to load Kanban cards for ${String(groupValue)}`,
              );
            }
            return result.data.records as Record<string, unknown>[];
          }),
        );
        rows = cardPages.flat();
        if (isCurrent()) {
          setAggregateRows(totals);
        }
      } else {
        // For namedQuery or other types, use the chart-data aggregate endpoint
        const dimensions = [
          groupByField,
          ...(dataSource.dimensions || []).filter((d) => d !== groupByField),
        ];

        const request: AggregateQueryRequest = {
          type: dataSource.type as 'aggregate' | 'namedQuery',
          modelCode: dataSource.modelCode,
          queryCode: dataSource.queryCode,
          dimensions,
          metrics: dataSource.metrics,
          filters: [...(dataSource.filters || []), ...(linkageFilters || [])],
          parameters: dataSource.parameters,
          limit: dataSource.limit,
        };

        const response = await chartDataService.fetchChartData(request);
        rows = response.rows;
        if (isCurrent()) {
          setAggregateRows([]);
        }
      }

      // Only update state if component is still mounted
      if (isCurrent()) {
        setRawData(rows);
        setError(null);
      }
    } catch (err) {
      // Ignore abort errors
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }

      if (isCurrent()) {
        setError(err instanceof Error ? err : new Error('Unknown error'));
        setRawData([]);
        setAggregateRows([]);
      }
    } finally {
      if (isCurrent()) {
        setLoading(false);
      }
    }
  }, [dataSource, groupByField, idField, aggregations, linkageFilters, enabled]);

  /**
   * Effect for initial fetch and dependency changes
   */
  useEffect(() => {
    fetchData();
  }, [fetchData]);

  /**
   * Cleanup effect
   */
  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  /**
   * Group raw data into columns
   */
  const columns = useMemo<KanbanColumn[]>(() => {
    // Enhanced groupKey resolver: BOOLEAN → Yes/No, DATE → YYYY-MM, null → (Empty)
    function resolveGroup(value: unknown): { key: string; title: string } {
      if (value === null || value === undefined || value === '') {
        return { key: '', title: '(Empty)' };
      }
      if (typeof value === 'boolean' || value === 'true' || value === 'false') {
        const b = String(value);
        return { key: b, title: b === 'true' ? 'Yes' : 'No' };
      }
      const s = String(value);
      // DATE/DATETIME ISO string → group by month
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const month = s.substring(0, 7);
        return { key: month, title: month };
      }
      return { key: s, title: s };
    }

    // Group cards by the groupByField value. When dict items are provided,
    // pre-seed empty columns in dict order so stages without cards still
    // render — Salesforce/HubSpot-style full pipeline visibility.
    const groupedData = new Map<string, { title: string; cards: KanbanCard[] }>();
    if (groupByDictItems && groupByDictItems.length > 0) {
      for (const item of groupByDictItems) {
        groupedData.set(item.value, { title: item.label, cards: [] });
      }
    }

    for (const row of rawData) {
      const groupValue = row[groupByField];
      const { key: groupKey, title: groupTitle } = resolveGroup(groupValue);

      // Note: spread row first, then override `id` last so the configured
      // idField (e.g. "pid") wins over any legacy compatibility field.
      const card: KanbanCard = {
        ...row,
        id: getPublicRecordKey(row, undefined, idField) ?? '',
      };

      if (!groupedData.has(groupKey)) {
        groupedData.set(groupKey, { title: groupTitle, cards: [] });
      }
      groupedData.get(groupKey)!.cards.push(card);
    }

    const totalsByGroup = new Map(
      aggregateRows.map((row) => [String(row[groupByField] ?? ''), row] as const),
    );

    // Convert grouped data to columns. Map insertion order is preserved, so
    // dict-seeded keys come first in dict order, followed by any drift keys.
    const result: KanbanColumn[] = [];

    for (const [groupKey, { title, cards }] of groupedData) {
      const authoritative = totalsByGroup.get(groupKey);
      const authoritativeCount = Number(authoritative?.kanban_total_count);
      const count = Number.isFinite(authoritativeCount) ? authoritativeCount : cards.length;
      const columnAggregations: Record<string, number> = {};
      const columnAggregationLabels: Record<string, string | Record<string, string>> = {};
      if (aggregations) {
        let serverAggregationIndex = 0;
        for (const agg of aggregations) {
          // Stable key independent of the label: labels may be localized maps
          // rendered via getLocalizedText (WMS-UX-02).
          const key = `${agg.function}_${agg.field}`;
          if (agg.function === 'count') {
            columnAggregations[key] = count;
          } else {
            const value = Number(authoritative?.[`kanban_aggregation_${serverAggregationIndex}`]);
            columnAggregations[key] = Number.isFinite(value)
              ? value
              : calculateAggregation(cards, agg);
            serverAggregationIndex += 1;
          }
          if (agg.label !== undefined) columnAggregationLabels[key] = agg.label;
        }
      }

      // For REFERENCE fields, try _display suffix for readable column title
      const displayKey = `${groupByField}_display`;
      const refTitle = cards[0]?.[displayKey];

      result.push({
        id: groupKey,
        title: typeof refTitle === 'string' && refTitle ? refTitle : title,
        value: cards[0]?.[groupByField] ?? groupKey,
        cards,
        count,
        loadedCount: cards.length,
        hasMore: count > cards.length,
        aggregations: Object.keys(columnAggregations).length > 0 ? columnAggregations : undefined,
        aggregationLabels:
          Object.keys(columnAggregationLabels).length > 0 ? columnAggregationLabels : undefined,
      });
    }

    return result;
  }, [rawData, aggregateRows, groupByField, idField, aggregations, groupByDictItems]);

  /**
   * Move a card between columns with optimistic update + persistence.
   *
   * Behaviour:
   * 1. Optimistically rewrites the card's groupByField in local rawData so
   *    the UI updates instantly.
   * 2. If pageKey is provided, persists the change via
   *    PUT `/api/dynamic/{pageKey}/{recordPid}` with body
   *    `{ [groupByField]: targetColumnId }`.
   * 3. On non-success Result code OR network rejection, rolls back the
   *    optimistic update by restoring the source column value, then invokes
   *    `onMoveError` so the caller can surface a toast.
   * 4. When pageKey is omitted, behaves like the legacy optimistic-only
   *    moveCard (back-compat for callers that don't yet pass pageKey).
   */
  const moveCard = useCallback(
    async (
      cardId: string,
      sourceColumnId: string,
      targetColumnId: string,
      _targetIndex: number,
    ): Promise<void> => {
      // Step 1: optimistic update
      setRawData((prevData) =>
        prevData.map((row) => {
          const rowId = getPublicRecordKey(row, undefined, idField) ?? '';
          if (rowId === cardId) {
            return { ...row, [groupByField]: targetColumnId };
          }
          return row;
        }),
      );

      // No pageKey → legacy optimistic-only behaviour
      if (!pageKey) {
        return;
      }

      const rollback = () => {
        setRawData((prevData) =>
          prevData.map((row) => {
            const rowId = getPublicRecordKey(row, undefined, idField) ?? '';
            if (rowId === cardId) {
              return { ...row, [groupByField]: sourceColumnId };
            }
            return row;
          }),
        );
      };

      try {
        const result = await fetchResult<unknown>(`/api/dynamic/${pageKey}/${cardId}`, {
          method: 'put',
          params: { [groupByField]: targetColumnId },
        });

        if (!ResultHelper.isSuccess(result)) {
          rollback();
          onMoveError?.({
            code: String(result.code),
            message: result.message || result.desc || 'Move failed',
          });
        } else if (dataSource.type === 'aggregate') {
          await fetchData();
        }
      } catch (err) {
        rollback();
        const message = err instanceof Error ? err.message : 'Network error';
        onMoveError?.({ code: 'NETWORK_ERROR', message });
      }
    },
    [idField, groupByField, pageKey, onMoveError, fetchData, dataSource.type],
  );

  return {
    columns,
    loading,
    error,
    refetch: fetchData,
    moveCard,
  };
}

export default useKanbanData;
