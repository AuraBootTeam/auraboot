import { useEffect, useState, type ReactNode } from 'react';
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
  const [values, set] = useState<Values | null>();
  const t = useLabel();
  useEffect(() => {
    let stopped = false,
      checking = false,
      binding = '';
    async function verify() {
      if (stopped || checking) return;
      checking = true;
      try {
        const contract = await request<Contract>(
          '/api/report-library/embed?pid=' + encodeURIComponent(pid),
          { cache: 'no-store', signal: AbortSignal.timeout(8000) },
        );
        if (stopped) return;
        if (!contract.binding || (binding && binding !== contract.binding))
          throw Error('REPORT_SESSION');
        if (!binding) {
          binding = contract.binding;
          set(routeValues(contract, source));
          notify('ready');
        }
      } catch {
        if (!stopped) {
          set(null);
          stopped = true;
          notify('unavailable');
        }
      } finally {
        checking = false;
      }
    }
    void verify();
    const interval = setInterval(verify, 15000);
    window.addEventListener('focus', verify);
    document.addEventListener('visibilitychange', verify);
    return () => {
      stopped = true;
      clearInterval(interval);
      window.removeEventListener('focus', verify);
      document.removeEventListener('visibilitychange', verify);
    };
  }, [pid, source, notify]);
  return values ? (
    children(values)
  ) : values === null ? (
    <p role="alert">{t('报表嵌入不可用', 'Embedding unavailable')}</p>
  ) : null;
}
