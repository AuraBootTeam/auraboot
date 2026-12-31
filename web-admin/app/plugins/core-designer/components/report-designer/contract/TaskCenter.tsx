import './report-operations.css';
import { Signal } from './DeliveryPolicy';
import { useEffect, useState } from 'react';
import { usePermission } from '~/contexts/AuthContext';
import { entryUrl, type EntryLink } from './grid/entry';
import { request } from '../services/reportDesignerService';
import { useLabel, inputClass, buttonClass } from './grid/GridSetup';

import { Expiry } from './Expiry';
type Activity = {
  expiresAt?: string;
  pid: string;
  title: string;
  revision: number;
  format: string;
  state: string;
  createdAt: string;
  nextAt?: string;
  delivery?: {
    job: string;
    channel: string;
    attempts: number;
    reason?: string;
    receipt?: string;
    opened?: string;
    watched?: boolean;
    retryable: boolean;
  };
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
      (files &&
        schedules &&
        (initialKind === 'failures' ||
          initialKind === 'deliveries' ||
          initialKind === 'subscriptions')) ||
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
    (files &&
      (kind === 'exports' ||
        (schedules && ['subscriptions', 'deliveries', 'failures'].includes(kind))));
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
  const [busy, wait] = useState(false),
    [message, notify] = useState('');
  async function retry(job: string) {
    wait(true);
    notify('');
    try {
      await request('/api/report-portal/tasks/' + job + '/retry', { method: 'POST' });
      notify(t('已提交重试，刷新可查看交付回执。', 'Retry queued. Refresh for the receipt.'));
      choose('deliveries');
      jump(0);
      reload((n) => n + 1);
    } catch {
      notify(
        t(
          '重试未确认，请刷新并检查任务状态与权限。',
          'Retry unconfirmed. Refresh and check access.',
        ),
      );
    } finally {
      wait(false);
    }
  }
  const shortcuts = [
    ...(submit ? [['mine', t('填报', 'Entries')]] : []),
    ...(review ? [['review', t('复核', 'Reviews')]] : []),
    ...(files && schedules
      ? [
          ['subscriptions', t('订阅', 'Schedules')],
          ['failures', t('失败处理', 'Failures')],
        ]
      : []),
  ];
  function switchKind(value: string) {
    choose(value);
    jump(0);
    notify('');
  }
  const labels: Record<string, string> = {
    DENIED: t('权限或渠道受限', 'Access denied'),
    SENDING: t('发送中', 'Sending'),
    RETRY: t('等待重发', 'Retry pending'),
    ACCEPTED: t('渠道已接收', 'Accepted'),
    TRANSIENT: t('临时故障，自动重试已用尽', 'Transient error, automatic attempts exhausted'),
    CHANNEL: t('渠道投递失败', 'Channel delivery failed'),
    DEADLINE: t('处理超时', 'Deadline exceeded'),
    EXECUTION: t('执行失败，请检查数据源和权限', 'Execution failed. Check data and access.'),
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
          <div className="task-filters flex flex-wrap gap-2">
            <div className="task-switch">
              {shortcuts.map(([key, name]) => (
                <button
                  type="button"
                  disabled={busy}
                  key={key}
                  aria-pressed={kind === key}
                  onClick={() => switchKind(key)}
                >
                  {name}
                </button>
              ))}
            </div>
            <select
              className={inputClass}
              value={kind}
              aria-label={t('任务分类', 'Task category')}
              onChange={(e) => {
                switchKind(e.target.value);
              }}
            >
              <option value="runs">{t('运行记录', 'Run history')}</option>
              {submit && <option value="mine">{t('我的填报', 'My entries')}</option>}
              {review && <option value="review">{t('待复核填报', 'Pending reviews')}</option>}
              {files && <option value="exports">{t('导出文件', 'Exports')}</option>}
              {files && schedules && (
                <>
                  <option value="failures">{t('订阅失败', 'Failed deliveries')}</option>
                  <option value="deliveries">{t('订阅交付记录', 'Delivery history')}</option>
                  <option value="subscriptions">{t('定时订阅', 'Schedules')}</option>
                </>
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
            {query && (
              <button
                type="button"
                className={buttonClass}
                onClick={() => {
                  search('');
                  jump(0);
                }}
              >
                {t('清空搜索', 'Clear search')}
              </button>
            )}
            <button className={buttonClass} onClick={() => reload((n) => n + 1)}>
              {t('刷新任务', 'Refresh tasks')}
            </button>
          </div>
          {message && <p role="status">{message}</p>}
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
              {!!result.items.length && (
                <p className="task-summary">
                  {t('本页', 'This page')} · {result.items.length} {t('项', 'items')}{' '}
                  {result.more && t(' · 下页还有记录', ' · More pages')}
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
                    <span data-task-state={r.state} className="rounded bg-slate-100 px-2 py-1">
                      {'expiresAt' in r &&
                      r.expiresAt &&
                      r.state === 'EXPIRED' &&
                      Date.parse(r.expiresAt) > Date.now()
                        ? t('授权已失效', 'Access revoked')
                        : (labels[r.state] ?? t('状态未知', 'Unknown'))}
                    </span>
                    {'period' in r ? (
                      <time className="text-slate-600" dateTime={r.updated}>
                        {t('更新于 ', 'Updated ')}
                        {new Date(r.updated).toLocaleString()}
                      </time>
                    ) : (
                      <time className="text-slate-600" dateTime={r.nextAt ?? r.createdAt}>
                        {r.delivery
                          ? t('计划时间 ', 'Scheduled ')
                          : r.nextAt
                            ? t('下次运行 ', 'Next ')
                            : t('创建于 ', 'Created ')}
                        {new Date(r.nextAt ?? r.createdAt).toLocaleString()}
                      </time>
                    )}
                    {'expiresAt' in r &&
                      r.expiresAt &&
                      (r.state !== 'EXPIRED' || Date.parse(r.expiresAt) <= Date.now()) && (
                        <Expiry value={r.expiresAt} />
                      )}
                    {'delivery' in r && r.delivery && (
                      <div
                        className="flex w-full flex-wrap items-center gap-2 text-xs text-slate-700"
                        data-job={r.delivery.job}
                      >
                        <span>
                          {r.delivery.channel === 'INBOX' ? t('站内', 'Inbox') : r.delivery.channel}{' '}
                          · {t('尝试次数', 'Attempts')} {r.delivery.attempts}
                        </span>
                        {r.delivery.reason && (
                          <span className="text-amber-800">{labels[r.delivery.reason]}</span>
                        )}
                        {r.delivery.watched && <Signal key={r.delivery.job} job={r.delivery.job} />}
                        {r.delivery.receipt && (
                          <span>
                            {r.delivery.opened
                              ? t('已打开', 'Opened') +
                                ' ' +
                                new Date(r.delivery.opened).toLocaleString()
                              : t('未打开', 'Unopened')}
                          </span>
                        )}
                        {r.delivery.receipt && (
                          <span className="break-all" data-testid="delivery-receipt">
                            {t('交付回执', 'Delivery receipt')} ·{' '}
                            {r.delivery.opened
                              ? t('已接收并打开', 'Received and opened')
                              : t('已接收，未确认阅读', 'Received, reading unconfirmed')}{' '}
                            · {new Date(r.delivery.receipt).toLocaleString()} · {r.delivery.job}
                          </span>
                        )}
                        {r.delivery.retryable && (
                          <button
                            disabled={busy}
                            className={buttonClass}
                            onClick={() => void retry(r.delivery!.job)}
                          >
                            {t('重试本次交付', 'Retry delivery')}
                          </button>
                        )}
                      </div>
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
