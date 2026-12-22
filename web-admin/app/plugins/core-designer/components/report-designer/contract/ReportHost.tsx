import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
export const ReportReader = lazy(() => import('../ReportDesigner').then((m) => ({ default: m.ReportEmbed })));
type Mount = { pid: string; source: string; signal: AbortSignal; notify: (state: string) => void };
export function ReportHost() {
  const [items, set] = useState<Map<HTMLElement, Mount>>(() => new Map());
  useEffect(() => {
    function mount(event: Event) {
      const target = event.target;
      const config = (event as CustomEvent<Mount>).detail;
      if (
        !(target instanceof HTMLElement) ||
        !config ||
        !(config.signal instanceof AbortSignal) ||
        config.signal.aborted ||
        typeof config.notify !== 'function' ||
        typeof config.source !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,100}$/.test(config.pid)
      )
        return;
      config.signal.addEventListener(
        'abort',
        () =>
          set((old) => {
            const next = new Map(old);
            next.delete(target);
            return next;
          }),
        { once: true },
      );
      set((old) => new Map(old).set(target, config));
    }
    document.addEventListener('aura-report-mount', mount);
    return () => document.removeEventListener('aura-report-mount', mount);
  }, []);
  return (
    <>
      {Array.from(items, ([target, config]) =>
        createPortal(
          <Suspense fallback={null}>
            <ReportReader {...config} />
          </Suspense>,
          target,
        ),
      )}
    </>
  );
}
