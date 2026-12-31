import { RankReview } from './RankReview';
import { awaitSeal } from '~/plugins/core-designer/components/report-designer/contract/awaitSeal';
import { skill } from '../pages/home/questionPlan';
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

import { useSealedAccess } from '~/plugins/core-designer/components/report-designer/contract/ReaderAccess';
import { Results } from '../pages/home/ExploreWidget';
import type { DisplayPlan, Result } from '../pages/home/exploration';

type Projection = Result &
  Pick<DisplayPlan, 'view' | 'sort' | 'top'> & {
    rank: number;
    split: number;
    labels: string[];
    metrics: { label: string; kind: string; scale: number; additive?: boolean }[];
  };
function Analysis({
  data,
  run,
  standalone,
}: {
  standalone?: boolean;
  data: Projection;
  run: string;
}) {
  const [verified, refresh] = useState<Projection>();
  const [failed, fail] = useState(false);
  const [checking, wait] = useState(false);
  async function verify() {
    wait(true);
    try {
      const result = await skill<Projection>({ action: 'shared', readerRun: run });
      refresh(result);
      fail(false);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  const t = useLabel();
  const [overview, overviewMode] = useState(
    !!standalone &&
      data.view === 'table' &&
      data.top > 0 &&
      data.groups.length > data.top &&
      !!data.metrics[data.rank]?.additive,
  );
  const [view, set] = useState(data.view);
  const [all, toggle] = useState(false);
  if (failed)
    return (
      <p role="alert">
        {t('发布版本或权限已变化，请重新打开。', 'Publication or access changed. Reopen.')}
      </p>
    );
  data = verified ?? data;
  const fields = data.labels.map((label, i) => ({ id: 'd' + i, label }));
  const axes = fields.map((f) => f.id);
  const p: DisplayPlan = {
    ds: { fields },
    measures: data.metrics.map((m, i) => ({
      id: 'm' + i,
      label: m.label,
      format: { kind: m.kind, scale: m.scale },
    })),
    rank: 'm' + data.rank,
    sort: data.sort,
    top: data.top,
    rows: axes.slice(0, data.split),
    columns: axes.slice(data.split),
    view,
  };
  const focus = overview && !all;
  const preview = (
    <Results
      shares={!!data.metrics[data.rank]?.additive}
      key={view + String(all)}
      p={all ? { ...p, top: 0 } : p}
      data={data}
    />
  );
  return (
    <section
      className="space-y-3 overflow-auto rounded-lg border bg-white p-4"
      data-testid="published-analysis"
    >
      <div className="view-bar flex items-center gap-3 text-sm">
        <strong className="mr-auto">{t('只读分析', 'Published analysis')}</strong>
        {standalone &&
          p.top > 0 &&
          data.groups.length > p.top &&
          data.metrics[data.rank]?.additive && (
            <button
              className="ux-tool"
              aria-pressed={focus}
              onClick={() => {
                toggle(false);
                overviewMode(true);
                set('table');
              }}
            >
              {t('概览', 'Overview')}
            </button>
          )}
        {(['table', 'bar', 'line'] as const).map((kind, i) => (
          <button
            type="button"
            key={kind}
            className="rounded border px-3 py-1 aria-pressed:bg-blue-100"
            aria-pressed={!focus && view === kind}
            onClick={() => {
              overviewMode(false);
              set(kind);
            }}
          >
            {[t('透视表', 'Pivot'), t('柱状图', 'Bar'), t('折线图', 'Line')][i]}
          </button>
        ))}
      </div>
      <RankReview
        p={p}
        data={data}
        additive={!!data.metrics[data.rank]?.additive}
        all={all}
        toggle={() => toggle(!all)}
        focus={focus}
      >
        {preview}
      </RankReview>
      <button
        type="button"
        data-testid="verify-reader"
        disabled={checking}
        className="rounded border px-3 py-1 text-sm"
        onClick={verify}
      >
        {t('通过问数核对当前封存', 'Verify this snapshot with Agent')}
      </button>
      {verified && (
        <span data-testid="reader-verified" className="ml-2 text-sm">
          {t('同一运行 · 只读', 'Same run · Read only')}
        </span>
      )}
    </section>
  );
}
export type Published = {
  analysis?: boolean;
  pid: string;
  generation: number;
  revision: number;
  title: string;
};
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
  expanded,
  filters,
}: {
  item: Tile;
  value: string;
  multiple?: string[];
  generation: number;
  expanded?: boolean;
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
        <PublishedPage
          expanded={expanded}
          publication={item.publication}
          pid={item.ref}
          values={values}
          fresh={epoch > 0}
          finish={finish}
        />
      )}
    </EmbeddedReader>
  );
}

const done = () => {};
export function PublishedPage({
  standalone,
  publication,
  pid,
  values,
  fresh,
  expanded = false,
  finish = done,
}: {
  standalone?: boolean;
  publication?: number;
  expanded?: boolean;
  finish?: () => void;
  pid: string;
  values: Values;
  fresh: boolean;
}) {
  const t = useLabel();
  const [result, set] = useState<{ plan: Plan; title: string; pages: number; id: string } | null>();
  const [analysis, project] = useState<{ id: string; data: Projection }>();
  useSealedAccess(analysis?.id ?? result?.id);
  const [index, page] = useState(1);
  const [busy, wait] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  useEffect(() => {
    const controller = new AbortController(),
      signal = controller.signal;
    async function load() {
      const [r] = await reports(signal, pid);
      if (r?.pid !== pid || (publication !== undefined && r.generation !== publication))
        throw Error('REPORT_UNAVAILABLE');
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
      job = await awaitSeal(job, signal);
      if (r.analysis) {
        const data = await request<Projection>('/api/report-runs/' + job.runId + '/exploration', {
          signal,
          cache: 'no-store',
        });
        if (!signal.aborted) project({ id: job.runId, data });
        return;
      }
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
  }, [pid, values, key, fresh, finish, publication]);
  const viewport = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0),
    [inlineActual, inlineZoom] = useState(false),
    [fullActual, fullZoom] = useState(true);
  const actual = expanded ? fullActual : inlineActual;
  const zoom = expanded ? fullZoom : inlineZoom;
  useEffect(() => {
    if (!expanded) fullZoom(true);
  }, [expanded]);
  const paper = result?.plan.pages[0]?.frame?.paper ?? result?.plan;
  useEffect(() => {
    const area = viewport.current;
    if (!area || !paper) return;
    const observer = new ResizeObserver(() => resize(area.clientWidth));
    observer.observe(area);
    return () => observer.disconnect();
  }, [paper]);
  if (analysis)
    return (
      <Analysis standalone={standalone} key={analysis.id} run={analysis.id} data={analysis.data} />
    );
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
      <div className={'flex items-center gap-3 p-2 text-sm ' + (expanded ? '' : 'pr-20')}>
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
