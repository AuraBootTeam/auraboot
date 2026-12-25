import {
  Activity,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { request } from '../services/reportDesignerService';
import { useLabel } from './grid/GridSetup';

type Probe = (signal: AbortSignal) => Promise<boolean>;
const Register = createContext<Set<() => string> | null>(null);
const ParentDenial = createContext<(() => void) | null>(null);
export function AccessFallback({ probe, children }: { probe: Probe; children: ReactNode }) {
  return useContext(Register) ? children : <ReaderAccess probe={probe}>{children}</ReaderAccess>;
}
export function useSealedAccess(run?: string) {
  const runs = useContext(Register);
  useEffect(() => {
    if (!run || !runs) return;
    const current = () => run;
    runs.add(current);
    return () => {
      runs.delete(current);
    };
  }, [runs, run]);
}

export function publicationProbe<
  T extends {
    pid: string;
    generation: number;
    revision: number;
    place: unknown;
  },
>(r: T, observed?: (report: T) => void): Probe {
  return async (signal) => {
    const [current] = await request<(typeof r)[]>(
      '/api/report-library?pid=' + encodeURIComponent(r.pid),
      { signal, cache: 'no-store' },
    );
    const permitted =
      current?.pid === r.pid &&
      current.generation === r.generation &&
      current.revision === r.revision &&
      JSON.stringify(current.place) === JSON.stringify(r.place);
    if (permitted && !signal.aborted) observed?.(current);
    return permitted;
  };
}

// Unmount all descendants together. No stale page, selection, portal or pending
// state update can become visible once this instance has lost its lease.
export function ReaderAccess({
  probe,
  children,
  onDenied,
}: {
  probe: Probe;
  children: ReactNode;
  onDenied?: () => void;
}) {
  const t = useLabel();
  const [state, set] = useState<'ready' | 'checking' | 'offline' | 'denied'>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'offline'
      : typeof document !== 'undefined' && document.hidden
        ? 'checking'
        : 'ready',
  );
  const [runs] = useState(() => new Set<() => string>());
  const parentDeny = useContext(ParentDenial);
  const cascade = useRef<() => void>(() => {});
  const [propagate] = useState(() => () => cascade.current());
  const deniedCallback = useRef(onDenied);
  deniedCallback.current = onDenied;
  const latest = useRef(probe);
  latest.current = probe;
  useEffect(() => {
    let active: AbortController | undefined;
    let timeout: number | undefined, next: number | undefined;
    let denied = false;
    const suspended = new Set<string>();
    function cancel() {
      window.clearTimeout(timeout);
      window.clearTimeout(next);
      active?.abort();
      active = undefined;
    }
    function offline() {
      if (denied) return;
      for (const current of runs) suspended.add(current());
      cancel();
      set('offline');
    }
    function deny() {
      if (denied) return;
      denied = true;
      cancel();
      set('denied');
      deniedCallback.current?.();
      parentDeny?.();
    }
    cascade.current = deny;
    // Count probe time towards the interval. A delayed allow must never buy
    // another full lease. Even two consecutive slow probes are bounded by 9s.
    function schedule(elapsed = 0) {
      next = window.setTimeout(check, Math.max(0, 3000 - elapsed));
    }
    function check() {
      if (denied || active || document.hidden) return;
      if (navigator.onLine === false) {
        offline();
        return;
      }
      window.clearTimeout(next);
      const { signal } = (active = new AbortController());
      const started = performance.now();
      timeout = window.setTimeout(deny, 4500);
      const ids = new Set([...Array.from(runs, (get) => get()), ...suspended]);
      void Promise.all([
        latest.current(signal),
        ...Array.from(ids, (id) =>
          request<boolean>('/api/report-runs/' + encodeURIComponent(id) + '/access', {
            signal,
            cache: 'no-store',
          }),
        ),
      ])
        .then((results) => {
          if (signal.aborted) return;
          if (!results.every((x) => x === true)) {
            deny();
            return;
          }
          suspended.clear();
          cancel();
          set('ready');
          schedule(performance.now() - started);
        })
        .catch(() => {
          if (!signal.aborted) deny();
        });
    }
    function visible() {
      if (denied) return;
      if (document.hidden) {
        // Keep the run identities even when Activity disconnects its effects.
        for (const current of runs) suspended.add(current());
        cancel();
        set('checking');
      } else check();
    }
    if (navigator.onLine === false) offline();
    else if (!document.hidden) schedule();
    window.addEventListener('offline', offline);
    window.addEventListener('online', check);
    window.addEventListener('pagehide', offline);
    window.addEventListener('pageshow', check);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', visible);
    return () => {
      cancel();
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', check);
      window.removeEventListener('pagehide', offline);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [runs, parentDeny]);
  if (state === 'offline' || state === 'denied')
    return (
      <section role="alert" className="m-auto p-6" data-testid="reader-shield">
        {state === 'offline'
          ? t(
              '连接中断，恢复后将重新检查访问权限。',
              'Offline. Access will be checked on reconnect.',
            )
          : t(
              '访问权限或版本已变化，或无法验证权限。请重新打开。',
              'Access or version changed, or verification failed. Reopen to check access.',
            )}
        <button
          type="button"
          className="ml-3 text-blue-700 underline"
          onClick={() => location.reload()}
        >
          {t('重新打开', 'Reopen')}
        </button>
      </section>
    );
  return (
    <ParentDenial.Provider value={propagate}>
      <Register.Provider value={runs}>
        {state === 'checking' && (
          <div role="status" data-testid="reader-checking">
            {t('正在核对访问权限…', 'Checking access…')}
          </div>
        )}
        <Activity mode={state === 'ready' ? 'visible' : 'hidden'}>{children}</Activity>
      </Register.Provider>
    </ParentDenial.Provider>
  );
}
