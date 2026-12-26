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
import { Archive, Inbox, RefreshCw } from 'lucide-react';
import { usePermission } from '~/contexts/AuthContext';
import { request } from '../../services/reportDesignerService';
import { buttonClass, inputClass, useLabel } from './GridSetup';

type Attempt = { number: number; startedAt: string; endedAt?: string; outcome?: string };
function timings(job: Task, t: (zh: string, en: string) => string) {
  return job.queueMs != null && job.processingMs != null ? (
    <span data-testid="export-timing">
      {' '}
      · {t('排队', 'Queued')} {job.queueMs} ms · {t('处理（含重试）', 'Processing incl. retries')}{' '}
      {job.processingMs} ms
    </span>
  ) : null;
}
type Task = {
  checksum?: string;
  queueMs?: number;
  processingMs?: number;
  runId: string;
  jobId: string;
  revision: number;
  state: string;
  stage: string;
  format: string;
  attempts: number;
  createdAt: string;
  expiresAt: string;
  sealedAt?: string;
  digest?: string;
  pages?: number;
  bytes?: number;
  revoked: boolean;
  subscriptionId?: string;
  deliveredAt?: string;
  error?: string;
};
export async function verifyExport(bytes: ArrayBuffer, expected: string) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return actual === expected;
}

function ReaderFile({ job }: { job: Task }) {
  const t = useLabel();
  const [message, notify] = useState('');
  const [busy, wait] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  const url = '/api/report-artifacts/' + encodeURIComponent(job.jobId) + '/content';
  const label = t('下载 ', 'Download ') + job.format.toUpperCase();
  // Preserve native streaming for large files and clients without Web Crypto.
  if (!job.bytes || job.bytes > 32 * 1024 * 1024 || !job.checksum || !globalThis.crypto?.subtle)
    return (
      <a download href={url} data-testid="reader-download" className="underline">
        {label}
      </a>
    );
  const checksum = job.checksum;
  async function save() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    wait(true);
    notify(t('正在核验文件…', 'Verifying file…'));
    try {
      const start = performance.now();
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw Error();
      const bytes = await response.arrayBuffer();
      const downloaded = performance.now();
      if (
        bytes.byteLength !== job.bytes ||
        !(await verifyExport(bytes, checksum)) ||
        !available(job)
      )
        throw Error();
      if (controller.signal.aborted) return;
      const verified = performance.now();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(
        new Blob([bytes], {
          type: response.headers.get('Content-Type') ?? 'application/octet-stream',
        }),
      );
      link.download = 'report-v' + job.revision + '.' + job.format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      notify(
        t('下载 ', 'Transfer ') +
          Math.round(downloaded - start) +
          ' ms · ' +
          t('核验 ', 'Verified in ') +
          Math.ceil(verified - downloaded) +
          ' ms',
      );
    } catch {
      if (!controller.signal.aborted)
        notify(
          t('文件不可用或核验失败，请重新导出。', 'Unavailable or invalid file. Export again.'),
        );
    } finally {
      active.current = undefined;
      wait(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="underline"
        disabled={busy}
        data-testid="reader-download"
        onClick={() => void save()}
      >
        {label}
      </button>
      <span data-testid="reader-verification">{message}</span>
    </>
  );
}

type Delivery = {
  available: boolean;
  departments: string[];
  entries: { channel: string; job_id: string; next_at?: string; state: string; attempts: number }[];
};
type Schedule = {
  channel: string;
  department?: string;
  weekdaysOnly: boolean;
  holidays: string[];
  upstreams: string[];
  catchUp: boolean;
  waiting: boolean;
  id: string;
  format: string;
  zone: string;
  nextAt?: string;
  paused: boolean;
  cron?: string;
};
const api = '/api/report-runs',
  schedules = '/api/report-schedules/runtime';
const post = <T,>(url: string, body?: unknown) =>
  request<T>(url, {
    method: 'POST',
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify(body),
  });
const pending = (j: Task) => ['RUNNING', 'QUEUED', 'WAIT_RETRY'].includes(j.state);
const available = (j: Task) => !j.revoked && Date.parse(j.expiresAt) > Date.now();
const stamp = (v: string) => new Date(v).toLocaleString();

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
  reader,
  render,
}: {
  permissions?: { export: boolean; schedule: boolean; print: boolean };
  jobs?: boolean;
  reader?: 'ready' | 'route' | 'missing';
  input: {
    publication?: number;
    pid: string;
    revision: number;
    parameters: unknown;
    options: unknown;
  };
  render: (plan: Plan, inspect?: Inspect[]) => ReactNode;
}) {
  const t = useLabel();
  const fileAccess = usePermission('report.export.execute');
  const exportable = fileAccess && permissions?.export !== false;
  const subscribe =
    usePermission('report.schedule.manage') && exportable && permissions?.schedule !== false;
  const rotation = useState({ index: 0, paused: false });
  const [delivery, details] = useState<Delivery>(),
    [channel, sendVia] = useState('INBOX'),
    [department, assign] = useState('');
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
  const [format, setFormat] = useState('pdf');
  const [time, setTime] = useState('08:00');
  const [zone, setZone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
  );
  const [workdays, weekdays] = useState(false),
    [dates, exclude] = useState(''),
    [upstreams, depend] = useState<string[]>([]),
    [backlog, catchUp] = useState(false);
  const holidays = dates.split(/[,，\s]+/).filter(Boolean);
  const [once, setOnce] = useState(false);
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
    show((old) =>
      old && list.some((j) => j.jobId === old.job.jobId && available(j)) ? old : undefined,
    );
  }, [suffix, subscribe, input.publication]);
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
        code === 'SEAL_TIMEOUT'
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
  const [hour, minute] = time.split(':').map(Number);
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
  const execute = (reuse = false) =>
    act(async () => {
      show(undefined);
      setQueued(undefined);
      sealing.current?.abort();
      const controller = new AbortController();
      sealing.current = controller;
      const j = await post<Task>(reuse ? api + '?reuse=true' : api, input);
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
    if (busy || handled.current === pulse || !root.current) return;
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
      void execute();
    }, 0);
    return () => window.clearTimeout(timer);
  });
  const paperView = shown && (
    <ResultLineage
      key={'lineage:' + shown.job.runId}
      pid={input.pid}
      runId={shown.job.runId}
      page={shown.plan.pages[0]}
    >
      <RunExplorers key={'explorers:' + shown.job.runId} runId={shown.job.runId} />
      <ChartArea
        scope={input.pid + '.' + shown.job.revision}
        rotation={rotation}
        key={shown.job.runId}
        id={shown.job.runId}
      >
        <LiveAnalysis
          widthMm={primary ? (shown.plan.pages[0].frame?.paper ?? shown.plan).width : undefined}
          key={shown.job.runId}
          id={shown.job.runId}
          plan={shown.plan}
          render={render}
        />
      </ChartArea>
    </ResultLineage>
  );
  const previewPanel = (
    <>
      {primary && busy && (
        <p role="status" className="py-2 text-sm text-blue-800">
          {t('正在处理，请稍候…', 'Working…')}
        </p>
      )}
      {primary && !open && exportable && queued && queued.runId === shown?.job.runId && (
        <p role="status">
          {available(queued) && timings(queued, t)}
          {queued.state === 'SUCCEEDED' && available(queued) ? (
            <ReaderFile job={queued} key={queued.jobId} />
          ) : pending(queued) ? (
            t('正在导出… ', 'Exporting… ')
          ) : (
            t('请到任务中查看导出状态。', 'Check export status in tasks. ')
          )}
          <a href="/home?workspace=analysis&task=exports#tasks" className="text-blue-700 underline">
            {t('查看我的任务', 'View tasks')}
          </a>
        </p>
      )}
      {primary && result && !shown && (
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
          {shown.plan.noData && (
            <p role="status" data-testid="empty-period" className="p-2 text-sm">
              {t(
                '当前条件下没有可见数据，请调整期间或筛选。',
                'No visible data. Adjust period or filters.',
              )}
            </p>
          )}
          <div className="mb-3 flex flex-wrap items-center gap-2 max-md:order-last max-md:mt-3">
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
            {shown.page} / {shown.job.pages}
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
          {primary ? <ReadingMode plan={shown.plan}>{paperView}</ReadingMode> : paperView}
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
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              onClick={() => void execute()}
            >
              <RefreshCw size={16} />
              {t('查询', 'Run query')}
            </button>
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
            <span className="text-sm text-slate-600">
              {reader === 'route'
                ? t('请从关联业务记录打开此报表。', 'Open this report from its linked record.')
                : blocked
                  ? t('请补全或修正查询条件。', 'Complete or correct the filters.')
                  : shown
                    ? null
                    : t('查询后可查看结果到期时间。', 'Expiry is shown after running the query.')}
            </span>
          </div>
          {!open && (
            <fieldset className="min-w-0 space-y-3" disabled={busy}>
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
                className="flex items-center gap-1 rounded bg-blue-700 px-3 py-2 text-white"
                disabled={ctx?.invalid || blocked}
                onClick={() => execute()}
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
              <section data-subscribe className="rounded-lg border p-3">
                <h4 className="flex gap-2 font-semibold">
                  <Inbox size={18} />
                  {t('订阅到我的收件箱', 'My subscription inbox')}
                </h4>
                <div className="my-2 flex flex-wrap items-center gap-2">
                  {delivery?.available && (
                    <>
                      <label>
                        {t('到达提醒', 'Delivery notice')}{' '}
                        <select
                          className={inputClass}
                          value={channel}
                          onChange={(e) => sendVia(e.target.value)}
                        >
                          <option value="INBOX">{t('仅站内', 'Inbox only')}</option>
                          <option value="EMAIL">{t('邮件', 'Email')}</option>
                          <option value="WECOM">{t('企业微信', 'WeCom')}</option>
                        </select>
                      </label>
                      {channel !== 'INBOX' && (
                        <span>
                          {t(
                            '仅发送登录入口，按当前账号授权读取',
                            'Authenticated link only, using your data permissions',
                          )}
                        </span>
                      )}
                      {delivery.departments.length > 0 && (
                        <select
                          aria-label={t('限定所属部门', 'Require department')}
                          className={inputClass}
                          value={department}
                          onChange={(e) => assign(e.target.value)}
                        >
                          <option value="">{t('不限部门', 'Any department')}</option>
                          {delivery.departments.map((d) => (
                            <option key={d}>{d}</option>
                          ))}
                        </select>
                      )}
                    </>
                  )}
                  <select
                    aria-label={t('订阅频率', 'Frequency')}
                    className={inputClass}
                    value={once ? 'once' : 'daily'}
                    onChange={(e) => setOnce(e.target.value === 'once')}
                  >
                    <option value="daily">{t('每天', 'Daily')}</option>
                    <option value="once">{t('立即投递一次', 'Deliver once now')}</option>
                  </select>
                  {!once && (
                    <>
                      <input
                        aria-label={t('订阅时间', 'Schedule time')}
                        className={inputClass}
                        type="time"
                        value={time}
                        onChange={(e) => setTime(e.target.value)}
                      />
                      {time && (
                        <button
                          type="button"
                          className="text-sm text-blue-700 underline"
                          onClick={() =>
                            setTime(time.slice(0, 3) + String((minute + 7) % 60).padStart(2, '0'))
                          }
                        >
                          {t('错峰到本小时其他分钟', 'Stagger within this hour')}
                        </button>
                      )}
                      <input
                        className={inputClass}
                        aria-label={t('时区', 'Time zone')}
                        value={zone}
                        onChange={(e) => setZone(e.target.value)}
                      />
                      <label>
                        <input
                          type="checkbox"
                          checked={workdays}
                          onChange={(e) => weekdays(e.target.checked)}
                        />{' '}
                        {t('仅周一至周五', 'Weekdays only')}
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={backlog}
                          onChange={(e) => catchUp(e.target.checked)}
                        />{' '}
                        {t('补齐近 24 小时', 'Catch up 24 hours')}
                      </label>
                      <input
                        className={inputClass}
                        value={dates}
                        onChange={(e) => exclude(e.target.value)}
                        aria-label={t('跳过日期', 'Skip dates')}
                        placeholder={t(
                          '跳过日期，YYYY-MM-DD 逗号分隔',
                          'Exclude YYYY-MM-DD, comma separated',
                        )}
                      />
                    </>
                  )}
                  {plans.some((s) => s.nextAt) && (
                    <fieldset
                      data-testid="schedule-dependencies"
                      className="max-h-48 w-full overflow-y-auto rounded border p-2"
                    >
                      <legend>
                        {t('上游任务全部交付后执行', 'Run after all deliveries')} ·{' '}
                        {upstreams.length}
                        /8
                      </legend>
                      {plans
                        .filter((s) => s.nextAt)
                        .map((s) => (
                          <label className="flex items-center gap-2 py-1" key={s.id}>
                            <input
                              type="checkbox"
                              checked={upstreams.includes(s.id)}
                              disabled={upstreams.length >= 8 && !upstreams.includes(s.id)}
                              onChange={(e) =>
                                depend(
                                  e.target.checked
                                    ? [...upstreams, s.id]
                                    : upstreams.filter((id) => id !== s.id),
                                )
                              }
                            />
                            {s.format.toUpperCase()} · {s.zone} ·{' '}
                            {new Date(s.nextAt!).toLocaleString()} · {s.id.slice(0, 8)}
                          </label>
                        ))}
                    </fieldset>
                  )}
                  <select
                    className={inputClass}
                    aria-label={t('订阅格式', 'Subscription format')}
                    value={format}
                    onChange={(e) => setFormat(e.target.value)}
                  >
                    <option value="pdf">PDF</option>
                    <option value="xlsx">Excel</option>
                  </select>
                  <button
                    className={buttonClass}
                    disabled={blocked || ctx?.invalid || (!once && !time)}
                    onClick={() =>
                      act(() =>
                        post(schedules, {
                          input,
                          format,
                          zone,
                          channel: delivery?.available ? channel : 'INBOX',
                          department: department || undefined,
                          upstreams,
                          ...(once
                            ? { firstAt: new Date().toISOString() }
                            : {
                                weekdaysOnly: workdays,
                                holidays,
                                catchUp: backlog,
                                cron: '0 ' + minute + ' ' + hour + ' * * *',
                              }),
                        }),
                      )
                    }
                  >
                    {t('创建订阅', 'Subscribe')}
                  </button>
                </div>
                {delivery?.entries.slice(0, 10).map((d) => (
                  <p
                    key={d.job_id}
                    data-testid="dispatch-status"
                    role={['FAILED', 'DENIED'].includes(d.state) ? 'alert' : undefined}
                    className="py-1 text-sm break-all [&[role=alert]]:text-red-700"
                  >
                    {d.channel === 'EMAIL' ? t('邮件', 'Email') : t('企业微信', 'WeCom')} ·{' '}
                    {t('交付键', 'Delivery key')} {d.job_id} ·{' '}
                    {d.state === 'ACCEPTED'
                      ? t('网关已接收，未确认阅读', 'Gateway accepted, reading unconfirmed')
                      : d.state === 'FAILED'
                        ? t('投递失败', 'Failed')
                        : d.state === 'DENIED'
                          ? t('授权失效', 'Denied')
                          : t('待投递', 'Pending')}{' '}
                    · {t('尝试', 'Attempts')} {d.attempts}
                    {d.state === 'RETRY' && d.next_at && (
                      <>
                        {' '}
                        · {t('预计重试', 'Next retry')} {new Date(d.next_at).toLocaleString()}
                      </>
                    )}
                    {d.state === 'FAILED' &&
                      (d.attempts === 3 ? (
                        <button
                          type="button"
                          className="ml-2 underline"
                          disabled={busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                t(
                                  '确认按原交付键补发一次？',
                                  'Retry once with the same delivery key?',
                                ),
                              )
                            )
                              void act(
                                () => post('/api/report-portal/tasks/' + d.job_id + '/retry'),
                                true,
                              );
                          }}
                        >
                          {t('按原交付键补发', 'Retry with the same key')}
                        </button>
                      ) : (
                        t(' · 请核查接收端', ' · Check receiver')
                      ))}
                    {d.state === 'DENIED' &&
                      t(' · 请核查订阅和权限', ' · Check subscription and access')}
                  </p>
                ))}
                {plans
                  .filter((s) => s.nextAt)
                  .map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center gap-2"
                      data-testid="subscription"
                    >
                      <span>{s.id.slice(0, 8)}</span>
                      {s.weekdaysOnly && <span>{t('工作日', 'Weekdays')}</span>}
                      {s.holidays?.length > 0 && (
                        <span>
                          {t('跳过', 'Skip')} {s.holidays.join(', ')}
                        </span>
                      )}
                      {s.catchUp && <span>{t('补齐遗漏', 'Catch up')}</span>}
                      {s.upstreams?.length > 0 && (
                        <span>
                          {s.waiting ? t('等待上游', 'Waiting') : t('依赖', 'Depends on')}{' '}
                          {s.upstreams.map((id) => id.slice(0, 8)).join(' · ')}
                        </span>
                      )}
                      <button
                        className={buttonClass}
                        disabled={s.waiting}
                        onClick={() => act(() => post(schedules + '/' + s.id + '/compensate'))}
                      >
                        {t('立即补跑', 'Run make-up')}
                      </button>
                      {s.format.toUpperCase()} · {s.zone} ·{' '}
                      {new Date(s.nextAt!).toLocaleString(undefined, { timeZone: s.zone })}
                      <button
                        className={buttonClass}
                        onClick={() =>
                          act(() => post(schedules + '/' + s.id + '/pause?paused=' + !s.paused))
                        }
                      >
                        {s.paused
                          ? t('恢复订阅', 'Resume subscription')
                          : t('暂停订阅', 'Pause subscription')}
                      </button>
                      <button
                        className={buttonClass}
                        onClick={() => {
                          if (window.confirm(t('停止后续投递？', 'Stop future deliveries?')))
                            void act(() => request(schedules + '/' + s.id, { method: 'DELETE' }));
                        }}
                      >
                        {t('取消订阅', 'Unsubscribe')}
                      </button>
                    </div>
                  ))}
              </section>
            )}
            <div className="max-h-96 divide-y overflow-auto" data-testid="run-history">
              {!jobs.length && (
                <p className="p-2 text-slate-500">{t('暂无运行记录', 'No runs yet')}</p>
              )}
              {jobs.map((j) => (
                <div
                  key={j.jobId}
                  data-job={j.jobId}
                  className="flex flex-wrap items-center justify-between gap-2 py-3"
                >
                  <div>
                    <b>
                      {j.subscriptionId ? t('收件箱 · ', 'Inbox · ') : ''}
                      {j.format === 'view' ? t('预览', 'Preview') : j.format.toUpperCase()} · v
                      {j.revision}
                    </b>
                    <time className="ml-3 text-slate-600">{stamp(j.createdAt)}</time>
                    <div className="mt-1 text-xs text-slate-600">
                      {!available(j)
                        ? j.revoked && remaining(j.expiresAt) > 0
                          ? t('已撤销', 'Revoked')
                          : t('已过期', 'Expired')
                        : j.deliveredAt
                          ? t('已送达', 'Delivered')
                          : labels[j.state]}{' '}
                      · {t('执行次数 ', 'Attempts ')}
                      {j.attempts}
                      {timings(j, t)}
                      {j.sealedAt && ' · ' + t('封存于 ', 'Sealed ') + stamp(j.sealedAt)}{' '}
                      {j.bytes && ' · ' + Math.ceil(j.bytes / 1024) + ' KB'}
                      {j.error && (
                        <span className="text-red-700">
                          {' '}
                          ·{' '}
                          {j.error === 'REVISION_CHANGED'
                            ? t('版本已变更，请重新订阅', 'Revision changed. Subscribe again.')
                            : unavailable}
                        </span>
                      )}
                    </div>
                    {audit?.id === j.jobId && (
                      <div
                        className="mt-2 rounded bg-slate-50 p-2 text-xs leading-6"
                        data-testid="attempts"
                      >
                        <div>
                          <Expiry value={j.expiresAt} />
                        </div>
                        {j.digest && (
                          <div>
                            {t('封存摘要', 'Snapshot digest')} <code>{j.digest.slice(0, 16)}</code>
                          </div>
                        )}
                        {audit.list.map((a) => (
                          <div key={a.number}>
                            #{a.number}　{stamp(a.startedAt)} →{' '}
                            {a.endedAt ? stamp(a.endedAt) : t('执行中', 'Running')} ·{' '}
                            {a.outcome === 'SUCCEEDED'
                              ? t('成功', 'Completed')
                              : a.outcome === 'LEASE_LOST'
                                ? t('租约中断', 'Lease lost')
                                : a.endedAt
                                  ? t('已停止', 'Stopped')
                                  : t('等待结果', 'Pending')}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      className={buttonClass}
                      onClick={() =>
                        audit?.id === j.jobId
                          ? inspect(undefined)
                          : act(async () =>
                              inspect({
                                id: j.jobId,
                                list: await request<Attempt[]>(
                                  '/api/report-jobs/' + j.jobId + '/attempts',
                                ),
                              }),
                            )
                      }
                    >
                      {audit?.id === j.jobId
                        ? t('收起详情', 'Hide details')
                        : t('执行详情', 'Run details')}
                    </button>
                    {available(j) && pending(j) && (
                      <button
                        className={buttonClass}
                        onClick={() =>
                          act(() =>
                            post('/api/report-jobs/' + j.jobId + '/cancel?fence=' + j.attempts),
                          )
                        }
                      >
                        {t('取消任务', 'Cancel job')}
                      </button>
                    )}
                    {available(j) && j.state === 'SUCCEEDED' && (
                      <>
                        {j.format === 'view' && (
                          <button className={buttonClass} onClick={() => act(() => preview(j))}>
                            {t('查看封存', 'View snapshot')}
                          </button>
                        )}
                        {j.bytes && exportable && (
                          <a
                            className={buttonClass}
                            href={'/api/report-artifacts/' + j.jobId + '/content'}
                            download
                          >
                            {t('下载文件', 'Download file')}
                          </a>
                        )}
                        {j.runId === j.jobId && (
                          <button
                            className={buttonClass}
                            onClick={() => {
                              if (
                                window.confirm(
                                  t(
                                    '撤销本次封存及全部关联文件？',
                                    'Revoke this snapshot and its files?',
                                  ),
                                )
                              )
                                void act(() => post(api + '/' + j.runId + '/revoke'));
                            }}
                          >
                            {t('撤销结果', 'Revoke result')}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </fieldset>
        )}
      </details>
    </>
  );
}
