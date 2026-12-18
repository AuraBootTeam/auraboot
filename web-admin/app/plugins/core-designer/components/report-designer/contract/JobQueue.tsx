import { useState } from 'react';
import { request } from '../services/reportDesignerService';
import { buttonClass, inputClass, useLabel } from './grid/GridSetup';

type Job = {
  id: string;
  title?: string;
  format: string;
  state: string;
  fence: number;
  createdAt: string;
  scheduled: boolean;
  retryable: boolean;
};
type Outcome = { id: string; result: string };
const api = '/api/report-operations/jobs';

export function JobQueue() {
  const t = useLabel();
  const [rows, show] = useState<Job[]>(),
    [selected, select] = useState<string[]>([]),
    [query, search] = useState(''),
    [state, filter] = useState('');
  const [busy, pending] = useState(false),
    [error, fail] = useState(false),
    [outcome, report] = useState<(Outcome & { label: string })[]>();
  const states: Record<string, string> = {
    QUEUED: t('排队中', 'Queued'),
    RUNNING: t('执行中', 'Running'),
    WAIT_RETRY: t('等待重试', 'Waiting to retry'),
  };
  const visible =
    rows?.filter(
      (job) =>
        (!state || job.state === state) &&
        (!query.trim() || job.title?.toLowerCase().includes(query.trim().toLowerCase())),
    ) ?? [];
  const chosen = visible.filter((job) => selected.includes(job.id));
  function label(job: Job) {
    return (
      t('任务', 'Job') +
      ' ' +
      ((rows?.indexOf(job) ?? 0) + 1) +
      ' · ' +
      (job.title || t('已移除报表', 'Removed report'))
    );
  }
  const skipped = outcome?.filter((item) => item.result !== 'APPLIED').length ?? 0;
  async function load(action?: 'CANCEL' | 'RETRY') {
    if (busy) return;
    if (
      action &&
      !window.confirm(
        action === 'CANCEL'
          ? t(
              '确认取消所选任务？其他成员的任务也会停止，已完成任务将跳过。',
              'Cancel selected jobs, including jobs owned by other members? Finished jobs will be skipped.',
            )
          : t(
              '立即重新排队？保留原执行次数与权限检查。',
              'Requeue now? Attempt limits and access checks still apply.',
            ),
      )
    )
      return;
    pending(true);
    fail(false);
    report(undefined);
    try {
      if (action) {
        const results = await request<Outcome[]>(api, {
          method: 'POST',
          body: JSON.stringify({
            action,
            jobs: chosen.map(({ id, state, fence }) => ({ id, state, fence })),
          }),
        });
        report(
          results.map((item) => ({
            ...item,
            label: label(chosen.find((job) => item.id === job.id)!),
          })),
        );
      }
      show(await request<Job[]>(api, { cache: 'no-store' }));
    } catch {
      fail(true);
      show(undefined);
    } finally {
      select([]);
      pending(false);
    }
  }
  return (
    <section data-testid="job-queue" className="space-y-2 rounded-lg border bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="mr-auto font-semibold">
          {t('当前环境活动队列', 'Active jobs in this environment')}
        </h4>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void load()}>
          {rows ? t('刷新队列', 'Refresh queue') : t('查看任务队列', 'View queue')}
        </button>
      </div>
      {error && (
        <p role="alert">
          {t(
            '无法核实队列状态，请刷新后再操作。',
            'Unable to verify queue status. Refresh before acting.',
          )}
        </p>
      )}
      {outcome && (
        <p role="status">
          {t('已处理', 'Applied')} {outcome.length - skipped} · {t('已跳过', 'Skipped')} {skipped}
          {skipped > 0 &&
            t('（状态或执行轮次已变化，或不再可处理）', ' (changed or no longer eligible)')}
        </p>
      )}
      {outcome && (
        <details>
          <summary className="cursor-pointer">{t('本次操作明细', 'Batch results')}</summary>
          <ul>
            {outcome.map((item) => (
              <li key={item.id}>
                {item.label} ·{' '}
                {item.result === 'APPLIED' ? t('已处理', 'Applied') : t('已跳过', 'Skipped')}
              </li>
            ))}
          </ul>
        </details>
      )}
      {rows && (
        <>
          <fieldset disabled={busy} className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                className={inputClass}
                value={query}
                aria-label={t('筛选队列报表', 'Filter queue by report')}
                placeholder={t('按报表名称搜索', 'Search by report')}
                onChange={(e) => {
                  search(e.target.value);
                  select([]);
                }}
              />
              <select
                className={inputClass}
                aria-label={t('任务状态', 'Job state')}
                value={state}
                onChange={(e) => {
                  filter(e.target.value);
                  select([]);
                }}
              >
                <option value="">{t('全部状态', 'All states')}</option>
                {Object.entries(states).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
              <label>
                <input
                  type="checkbox"
                  disabled={!visible.length}
                  checked={!!visible.length && chosen.length === visible.length}
                  onChange={(e) => select(e.target.checked ? visible.map((j) => j.id) : [])}
                />{' '}
                {t('全选当前结果', 'Select all results')} ({chosen.length}/{visible.length})
              </label>
              <button
                type="button"
                className={buttonClass}
                disabled={!chosen.length || !chosen.every((j) => j.retryable)}
                onClick={() => void load('RETRY')}
              >
                {t('立即重试', 'Retry now')}
              </button>
              <button
                type="button"
                className={buttonClass + ' text-red-700'}
                disabled={!chosen.length}
                onClick={() => void load('CANCEL')}
              >
                {t('取消所选任务', 'Cancel selected jobs')}
              </button>
            </div>
            {!visible.length && <p>{t('暂无匹配的活动任务', 'No matching active jobs')}</p>}
            {visible.map((job) => (
              <label key={job.id} className="flex flex-wrap items-center gap-3 border-t py-2">
                <input
                  type="checkbox"
                  checked={selected.includes(job.id)}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...selected, job.id]
                        : selected.filter((id) => id !== job.id),
                    )
                  }
                />
                <span className="min-w-0 flex-1 break-words">{label(job)}</span>
                <span>
                  {job.scheduled ? t('定时', 'Scheduled') : t('手动', 'Manual')} ·{' '}
                  {job.format === 'view' ? t('预览', 'Preview') : job.format.toUpperCase()}
                </span>
                <span>
                  {states[job.state]} · {t('执行次数', 'Attempts')} {job.fence}/3
                </span>
                <time dateTime={job.createdAt}>{new Date(job.createdAt).toLocaleString()}</time>
              </label>
            ))}
          </fieldset>
          <p className="text-xs text-slate-600">
            {t(
              '仅临时故障可立即重试。取消本次任务不会停用订阅。',
              'Only transient failures can retry now. Cancelling a job does not disable its subscription.',
            )}
          </p>
        </>
      )}
    </section>
  );
}
