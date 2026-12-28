/**
 * Hook to fetch workbench stats from GET /api/workbench/stats.
 * Concurrent requests with the same keys share a single in-flight promise.
 */

import { useContext } from 'react';
import { HomeScope } from './HomeScope';
import { useState, useEffect, useCallback } from 'react';
import { useRootLoaderData } from '~/root-data';
import { initialInboxStats } from '~/shared/services/engagementService';
import { get } from '~/shared/services/http-client';
import type { WorkbenchStats } from './workbench-types';

interface UseWorkbenchStatsOptions {
  keys?: string[];
}

interface UseWorkbenchStatsResult {
  stats: WorkbenchStats;
  loading: boolean;
  refresh: () => void;
}

// Module-level promise dedup — same keys = share one request
const inflight = new Map<string, Promise<WorkbenchStats>>();

async function fetchStatsDeduped(keys?: string[]): Promise<WorkbenchStats> {
  const cacheKey = keys?.length ? keys.slice().sort().join(',') : '__all__';
  const existing = inflight.get(cacheKey);
  if (existing) return existing;

  const promise = (async () => {
    const params: Record<string, string> = {};
    if (keys?.length) {
      params.keys = keys.join(',');
    }
    const result = await get<WorkbenchStats>('/api/workbench/stats', params);
    if (result.code === '0' && result.data) {
      // API may wrap stats in { stats: {...} } or return flat — handle both
      const raw = result.data as Record<string, unknown>;
      if (
        raw.stats &&
        typeof raw.stats === 'object' &&
        !('value' in raw.stats)
      ) {
        return raw.stats as WorkbenchStats;
      }
      return result.data;
    }
    return {};
  })().finally(() => {
    inflight.delete(cacheKey);
  });

  inflight.set(cacheKey, promise);
  return promise;
}

export function useWorkbenchStats(options?: UseWorkbenchStatsOptions): UseWorkbenchStatsResult {
  const rootData = useRootLoaderData();
  const home = useContext(HomeScope);
  const scope = home ?? rootData;
  const standard = options?.keys?.slice().sort().join(',') === 'inbox_pending,inbox_urgent';
  const seed = standard ? home?.homeWidgets.statistics?.stats as WorkbenchStats | undefined : undefined;
  const [stats, setStats] = useState<WorkbenchStats>(seed ?? {});
  const [loading, setLoading] = useState(!seed);

  const fetchStats = useCallback(async (initial = false) => {
    if (!initial || !seed) setLoading(true);
    try {
      const seed = initial && scope && standard
        ? await initialInboxStats(scope) : undefined;
      const nextStats = (seed as WorkbenchStats | undefined) ?? await fetchStatsDeduped(options?.keys);
      setStats(nextStats);
    } catch {
      setStats({});
    } finally {
      setLoading(false);
    }
  }, [scope, options?.keys?.join(',')]);

  useEffect(() => {
    fetchStats(true);
  }, [fetchStats]);

  return { stats, loading, refresh: () => fetchStats() };
}
