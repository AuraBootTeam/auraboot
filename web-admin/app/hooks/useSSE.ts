/**
 * useSSE - Managed SSE connection hook with:
 * - Exponential backoff on errors (1s → 30s max)
 * - Tab visibility pause (disconnect when hidden, reconnect when visible)
 * - Heartbeat monitoring (reconnect if no message received within timeout)
 * - Automatic cleanup on unmount
 */

import { useEffect, useRef } from 'react';

interface SSEListener {
  event: string;
  handler: (data: any) => void;
}

interface UseSSEOptions {
  /** Identity boundary; changing tenant or actor must replace the connection. */
  connectionKey?: string;
  /** SSE endpoint URL */
  url: string;
  /** Event listeners to register */
  listeners: SSEListener[];
  /** Whether the connection should be active (default: true) */
  enabled?: boolean;
  /** Initial backoff delay in ms (default: 1000) */
  initialDelay?: number;
  /** Maximum backoff delay in ms (default: 30000) */
  maxDelay?: number;
  /** Maximum retry attempts before giving up (default: 20) */
  maxRetries?: number;
  /**
   * Heartbeat timeout in ms. If no message or named heartbeat
   * is received within this window, the connection is assumed dead and
   * will be closed + reconnected. Set to 0 to disable. (default: 75000)
   */
  heartbeatTimeoutMs?: number;
}

export function useSSE({
  connectionKey,
  url,
  listeners,
  enabled = true,
  initialDelay = 1000,
  maxDelay = 30000,
  maxRetries = 20,
  heartbeatTimeoutMs = 75_000,
}: UseSSEOptions): void {
  const esRef = useRef<EventSource | null>(null);
  const retryCount = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposed = useRef(false);

  useEffect(() => {
    if (!enabled) return;

    let offline = navigator.onLine === false;
    disposed.current = false;
    retryCount.current = 0;

    function resetHeartbeat() {
      if (heartbeatTimeoutMs <= 0) return;

      if (heartbeatTimer.current) {
        clearTimeout(heartbeatTimer.current);
      }
      heartbeatTimer.current = setTimeout(() => {
        // No message received within the heartbeat window — zombie connection
        console.warn(`[SSE] Heartbeat timeout (${heartbeatTimeoutMs}ms), reconnecting: ${url}`);
        close();
        scheduleReconnect();
      }, heartbeatTimeoutMs);
    }

    function clearHeartbeat() {
      if (heartbeatTimer.current) {
        clearTimeout(heartbeatTimer.current);
        heartbeatTimer.current = null;
      }
    }

    function connect() {
      if (disposed.current || offline || document.visibilityState === 'hidden') return;
      close();

      const es = new EventSource(url);
      esRef.current = es;
      // Include a stalled handshake in the timeout. Named heartbeats never reach onmessage.
      resetHeartbeat();
      es.addEventListener('heartbeat', () => {
        if (disposed.current || esRef.current !== es) return;
        resetHeartbeat();
      });

      for (const { event, handler } of listeners) {
        es.addEventListener(event, (ev: MessageEvent) => {
          if (disposed.current || esRef.current !== es) return;
          resetHeartbeat();
          try {
            handler(JSON.parse(ev.data));
          } catch (error) {
            // ignore parse errors
            console.warn('[useSSE] invalid event', error);
          }
        });
      }

      es.addEventListener('connected', () => {
        if (disposed.current || esRef.current !== es) return;
        retryCount.current = 0;
        resetHeartbeat();
      });

      // Any incoming message resets the heartbeat timer
      es.onmessage = () => {
        if (disposed.current || esRef.current !== es) return;
        resetHeartbeat();
      };

      es.onopen = () => {
        if (disposed.current || esRef.current !== es) return;
        resetHeartbeat();
      };

      es.onerror = () => {
        if (disposed.current || esRef.current !== es) return;
        close();
        scheduleReconnect();
      };
    }

    function close() {
      clearHeartbeat();
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
    }

    function scheduleReconnect() {
      if (disposed.current || offline || retryTimer.current) return;
      if (retryCount.current >= maxRetries) {
        console.warn(`[SSE] Giving up after ${maxRetries} retries: ${url}`);
        return;
      }
      const delay = Math.min(initialDelay * 2 ** retryCount.current, maxDelay);
      retryCount.current++;
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null;
        connect();
      }, delay);
    }

    function suspend() {
      close();
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    }

    function resume() {
      if (disposed.current || offline || document.visibilityState !== 'visible' || esRef.current) return;
      suspend();
      retryCount.current = 0;
      connect();
    }

    function onOffline() {
      offline = true;
      suspend();
    }

    function onOnline() {
      offline = false;
      resume();
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'visible') resume();
      else suspend();
    }

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibilityChange);
    connect();

    return () => {
      disposed.current = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      suspend();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, enabled, connectionKey, heartbeatTimeoutMs, initialDelay, maxDelay, maxRetries]);
}
