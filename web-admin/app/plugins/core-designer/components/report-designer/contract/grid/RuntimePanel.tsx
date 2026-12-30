import { PageHighlights } from '../PageHighlights';
import { dashboardPreview, type InitialBoard } from './dashboardPreview';
import { Discussion } from './Discussion';
import { ReadingAnalysis } from '../ReadingAnalysis';
import { ReaderFile, available } from './DownloadDiagnostics';
import { Expiry, remaining } from '../Expiry';
import { ReadingMode } from '../ReaderTools';
import { awaitSeal } from '../awaitSeal';
import { AccessFallback, useSealedAccess } from '../ReaderAccess';
import { OutputCheck } from '../OutputCheck';
import type { Plan } from './PaperPanel';
import { ResultLineage } from '../ResultLineage';
import { RunExplorers } from '../SemanticExplorer';
import { Operations } from '../Operations';
import { ChartArea } from '../charts/Board';
import { useBus } from '../panel/Panel';
import { LiveAnalysis, type Inspect } from './AnalysisPanel';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Archive, ArrowDownToLine, RefreshCw } from 'lucide-react';
import { usePermission } from '~/contexts/AuthContext';
import { request } from '../../services/reportDesignerService';
import { buttonClass, useLabel } from './GridSetup';

import {
  type Task,
  type Schedule,
  type Delivery,
  type Attempt,
  type RunInput,
  stamp,
  timings,
  api,
  schedules,
  pending,
  post,
} from './runTasks';
import { SubscriptionInbox, useSubscriptionForm } from './SubscriptionInbox';
import { RunHistory } from './RunHistory';
export { verifyExport } from './DownloadDiagnostics';
const live = async () => true;
export function RuntimePanel(props: Parameters<typeof RuntimeContent>[0]) {
  return (
    <AccessFallback probe={live}>
      <RuntimeContent {...props} />
    </AccessFallback>
  );
}
function RuntimeContent({
  input,
  permissions,
  jobs: openJobs,
  embedded,
  reader,
  conditions,
  render,
}: {
  permissions?: { export: boolean; schedule: boolean; print: boolean };
  jobs?: boolean;
  embedded?: boolean;
  conditions?: string;
  reader?: 'ready' | 'route' | 'missing';
  input: RunInput;
  render: (plan: Plan, inspect?: Inspect[]) => ReactNode;
}) {
  const t = useLabel();
  const fileAccess = usePermission('report.export.execute');
  const exportable = fileAccess && permissions?.export !== false;
  const subscribe =
    usePermission('report.schedule.manage') && exportable && permissions?.schedule !== false;
  const [readingDetail, setReadingDetail] = useState<boolean>();
  const rotation = useState({ index: 0, paused: false });
  const [delivery, details] = useState<Delivery>();
  const form = useSubscriptionForm();
  const { depend } = form;
  const [open, toggle] = useState(!!openJobs);
  const [audit, inspect] = useState<{ id: string; list: Attempt[] }>();
  const [jobs, setJobs] = useState<Task[]>([]);
  const [plans, setPlans] = useState<Schedule[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setError] = useState('');
  const primary = reader !== undefined && !openJobs;
  const blocked = reader === 'missing' || reader === 'route';
  const signature = JSON.stringify(input.parameters);
  const [result, show] = useState<{
    job: Task;
    page: number;
    plan: Plan;
    board?: InitialBoard;
    criteria: string;
    historical?: boolean;
  }>();
  const shown = !primary || result?.criteria === signature ? result : undefined;
  const [queued, setQueued] = useState<Task>();
  useEffect(() => {
    if (!result) return;
    let timer: number;
    const check = () => {
      const ms = remaining(result.job.expiresAt);
      if (ms > 0) {
        timer = window.setTimeout(check, Math.min(ms, 2147483647));
        return;
      }
      show(undefined);
      setQueued(undefined);
      setError(t('结果已过期，请重新查询。', 'Results expired. Run the query again.'));
    };
    check();
    return () => window.clearTimeout(timer);
  }, [result, t]);
  useEffect(() => {
    if (
      open ||
      !queued ||
      !pending(queued) ||
      !exportable ||
      !shown ||
      queued.runId !== shown.job.runId
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(
      async () => {
        try {
          const job = await request<Task>('/api/report-jobs/' + encodeURIComponent(queued.jobId), {
            signal,
            cache: 'no-store',
          });
          if (!signal.aborted && job.jobId === queued.jobId && job.runId === queued.runId)
            setQueued(job);
        } catch {
          if (!signal.aborted) setQueued({ ...queued, state: 'UNKNOWN' });
        }
      },
      queued.state === 'QUEUED' ? 350 : 800,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, queued, exportable, shown]);
  useSealedAccess(result?.job.runId);
  const serial = useRef(0);
  const sealing = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => sealing.current?.abort(), [input.pid, input.revision, input.publication]);
  const suffix = '?pid=' + encodeURIComponent(input.pid);
  const labels: Record<string, string> = {
    QUEUED: t('排队中', 'Queued'),
    RUNNING: t('执行中', 'Running'),
    SUCCEEDED: t('已完成', 'Ready'),
    WAIT_RETRY: t('等待重试', 'Retry pending'),
    FAILED: t('失败', 'Failed'),
    CANCELLED: t('已取消', 'Cancelled'),
  };
  const unavailable = t(
    '结果不可用，请检查报表版本、权限与有效期后重新运行。',
    'Check revision, access and expiry before running again.',
  );
  const refresh = useCallback(async () => {
    const n = ++serial.current;
    const [list, saved, notices] = await Promise.all([
      request<Task[]>(api + suffix),
      subscribe ? request<Schedule[]>(schedules + suffix) : Promise.resolve([]),
      subscribe && input.publication
        ? request<Delivery>(schedules + '/delivery' + suffix).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    if (n !== serial.current) return;
    setJobs(list);
    setPlans(saved);
    depend((old) => old.filter((id) => saved.some((s) => s.id === id && s.nextAt)));
    details(notices);
    // History is filtered and capped. A missing row must not unregister the live
    // access probe before it can shield the reader on a model permission change.
    show((old) =>
      old && list.some((j) => j.jobId === old.job.jobId && !available(j)) ? undefined : old,
    );
  }, [suffix, subscribe, input.publication, depend]);
  useEffect(() => {
    if (!open) return;
    const invalidate = () => {
      serial.current++;
    };
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        await refresh();
      } catch {
        if (live) {
          setError(unavailable);
          show(undefined);
          setJobs([]);
          setPlans([]);
          details(undefined);
        }
      }
      if (live) timer = setTimeout(poll, 2500);
    }
    void poll();
    return () => {
      live = false;
      invalidate();
      clearTimeout(timer);
    };
  }, [open, refresh, unavailable]);
  async function act(action: () => Promise<unknown>, keepResult = false) {
    setBusy(true);
    setError('');
    try {
      await action();
      if (!primary || open) await refresh();
    } catch (e) {
      if (!keepResult) show(undefined);
      const code = e instanceof Error ? e.message : '';
      setError(
        code === 'QUERY_RATE_LIMIT'
          ? t('查询次数过多，请等待一分钟后重试。', 'Query limit reached. Retry in one minute.')
          : code === 'SEAL_TIMEOUT'
            ? t('等待封存超时，请在运行记录中检查进度。', 'Seal timed out. Check run history.')
            : code === 'SEAL_FAILED'
              ? t('封存失败，请检查运行记录。', 'Sealing failed. Check run history.')
              : code === 'SEAL_CANCELLED'
                ? t('封存已取消。', 'Sealing cancelled.')
                : code === 'QUEUE_FULL'
                  ? t('队列已满，请稍后重试。', 'Queue full. Try again later.')
                  : code === 'SCHEDULE_TIME'
                    ? t('请核对时区和时间。', 'Check the time zone and time.')
                    : unavailable,
      );
    } finally {
      setBusy(false);
    }
  }
  async function preview(job: Task, page = 1) {
    const plan = await request<Plan>(api + '/' + job.runId + '/pages/' + page);
    show({
      job,
      page,
      plan,
      criteria: signature,
      historical: shown?.job.runId !== job.runId || shown.historical,
    });
  }
  const outputs = (j: Task) =>
    exportable && (
      <>
        {['pdf', 'xlsx', 'json'].map((f) => (
          <button
            key={f}
            className={buttonClass}
            onClick={() =>
              act(async () => {
                const job = await post<Task>(api + '/' + j.runId + '/exports?format=' + f);
                if (primary && !open) setQueued(job);
              }, primary)
            }
          >
            {primary && !open ? t('导出 ', 'Export ') : t('后台导出 ', 'Queue ')}
            {f.toUpperCase()}
          </button>
        ))}
      </>
    );
  const ctx = useBus(),
    handled = useRef(0),
    root = useRef<HTMLDetailsElement>(null);
  const dashboard = primary && !!ctx?.panel.dashboard;
  const execute = (reuse = false, opening = false) =>
    act(async () => {
      show(undefined);
      setQueued(undefined);
      sealing.current?.abort();
      const controller = new AbortController();
      sealing.current = controller;
      const url = reuse ? api + '?reuse=true' : api;
      if (dashboard) {
        try {
          const next = await dashboardPreview(url, input, opening, controller.signal);
          if (!controller.signal.aborted) show({ ...next, page: 1, criteria: signature });
        } catch (error) {
          if (controller.signal.aborted) return;
          controller.abort();
          throw error;
        }
        return;
      }
      const j = await post<Task>(url, input, opening);
      const job = await awaitSeal(j, controller.signal);
      const plan = await request<Plan>(api + '/' + job.runId + '/pages/1', {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!controller.signal.aborted) show({ job, page: 1, plan, criteria: signature });
    });
  useEffect(() => {
    const pulse = ctx?.state.refresh ?? 0;
    if (!pulse) {
      handled.current = 0;
      return;
    }
    if (handled.current === pulse || !root.current) return;
    if (busy) {
      // Release an obsolete preview; the latest pulse runs once act() settles.
      if (dashboard) sealing.current?.abort();
      return;
    }
    handled.current = pulse;
    if (ctx?.invalid || blocked) return;
    if (!primary) root.current.open = true;
    void execute();
  });
  const initial = useRef(true);
  useEffect(() => {
    if (!initial.current) return;
    if (!primary || blocked || busy || ctx?.state.refresh) {
      initial.current = false;
      return;
    }
    // Cancel the development StrictMode probe before creating a server job.
    const timer = window.setTimeout(() => {
      initial.current = false;
      void execute(false, true);
    }, 0);
    return () => window.clearTimeout(timer);
  });
  const charts = (content: ReactNode) =>
    shown && (
      <ChartArea
        glance={dashboard}
        initial={shown.board}
        criteria={shown.criteria}
        scope={input.pid + '.' + shown.job.revision + '.' + (input.publication ?? 'draft')}
        rotation={rotation}
        key={shown.job.runId}
        id={shown.job.runId}
      >
        {content}
      </ChartArea>
    );
  const sheet = shown && (
    <LiveAnalysis
      foldOriginal={primary && !open}
      exportable={primary && exportable}
      widthMm={primary ? (shown.plan.pages[0].frame?.paper ?? shown.plan).width : undefined}
      key={shown.job.runId}
      id={shown.job.runId}
      plan={shown.plan}
      render={render}
    />
  );
  const paperView = shown && (
    <ResultLineage
      key={'lineage:' + shown.job.runId}
      pid={input.pid}
      runId={shown.job.runId}
      page={shown.plan.pages[0]}
    >
      <RunExplorers key={'explorers:' + shown.job.runId} runId={shown.job.runId} />
      {primary ? sheet : charts(sheet)}
    </ResultLineage>
  );
  const reading = shown && (
    <ReadingMode plan={shown.plan} manual={readingDetail} pick={setReadingDetail}>
      {paperView}
    </ReadingMode>
  );
  const previewPanel = (
    <>
      {primary && busy && (
        <p role="status" className="py-2 text-sm text-blue-800">
          {t('正在处理，请稍候…', 'Working…')}
        </p>
      )}
      {primary && !open && exportable && queued && queued.runId === shown?.job.runId && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-blue-50 p-3 text-sm"
        >
          {available(queued) && timings(queued, t, false)}
          {queued.state === 'SUCCEEDED' && available(queued) ? (
            <ReaderFile job={queued} key={queued.jobId} />
          ) : pending(queued) ? (
            labels[queued.state]
          ) : (
            t('请到任务中查看导出状态。', 'Check export status in tasks. ')
          )}
          <a href="/home?workspace=analysis&task=exports#tasks" className="text-blue-700 underline">
            {t('查看我的任务', 'View tasks')}
          </a>
        </div>
      )}
      {primary && !blocked && result && !shown && (
        <p role="status">
          {t('条件已修改，请重新查询。', 'Filters changed. Run the query again.')}
        </p>
      )}
      {err && (
        <p role="alert" className="text-red-700">
          {err}
        </p>
      )}
      {shown && (
        <section
          className="rounded bg-slate-100 p-3 max-md:flex max-md:flex-col max-md:p-1"
          data-testid="sealed-preview"
        >
          {primary &&
            !dashboard &&
            !shown.plan.noData &&
            !(shown.plan.pages[0].frame?.paper ?? shown.plan).imprint && (
              <PageHighlights
                key={shown.job.runId + ':' + shown.page + ':' + readingDetail}
                page={shown.plan.pages[0]}
              />
            )}
          {primary ? charts(reading) : null}
          {primary && input.publication != null && (
            <Discussion
              key={'discussion:' + shown.job.jobId}
              job={shown.job.jobId}
              page={shown.page}
            />
          )}
          {shown.plan.noData && (
            <p role="status" data-testid="empty-period" className="p-2 text-sm">
              {t(
                '当前条件下没有可见数据，请调整期间或筛选。',
                'No visible data. Adjust period or filters.',
              )}
            </p>
          )}
          <div
            tabIndex={primary ? -1 : undefined}
            className="reader-output mb-3 flex flex-wrap items-center gap-2 max-md:order-last max-md:mt-3"
          >
            <b>
              {primary
                ? shown.historical
                  ? t('历史结果', 'Historical result')
                  : t('查询结果', 'Results')
                : t('封存预览', 'Sealed preview')}{' '}
              · v{shown.job.revision}
            </b>
            <button
              className={buttonClass}
              disabled={shown.page === 1}
              onClick={() => act(() => preview(shown.job, shown.page - 1))}
            >
              {t('向前翻页', 'Back')}
            </button>
            {primary && (shown.job.pages ?? 0) > 1 ? (
              <label>
                <input
                  type="number"
                  className="w-14 rounded border p-1 text-center"
                  aria-label={t('转到页码', 'Go to page')}
                  key={shown.job.runId + ':' + shown.page}
                  min={1}
                  max={shown.job.pages}
                  defaultValue={shown.page}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={(e) => {
                    const n = e.currentTarget.valueAsNumber;
                    e.currentTarget.value = String(shown.page);
                    if (
                      Number.isInteger(n) &&
                      n !== shown.page &&
                      n >= 1 &&
                      n <= (shown.job.pages ?? 0)
                    )
                      act(() => preview(shown.job, n));
                  }}
                />
                <span className="sr-only">{shown.page}</span> / {shown.job.pages}
              </label>
            ) : (
              <>
                {shown.page} / {shown.job.pages}
              </>
            )}
            <button
              className={buttonClass}
              disabled={shown.page === shown.job.pages}
              onClick={() => act(() => preview(shown.job, shown.page + 1))}
            >
              {t('向后翻页', 'Forward')}
            </button>
            {primary && (
              <span className="text-sm text-slate-600">
                {stamp(shown.job.sealedAt || shown.job.createdAt)}
              </span>
            )}
            <Expiry value={shown.job.expiresAt} />
            <OutputCheck charts={shown.plan.outputCharts} />
            {outputs(shown.job)}
            {fileAccess &&
              permissions?.print &&
              input.publication &&
              ((shown.job.pages ?? 0) > 100 ? (
                <small>{t('打印副本上限为 100 页', 'Print copies are limited to 100 pages')}</small>
              ) : (
                <a
                  className={buttonClass}
                  href={api + '/' + shown.job.runId + '/print'}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('打开带水印打印副本', 'Open watermarked print copy')}
                </a>
              ))}
          </div>
          {!primary && paperView}
        </section>
      )}
    </>
  );
  return (
    <>
      {primary && (
        <section
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-4"
          data-testid="reader-query"
        >
          <div className="flex flex-wrap items-center gap-3">
            <button
              disabled={blocked || busy}
              className="report-action"
              onClick={() => void execute()}
            >
              <RefreshCw size={16} />
              {t('查询', 'Run query')}
            </button>
            {dashboard && shown && !open && fileAccess && (permissions?.print || exportable) && (
              <button
                className={buttonClass + ' inline-flex items-center gap-1'}
                onClick={(event) => {
                  const target = event.currentTarget
                    .closest('[data-testid="reader-query"]')
                    ?.querySelector<HTMLElement>('.reader-output');
                  target?.focus({ preventScroll: true });
                  target?.scrollIntoView({ block: 'center' });
                }}
              >
                <ArrowDownToLine size={15} />
                {t('输出选项', 'Output options')}
              </button>
            )}
            {shown && input.publication != null && (
              <button
                className={buttonClass}
                onClick={() => {
                  const box = root.current?.parentElement?.querySelector<HTMLDetailsElement>(
                    '[data-testid="report-discussion"]',
                  );
                  if (box) {
                    box.open = true;
                    box.scrollIntoView({ block: 'center' });
                    box.querySelector('select')?.focus();
                  }
                }}
              >
                {t('查看与添加批注', 'Review or add notes')}
              </button>
            )}
            {subscribe && (
              <button
                disabled={blocked || busy}
                className={buttonClass}
                onClick={() => {
                  toggle(true);
                  requestAnimationFrame(() => {
                    const policy = root.current?.querySelector<HTMLDetailsElement>(
                      '[data-testid="subscription-policy"]',
                    );
                    if (policy) {
                      policy.open = true;
                      policy.scrollIntoView({ block: 'center' });
                      policy.querySelector<HTMLSelectElement>('[data-alert-rule]')?.focus();
                    }
                  });
                }}
              >
                {t('异常提醒', 'Metric alert')}
              </button>
            )}
            {subscribe && (
              <button
                disabled={blocked || busy}
                className={buttonClass}
                onClick={() => {
                  toggle(true);
                  requestAnimationFrame(() =>
                    root.current
                      ?.querySelector('[data-subscribe]')
                      ?.scrollIntoView({ block: 'start' }),
                  );
                }}
              >
                {t('订阅', 'Subscribe to report')}
              </button>
            )}
            <span role="status" className="text-sm text-slate-600">
              {reader === 'route'
                ? t('请从关联业务记录打开此报表。', 'Open this report from its linked record.')
                : blocked
                  ? t('请补全或修正查询条件。', 'Complete or correct the filters.')
                  : result || busy || err
                    ? null
                    : t('查询后可查看结果到期时间。', 'Expiry is shown after running the query.')}
            </span>
          </div>
          {!open && (
            <fieldset className="min-w-0 space-y-3" disabled={busy}>
              <ReadingAnalysis shown={shown} conditions={conditions ?? ''} />
              {previewPanel}
            </fieldset>
          )}
        </section>
      )}
      <details
        ref={root}
        data-testid="report-runtime"
        open={open}
        onToggle={(e) => toggle(e.currentTarget.open)}
        className="rounded-lg border bg-white p-3 text-sm"
      >
        <summary className="cursor-pointer font-semibold">
          {primary
            ? t('历史记录与订阅', 'History and subscriptions')
            : t('运行记录与订阅', 'Runs and subscriptions')}{' '}
          · v{input.revision}
        </summary>
        {open && (
          <fieldset disabled={busy} className="mt-3 min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <button
                className="report-action"
                disabled={ctx?.invalid || blocked}
                onClick={() => execute(false, embedded && !result)}
              >
                <Archive size={16} />
                {t('运行并封存', 'Run and seal')}
              </button>
              <button
                className={buttonClass}
                disabled={ctx?.invalid || blocked}
                onClick={() => execute(true)}
                data-testid="reuse-run"
              >
                {t('复用 60 秒内快照（可能有延迟）', 'Reuse snapshot up to 60s old')}
              </button>
              <Operations pid={input.pid} />
              {!primary && (
                <span className="text-slate-600">
                  {t(
                    '使用已保存的版本、当前试算参数和分页设置。到期时间以本次结果为准。',
                    'Uses the saved revision, trial parameters and paper settings. Each result shows its expiry.',
                  )}
                </span>
              )}
              <button
                className={buttonClass}
                aria-label={t('刷新运行记录', 'Refresh runs')}
                onClick={() => act(refresh)}
              >
                <RefreshCw size={16} />
              </button>
            </div>
            {previewPanel}
            {subscribe && (
              <SubscriptionInbox
                preview={shown?.historical ? undefined : shown?.plan}
                form={form}
                input={input}
                delivery={delivery}
                plans={plans}
                act={act}
                blocked={blocked || !!ctx?.invalid}
                busy={busy}
              />
            )}
            <RunHistory
              jobs={jobs}
              labels={labels}
              unavailable={unavailable}
              audit={audit}
              inspect={inspect}
              act={act}
              preview={preview}
              exportable={exportable}
            />
          </fieldset>
        )}
      </details>
    </>
  );
}
