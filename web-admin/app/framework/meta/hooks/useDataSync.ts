import { useEffect } from 'react';
import { useUser } from '~/contexts/AuthContext';
import type { DataSourceManager } from '~/framework/meta/runtime/data-pipeline/DataSourceManager';
import { fetchResult } from '~/shared/services/http-client';

/**
 * Hook for real-time data sync on DSL pages.
 * Subscribes to backend SSE data change events and triggers
 * debounced reload of affected DataSources.
 *
 * @param manager - DataSourceManager instance (from usePageDataSources)
 * @param modelCodes - Set of modelCodes the current page uses
 */
export function useDataSync(manager: DataSourceManager | null, modelCodes: Set<string>, waitForSource = false) {
  const { user } = useUser();
  const currentUserId = user?.pid;

  useEffect(() => {
    if (!manager || modelCodes.size === 0) return;

    let generation = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      generation++;
      clearTimeout(retry);
    };
    const doSubscribe = () => {
      cancel();
      const connectionId = (window as any).__auraSSEConnectionId;
      if (!connectionId) return;
      const current = generation;
      const attempt = async (number: number) => {
        const relevant = () =>
          current === generation && connectionId === (window as any).__auraSSEConnectionId;
        if (!relevant() || navigator.onLine === false || document.hidden) return;
        const result = await fetchResult('/api/data-sync/subscribe', {
          method: 'post',
          params: { connectionId, modelCodes: [...modelCodes] },
        }).catch(() => null);
        if (!relevant() || (result !== null && result.success !== false)) return;
        if (number >= 3 || (result?.httpStatus && result.httpStatus < 500)) return;
        retry = setTimeout(() => void attempt(number + 1), 500 * 2 ** number);
      };
      void attempt(0);
    };

    // A new record has no persisted changes to receive. Keep the existing
    // subscription semantics once a reloadable inline source actually mounts.
    const hasSource = () => !waitForSource ||
      [...modelCodes].some(code => manager.getDataSourceIdsByModel(code).length > 0);
    let active = hasSource();
    if (active) doSubscribe();
    const stopWaiting = waitForSource ? manager.onModelRegistered(code => {
      if (active || !modelCodes.has(code)) return;
      active = true;
      doSubscribe();
    }) : undefined;

    // Re-subscribe on SSE reconnect
    const onReconnect = () => {
      active = hasSource();
      if (active) doSubscribe();
      else cancel();
    };
    window.addEventListener('aura:sse-connected', onReconnect);

    // Debounced reload handler
    const pendingReloads = new Set<string>();
    let debounceTimer: ReturnType<typeof setTimeout>;

    const onDataChanged = (e: Event) => {
      const { modelCode, userId } = (e as CustomEvent).detail;

      // Self-change suppression
      if (userId && String(userId) === String(currentUserId)) return;

      // Skip if this page doesn't use this modelCode
      if (!modelCodes.has(modelCode)) return;

      // Skip if tab is not visible
      if (document.hidden) return;

      const affectedIds = manager.getDataSourceIdsByModel(modelCode);
      affectedIds.forEach((id) => pendingReloads.add(id));

      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (pendingReloads.size > 0) {
          manager.reload([...pendingReloads]);
          pendingReloads.clear();
        }
      }, 500);
    };

    window.addEventListener('aura:data-changed', onDataChanged);

    return () => {
      cancel();
      stopWaiting?.();
      window.removeEventListener('aura:data-changed', onDataChanged);
      window.removeEventListener('aura:sse-connected', onReconnect);
      clearTimeout(debounceTimer);
    };
    // Serialize modelCodes for stable dependency comparison
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, JSON.stringify([...modelCodes].sort()), currentUserId, waitForSource]);
}
