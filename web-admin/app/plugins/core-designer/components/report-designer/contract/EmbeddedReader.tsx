import { useEffect, useState, type ReactNode } from 'react';
import { ReaderAccess } from './ReaderAccess';
import { request } from '../services/reportDesignerService';
import { type Contract, routeValues } from './embed';
import type { Values } from './panel/engine';
import { useLabel } from './grid/GridSetup';

export function EmbeddedReader({
  pid,
  source,
  notify,
  children,
}: {
  pid: string;
  source: string;
  notify: (state: string) => void;
  children: (values: Values) => ReactNode;
}) {
  const [session, set] = useState<{ values: Values; binding: string } | null>();
  const t = useLabel();
  const url = '/api/report-library/embed?pid=' + encodeURIComponent(pid);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    void request<Contract>(url, { cache: 'no-store', signal })
      .then((contract) => {
        if (controller.signal.aborted) return;
        if (!contract.binding) throw Error('REPORT_SESSION');
        set({ binding: contract.binding, values: routeValues(contract, source) });
        notify('ready');
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        set(null);
        notify('unavailable');
      });
    return () => controller.abort();
  }, [url, source, notify]);
  return session ? (
    <ReaderAccess
      probe={async (signal) => {
        const current = await request<Contract>(url, { cache: 'no-store', signal });
        return current.binding === session.binding;
      }}
      onDenied={() => notify('unavailable')}
    >
      {children(session.values)}
    </ReaderAccess>
  ) : session === null ? (
    <p role="alert">{t('报表嵌入不可用', 'Embedding unavailable')}</p>
  ) : null;
}
