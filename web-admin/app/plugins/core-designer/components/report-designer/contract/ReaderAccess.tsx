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
  const [state, set] = useState<'ready' | 'checking' | 'offline' | 'denied' | 'unavailable'>(() =>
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
    let failures = 0;
    function unavailable() {
      if (denied) return;
      for (const current of runs) suspended.add(current());
      cancel();
      set('unavailable');
      if (++failures <= 2) next = window.setTimeout(check, 500 * failures);
    }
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
      timeout = window.setTimeout(unavailable, 4500);
      const ids = new Set([...Array.from(runs, (get) => get()), ...suspended]);
      // Retry transport failures only, inside the original deadline. A denial
      // from either probe wins immediately even if the other request stalls.
      async function verify(probe: Probe) {
        for (let attempt = 0; !signal.aborted; attempt++) {
          try {
            // Replace one stalled transport, without extending the access deadline.
            const child = new AbortController();
            const abort = () => child.abort();
            signal.addEventListener('abort', abort, { once: true });
            let slow: number | undefined;
            let allowed: boolean;
            try {
              allowed = await Promise.race([
                probe(child.signal),
                new Promise<boolean>((_, reject) => {
                  if (!attempt)
                    slow = window.setTimeout(
                      () => reject(new TypeError('Access check stalled')),
                      2600,
                    );
                }),
              ]);
            } finally {
              window.clearTimeout(slow);
              signal.removeEventListener('abort', abort);
              abort();
            }
            if (!signal.aborted && allowed !== true) deny();
            return;
          } catch (e) {
            if (signal.aborted) return;
            const status = (e as { status?: number })?.status;
            if (
              !(
                e instanceof TypeError ||
                status === 408 ||
                status === 429 ||
                (status && status >= 500)
              )
            ) {
              deny();
              return;
            }
            if (attempt || performance.now() - started >= 4200) {
              unavailable();
              return;
            }
            await new Promise((resolve) => window.setTimeout(resolve, 120));
          }
        }
      }
      void Promise.all([
        verify(latest.current),
        ...Array.from(ids, (id) =>
          verify((signal) =>
            request<boolean>('/api/report-runs/' + encodeURIComponent(id) + '/access', {
              signal,
              cache: 'no-store',
            }),
          ),
        ),
      ])
        .then(() => {
          if (signal.aborted) return;
          if (performance.now() - started >= 4500) {
            unavailable();
            return;
          }
          failures = 0;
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
  if (state === 'offline' || state === 'denied' || state === 'unavailable')
    return (
      <section role="alert" className="m-auto p-6" data-testid="reader-shield">
        {state === 'unavailable'
          ? t(
              '访问核验暂时无响应，内容已隐藏。若未自动恢复，请重新打开。',
              'Access check unavailable. Content hidden. Reopen if automatic retry fails.',
            )
          : state === 'offline'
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
