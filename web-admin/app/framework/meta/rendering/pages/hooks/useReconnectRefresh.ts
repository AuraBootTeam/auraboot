import { useEffect, useRef } from 'react';

// A restored subscription only covers future events. Re-read once per gap,
// using the current query and permissions even if the page changed offline.
export function useReconnectRefresh(enabled: boolean, refresh: () => void) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!enabled) return;
    let connection = (window as any).__auraSSEConnectionId;
    let offline = navigator.onLine === false;
    let pending = false;
    const onOffline = () => {
      offline = true;
    };
    const flush = () => {
      if (!pending || document.hidden || offline) return;
      pending = false;
      latest.current();
    };
    const onConnected = (event: Event) => {
      const next = (event as CustomEvent).detail?.connectionId;
      if (!next) return;
      if (offline || (connection && connection !== next)) pending = true;
      offline = false;
      connection = next;
      flush();
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('aura:sse-connected', onConnected);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('aura:sse-connected', onConnected);
      document.removeEventListener('visibilitychange', flush);
    };
  }, [enabled]);
}

export function reconnectQueryIds(sources: unknown, hidden: ReadonlySet<string>): string[] {
  if (!sources || typeof sources !== 'object') return [];
  return Object.entries(sources)
    .filter(([id, source]) => {
      if (hidden.has(id) || !source) return false;
      if (source.type === 'namedQuery') return true;
      // A POST table must explicitly opt in as a read. Never replay arbitrary
      // command URLs, interpolated handlers, or form submissions on reconnect.
      return (
        source.type === 'api' &&
        source.refreshOnReconnect === true &&
        source.method === 'post' &&
        source.adaptor === 'commandTable' &&
        source.params?.operationType === 'EXECUTE' &&
        source.body == null &&
        typeof source.endpoint === 'string' &&
        /^\/api\/meta\/commands\/execute\/[a-z][a-z0-9_]*:list_[a-z0-9_]+$/.test(source.endpoint)
      );
    })
    .map(([id]) => id);
}
