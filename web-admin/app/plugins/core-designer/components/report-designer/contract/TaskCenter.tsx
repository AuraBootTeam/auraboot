import { useEffect, useState } from 'react';
import { usePermission } from '~/contexts/AuthContext';
import { entryUrl, type EntryLink } from './grid/entry';
import { request } from '../services/reportDesignerService';
import { useLabel, inputClass, buttonClass } from './grid/GridSetup';

type Activity = {
  pid: string;
  title: string;
  revision: number;
  format: string;
  state: string;
  createdAt: string;
  nextAt?: string;
};
type EntryActivity = EntryLink & {
  pid: string;
  title: string;
  entryRevision: number;
  state: string;
  locked: boolean;
  due?: string;
  reminders: number;
  updated: string;
};
type Result = { items: (Activity | EntryActivity)[]; more: boolean };
export function TaskCenter({
  initiallyOpen = false,
  initialKind,
}: {
  initiallyOpen?: boolean;
  initialKind?: string | null;
}) {
  const t = useLabel();
  const submit = usePermission('report.fill.submit'),
    review = usePermission('report.fill.review');
  const files = usePermission('report.export.execute'),
    schedules = usePermission('report.schedule.manage');
  const [open, setOpen] = useState(initiallyOpen),
    [kind, choose] = useState(
      (initialKind === 'mine' && submit) ||
        (initialKind === 'review' && review) ||
        (initialKind === 'exports' && files)
        ? initialKind
        : 'runs',
    ),
    [query, search] = useState(''),
    [offset, jump] = useState(0),
    [nonce, reload] = useState(0);
  const [result, show] = useState<Result>(),
    [failed, fail] = useState(false);
  const entries = kind === 'mine' || kind === 'review';
  const allowed =
    kind === 'runs' ||
    (kind === 'mine' && submit) ||
    (kind === 'review' && review) ||
    (files && (kind === 'exports' || (kind === 'subscriptions' && schedules)));
  useEffect(() => {
    show(undefined);
    fail(false);
    if (!open || !allowed) return;
    let live = true;
    const timer = window.setTimeout(() => {
      const filters = new URLSearchParams({ kind, query, offset: String(offset) });
      request<Result>('/api/report-portal/' + (entries ? 'entries' : 'tasks') + '?' + filters).then(
        (data) => {
          if (live) show(data);
        },
        () => {
          if (live) fail(true);
        },
      );
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, allowed, entries, kind, query, offset, nonce]);
  const labels: Record<string, string> = {
    NEW: t('待填报', 'Not started'),
    DRAFT: t('草稿', 'Draft'),
    PENDING: t('待复核', 'Pending review'),
    REJECTED: t('已驳回', 'Rejected'),
    APPROVED: t('待入账', 'Approved'),
    POSTED: t('已入账', 'Posted'),
    QUEUED: t('排队中', 'Queued'),
    RUNNING: t('执行中', 'Running'),
    WAIT_RETRY: t('等待重试', 'Retry pending'),
    FAILED: t('失败', 'Failed'),
    SUCCEEDED: t('已完成', 'Completed'),
    CANCELLED: t('已取消', 'Cancelled'),
    EXPIRED: t('已失效', 'Expired'),
    PAUSED: t('已暂停', 'Paused'),
    SCHEDULED: t('已安排', 'Scheduled'),
  };
  return (
    <details
      data-testid="report-task-center"
      open={open}
      className="rounded-xl border bg-white px-5 py-3 text-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        {t('我的报表任务', 'My report tasks')}
      </summary>
      {open && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            <select
              className={inputClass}
              value={kind}
              aria-label={t('任务分类', 'Task category')}
              onChange={(e) => {
                choose(e.target.value);
                jump(0);
              }}
            >
              <option value="runs">{t('运行记录', 'Run history')}</option>
              {submit && <option value="mine">{t('我的填报', 'My entries')}</option>}
              {review && <option value="review">{t('待复核填报', 'Pending reviews')}</option>}
              {files && <option value="exports">{t('导出文件', 'Exports')}</option>}
              {files && schedules && (
                <option value="subscriptions">{t('定时订阅', 'Schedules')}</option>
              )}
            </select>
            <input
              type="search"
              maxLength={120}
              className={inputClass}
              placeholder={t('按报表名称查找', 'Find by report title')}
              aria-label={t('查找报表任务', 'Find report tasks')}
              value={query}
              onChange={(e) => {
                search(e.target.value);
                jump(0);
              }}
            />
            <button className={buttonClass} onClick={() => reload((n) => n + 1)}>
              {t('刷新任务', 'Refresh tasks')}
            </button>
          </div>
          {failed || !allowed ? (
            <p role="alert">
              {t('无法读取任务，请刷新或检查访问权限。', 'Check permissions or refresh tasks.')}
            </p>
          ) : !result ? (
            <p role="status">{t('读取中…', 'Loading…')}</p>
          ) : (
            <>
              {!result.items.length && (
                <p role="status">
                  {result.more
                    ? t(
                        '本页暂无可见任务，请查看下一页。',
                        'No visible tasks on this page. Try the next page.',
                      )
                    : t('当前没有匹配的任务', 'No matching tasks')}
                </p>
              )}
              <ul className="divide-y">
                {result.items.map((r, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-2 py-2">
                    <a
                      href={
                        'period' in r
                          ? entryUrl(r.pid, r)
                          : '/reports/view/' + encodeURIComponent(r.pid) + '?jobs=1'
                      }
                      className="min-w-36 flex-1 font-medium break-words text-blue-700 hover:underline"
                    >
                      {r.title}
                    </a>
                    {'period' in r ? (
                      <>
                        <span>
                          {r.period} · {t('填报', 'Entry')} v{r.entryRevision}
                        </span>
                        {r.locked && <span>{t('已锁定', 'Locked')}</span>}
                        {r.due && (
                          <span>
                            {t('截止', 'Due')} {r.due}
                          </span>
                        )}
                        {r.reminders > 0 && (
                          <span>
                            {t('催报', 'Reminders')} {r.reminders}
                          </span>
                        )}
                      </>
                    ) : (
                      <span>
                        v{r.revision} ·{' '}
                        {r.format === 'view' ? t('预览', 'Preview') : r.format.toUpperCase()}
                      </span>
                    )}
                    <span className="rounded bg-slate-100 px-2 py-1">
                      {labels[r.state] ?? t('状态未知', 'Unknown')}
                    </span>
                    {'period' in r ? (
                      <time className="text-slate-600" dateTime={r.updated}>
                        {t('更新于 ', 'Updated ')}
                        {new Date(r.updated).toLocaleString()}
                      </time>
                    ) : (
                      <time className="text-slate-600" dateTime={r.nextAt ?? r.createdAt}>
                        {r.nextAt ? t('下次运行 ', 'Next ') : t('创建于 ', 'Created ')}
                        {new Date(r.nextAt ?? r.createdAt).toLocaleString()}
                      </time>
                    )}
                  </li>
                ))}
              </ul>
              {(offset > 0 || result.more) && (
                <div className="flex items-center gap-3">
                  <button
                    className={buttonClass}
                    disabled={!offset}
                    onClick={() => jump(offset - 20)}
                  >
                    {t('上一页', 'Previous page')}
                  </button>
                  <span>{offset / 20 + 1}</span>
                  <button
                    className={buttonClass}
                    disabled={!result.more}
                    onClick={() => jump(offset + 20)}
                  >
                    {t('下一页', 'Next page')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}
