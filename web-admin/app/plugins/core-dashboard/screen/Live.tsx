import { useSSE } from '~/hooks/useSSE';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { dashboardService } from '../services/dashboardService';
import type { Dashboard } from '../types';
import { present, type Deck, type Tile } from './deck';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { DashboardViewer, type DashboardViewerProps } from '../components/DashboardViewer';
import { resolve } from './studio';

export function usePush(codes: string | undefined, active: boolean, tick: () => void) {
  const fire = useRef(tick);
  useEffect(() => {
    fire.current = tick;
  }, [tick]);
  const [events, count] = useState(0);
  const [state, status] = useState('waiting');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const subscription = useRef<AbortController | undefined>(undefined);
  const enabled = Boolean(codes?.trim()) && active;
  useEffect(() => {
    status('waiting');
    return () => {
      subscription.current?.abort();
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [codes, enabled]);
  const models = [
    ...new Set(
      (codes ?? '')
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  // The server replaces the entire model set on subscribe. Own a stream so we never displace the page's subscriptions.
  const subscribed = useRef(false);
  useSSE({
    url: '/api/notifications/stream',
    enabled,
    connectionKey: codes,
    listeners: [
      {
        event: 'data-sync-connected',
        handler: ({ connectionId }: { connectionId: number }) => {
          subscription.current?.abort();
          const ctl = new AbortController();
          subscription.current = ctl;
          void fetch('/api/data-sync/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctl.signal,
            body: JSON.stringify({ connectionId, modelCodes: models }),
          })
            .then((r) => {
              if (ctl.signal.aborted) return;
              status(r.ok ? 'ready' : 'error');
              if (r.ok) {
                if (subscribed.current) fire.current();
                subscribed.current = true;
              }
            })
            .catch(() => {
              if (!ctl.signal.aborted) status('error');
            });
        },
      },
      {
        event: 'data:changed',
        handler: ({ modelCode }: { modelCode: string }) => {
          if (!models.includes(modelCode) || timer.current) return;
          timer.current = setTimeout(() => {
            timer.current = undefined;
            count((n) => n + 1);
            fire.current();
          }, 400);
        },
      },
    ],
  });
  return { events, state };
}

export function Shared({
  tile,
  screen,
  filters,
}: {
  tile: Tile;
  screen?: DashboardViewerProps['screen'];
  filters: Record<string, string>;
}) {
  const [board, set] = useState<Dashboard | null>();
  const t = useLabel();
  const pid = tile.shared!.pid;
  useEffect(() => {
    let stopped = false,
      checking = false;
    async function load() {
      if (checking) return;
      checking = true;
      try {
        const source = await dashboardService.findByPid(pid);
        if (!stopped) set(source);
      } catch {
        if (!stopped) set(null);
      } finally {
        checking = false;
      }
    }
    void load();
    const timer = setInterval(load, 15000);
    window.addEventListener('focus', load);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [pid]);
  if (board === undefined) return <p>{t('读取共享版本…', 'Loading shared version…')}</p>;
  const widget = board && resolve(board, tile);
  if (!board || !widget)
    return <p role="alert">{t('组件已下架或无权访问', 'Version retired or access denied')}</p>;
  return (
    <DashboardViewer
      widgets={[widget]}
      dashboardPid={board.extension?.analyticsOrigin ? pid : undefined}
      layoutConfig={board.layoutConfig}
      hideWidgetActions
      screen={screen}
      surface={(render) => render(present(widget, tile, !!screen), filters)}
    />
  );
}

export function Motion({ effect, children }: { effect: Deck['motion']; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = root.current;
    if (
      !node ||
      !effect ||
      effect === 'off' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    let frame = 0;
    const change = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        node.animate(
          [
            { opacity: 0.4, transform: effect === 'rise' ? 'translateY(8px)' : 'none' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 360, easing: 'ease-out' },
        ),
      );
    };
    const observe = new MutationObserver(change);
    observe.observe(node, { characterData: true, childList: true, subtree: true });
    change();
    return () => {
      observe.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [effect]);
  return (
    <div className="h-full" ref={root}>
      {children}
    </div>
  );
}
