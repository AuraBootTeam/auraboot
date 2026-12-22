import { useRef, useCallback, useEffect, useState } from 'react';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import { EmbeddedReader } from '~/plugins/core-designer/components/report-designer/contract/EmbeddedReader';
import {
  Sheet,
  type Plan,
} from '~/plugins/core-designer/components/report-designer/contract/grid/PaperPanel';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import type { Values } from '~/plugins/core-designer/components/report-designer/contract/panel/engine';
import type { Tile } from './deck';

export type Published = { pid: string; generation: number; revision: number; title: string };
export function reports(signal: AbortSignal, pid?: string) {
  return request<Published[]>(
    '/api/report-library' + (pid ? '?pid=' + encodeURIComponent(pid) : ''),
    { signal, cache: 'no-store' },
  );
}
export function ReportTile({
  item,
  value,
  multiple,
  generation,
  filters,
}: {
  item: Tile;
  value: string;
  multiple?: string[];
  generation: number;
  filters?: Record<string, string>;
}) {
  const t = useLabel();
  const [failed, set] = useState(false);
  // A slow queued report must survive shorter refresh intervals.
  const [epoch, restart] = useState(generation);
  const pending = useRef(true);
  const finish = useCallback(() => {
    pending.current = false;
  }, []);
  useEffect(() => {
    if (!pending.current && epoch !== generation) {
      pending.current = true;
      set(false);
      restart(generation);
    }
  }, [epoch, generation]);
  const notify = useCallback(
    (s: string) => {
      if (s === 'unavailable') {
        finish();
        set(true);
      }
    },
    [finish],
  );
  const source = JSON.stringify({
    ...filters,
    ...(item.field && (value || multiple?.length)
      ? { [item.field]: multiple?.length ? multiple : value }
      : {}),
  });
  if (failed)
    return <p role="alert">{t('报表或参数不可用', 'Report or parameters unavailable')}</p>;
  return (
    <EmbeddedReader key={epoch} pid={item.ref} source={source} notify={notify}>
      {(values) => (
        <PublishedPage pid={item.ref} values={values} fresh={epoch > 0} finish={finish} />
      )}
    </EmbeddedReader>
  );
}

function PublishedPage({
  pid,
  values,
  fresh,
  finish,
}: {
  finish: () => void;
  pid: string;
  values: Values;
  fresh: boolean;
}) {
  const t = useLabel();
  const [result, set] = useState<{ plan: Plan; title: string; pages: number; id: string } | null>();
  const [index, page] = useState(1);
  const [busy, wait] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  useEffect(() => {
    const controller = new AbortController(),
      signal = controller.signal;
    async function load() {
      const [r] = await reports(signal, pid);
      if (r?.pid !== pid) throw Error('REPORT_UNAVAILABLE');
      type Job = { state: string; runId: string; pages: number };
      let job = await request<Job>('/api/report-runs' + (fresh ? '' : '?reuse=true'), {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        signal,
        body: JSON.stringify({
          pid,
          revision: r.revision,
          publication: r.generation,
          parameters: values,
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
        }),
      });
      for (let i = 0; i < 30 && ['QUEUED', 'RUNNING', 'WAIT_RETRY'].includes(job.state); i++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (signal.aborted) return;
        job = await request<Job>('/api/report-runs/' + job.runId, { signal, cache: 'no-store' });
      }
      if (job.state !== 'SUCCEEDED' || !job.pages) throw Error('REPORT_UNAVAILABLE');
      const plan = await request<Plan>('/api/report-runs/' + job.runId + '/pages/1', {
        signal,
        cache: 'no-store',
      });
      if (!signal.aborted) set({ plan, id: job.runId, title: r.title, pages: job.pages });
    }
    void load()
      .catch(() => {
        if (!signal.aborted) set(null);
      })
      .finally(() => {
        if (!signal.aborted) finish();
      });
    return () => controller.abort();
  }, [pid, values, key, fresh, finish]);
  const viewport = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0),
    [actual, zoom] = useState(false);
  const paper = result?.plan.pages[0]?.frame?.paper ?? result?.plan;
  useEffect(() => {
    const area = viewport.current;
    if (!area || !paper) return;
    const observer = new ResizeObserver(() => resize(area.clientWidth));
    observer.observe(area);
    return () => observer.disconnect();
  }, [paper]);
  if (!result?.plan.pages[0])
    return (
      <p role="status">
        {result === undefined
          ? t('正在运行报表…', 'Running report…')
          : t(
              '请核对发布状态、权限和必填参数',
              'Check publication, access and required parameters',
            )}
      </p>
    );
  async function turn(n: number) {
    if (!result || busy) return;
    wait(true);
    try {
      const plan = await request<Plan>('/api/report-runs/' + result.id + '/pages/' + n, {
        cache: 'no-store',
      });
      set({ ...result, plan });
      page(n);
    } catch {
      set(null);
    } finally {
      wait(false);
    }
  }
  return (
    <div data-testid="screen-report" className="flex h-full flex-col">
      <div className="flex items-center gap-3 p-2 text-sm">
        <a
          className="mr-auto truncate font-medium text-blue-700"
          href={'/reports/view/' + encodeURIComponent(pid)}
          target="_blank"
          rel="noreferrer"
        >
          {result.title}
        </a>
        <button type="button" className="shrink-0" onClick={() => zoom(!actual)}>
          {actual ? t('适宽', 'Fit width') : '100%'}
        </button>
        <button
          disabled={busy || index === 1}
          onClick={() => void turn(index - 1)}
          aria-label={t('上一页', 'Previous page')}
        >
          ←
        </button>
        {index} / {result.pages}
        <button
          disabled={busy || index === result.pages}
          onClick={() => void turn(index + 1)}
          aria-label={t('下一页', 'Next page')}
        >
          →
        </button>
      </div>
      <div ref={viewport} className="flex-1 overflow-auto bg-slate-100">
        <div
          style={{
            zoom: actual || !width ? 1 : Math.min(1, ((width - 2) * 25.4) / (96 * paper!.width)),
          }}
        >
          <Sheet plan={result.plan} page={result.plan.pages[0]} />
        </div>
      </div>
    </div>
  );
}
