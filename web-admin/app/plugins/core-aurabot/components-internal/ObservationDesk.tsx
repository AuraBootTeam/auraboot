import { useEffect, useState, useRef } from 'react';
import { useSmartText } from '~/utils/i18n';
import type { components } from '~/generated/internal-api/schema';
import { AnalysisActionPanel } from './AnalysisActionPanel';

type Entry = components['schemas']['ObservationEntry'];
type Change = components['schemas']['ObservationChange'];
type Feed = components['schemas']['ObservationFeed'];

const control =
  'rounded-md border border-border-subtle bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50 dark:bg-gray-900 dark:text-gray-100';
const primary =
  'rounded-md bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50';
const time = (value?: string) => (value ? new Date(value).toLocaleString() : '—');

class QueryLimited extends Error {}

async function change(payload: Change): Promise<Feed> {
  const response = await fetch('/api/ai/aurabot/observations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (response.status === 429) throw new QueryLimited();
  const body = await response.json();
  if (!response.ok || body.code !== '0' || !Array.isArray(body.data?.entries)) throw new Error();
  return body.data;
}

export function WatchSetup({
  id,
  conditions,
  repair = false,
  deadline = false,
}: {
  id: string;
  conditions: string;
  repair?: boolean;
  deadline?: boolean;
}) {
  const text = useSmartText();
  const t = (zh: string, en: string) => text({ 'zh-CN': zh, 'en-US': en });
  const [minutes, setMinutes] = useState(1440);
  const [checks, setChecks] = useState(30);
  const [state, setState] = useState('closed');
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state === 'edit') form.current?.scrollIntoView?.({ block: 'nearest' });
  }, [state]);
  if (state === 'closed')
    return (
      <button
        type="button"
        className={control + ' ml-2'}
        data-testid="watch-open"
        onClick={() => setState('edit')}
      >
        {t('持续关注', 'Monitor')}
      </button>
    );
  if (state === 'done')
    return (
      <p role="status">
        {t('已启用，只读检查将在后台开始。', 'Read-only monitoring enabled. ')}
        <a className="underline" href="/aurabot/runs">
          {t('查看我的委托', 'View my delegations')}
        </a>
      </p>
    );
  return (
    <div
      ref={form}
      className="border-border-subtle space-y-2 rounded-lg border p-3 text-sm"
      data-testid="watch-setup"
    >
      <strong>
        {deadline
          ? t('持续关注到期事项', 'Monitor deadlines')
          : repair
            ? t('持续关注重复故障', 'Monitor repeat faults')
            : t('持续关注我负责的客户', 'Monitor customers I own')}
      </strong>
      <p className="break-words">{conditions}</p>
      <p>
        {deadline
          ? t(
              '仅核对可见记录，缺失明细会影响余额。最长 30 天，创建内部任务需单独确认。',
              'Visible records only. Missing entries affect balances. Up to 30 days. Task creation requires confirmation.',
            )
          : repair
            ? t(
                '检查我的可见工单。同一设备同类故障至少两单时，提示对符合条件的已修复工单发起复检。只有结果为“通过”才算通过。此后新发现的同类工单需核实是否复发。最长 30 天，创建复检需单独确认。',
                'Check visible jobs for repeated faults on one device. Only an explicit pass verifies inspection. Newly seen jobs need investigation. Runs up to 30 days. Creation requires confirmation.',
              )
            : t(
                '仅检查我负责且当前可见的客户。立即检查，此后按间隔复查，最长 30 天。每轮不调用模型。超过一天仍未解决会在运行日志提醒。创建内部待办需另行确认。',
                'Only visible customers I own. Reminders appear in the run log after a day. Check now and periodically for up to 30 days. No model calls per check. Creating tasks requires separate confirmation.',
              )}
      </p>
      <div className="flex flex-wrap gap-3">
        <label>
          {t('间隔', 'Interval')}{' '}
          <select
            data-testid="watch-interval"
            className={control}
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            <option value={1440}>{t('每天', 'Daily')}</option>
            <option value={120}>{t('每两小时', 'Every two hours')}</option>
            <option value={60}>{t('每小时', 'Hourly')}</option>
            <option value={1}>{t('每分钟', 'Every minute')}</option>
          </select>
        </label>
        <label>
          {t('检查上限', 'Check budget')}{' '}
          <input
            data-testid="watch-budget"
            className={control + ' w-20'}
            type="number"
            min={1}
            max={100}
            value={checks}
            onChange={(e) => setChecks(Number(e.target.value))}
          />
        </label>
      </div>
      <button
        type="button"
        data-testid="watch-start"
        className={primary}
        disabled={state === 'busy' || !Number.isInteger(checks) || checks < 1 || checks > 100}
        onClick={async () => {
          setState('busy');
          try {
            await change({ op: 'start', id, minutes, checks });
            setState('done');
          } catch {
            setState('error');
          }
        }}
      >
        {t('确认启用', 'Enable monitoring')}
      </button>
      <button
        type="button"
        className="ml-3 underline"
        disabled={state === 'busy'}
        onClick={() => setState('closed')}
      >
        {t('取消', 'Cancel')}
      </button>
      {state === 'error' && (
        <p role="alert">
          {t(
            '无法启用。请检查重复委托、业务范围、分析时效及权限。',
            'Check for an existing delegation, invalid scope, expired analysis or missing access.',
          )}
        </p>
      )}
    </div>
  );
}

export function ObservationDesk() {
  const text = useSmartText();
  const t = (zh: string, en: string) => text({ 'zh-CN': zh, 'en-US': en });
  const [entries, setEntries] = useState<Entry[]>([]);
  const [review, setReview] = useState<{ id: string; parent?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<false | true | 'limited'>(false);
  const [showWork, setShowWork] = useState(false);
  useEffect(() => {
    let live = true;
    change({ op: 'list' })
      .then((feed) => {
        if (live) setEntries(feed.entries ?? []);
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, []);
  async function send(op: string, entry?: Entry) {
    setBusy(true);
    setError(false);
    try {
      const feed = await change({ op, id: entry?.id, revision: entry?.revision });
      setEntries(feed.entries ?? []);
      setReview(feed.reviewId ? { id: feed.reviewId, parent: entry?.id } : undefined);
    } catch (cause) {
      setError(cause instanceof QueryLimited ? 'limited' : true);
    } finally {
      setBusy(false);
    }
  }
  const statuses: Record<string, string> = {
    active: t('关注中', 'Watching'),
    paused: t('已暂停', 'Paused'),
    blocked: t('需核对权限或范围', 'Check access or scope'),
    expired: t('已到期', 'Expired'),
    cancelled: t('已停止', 'Stopped'),
    exhausted: t('检查次数已用完', 'Budget exhausted'),
    inspection: t('建议复检', 'Review recommended'),
    recurring: t(
      '复检后新发现同类工单，核实是否复发',
      'New matching job after inspection — verify recurrence',
    ),
    inspectionDue: t('复检未发起，请复核', 'Review not started'),
    reviewDue: t('复检结果逾期', 'Review result overdue'),
    requested: t('已发起，等待复检结果', 'Awaiting inspection'),
    passed: t('复检通过', 'Inspection passed'),
    rejected: t('复检不通过，请返修', 'Inspection failed, repair needed'),
    uncertain: t('复检结果待核实', 'Verify result'),
    overdue: t('已逾期，请核对', 'Overdue'),
    arranged: t('已有任务，等待处理结果', 'Task created, awaiting outcome'),
    fulfilled: t('可见余额已清零', 'Visible balance settled'),
    attention: t('建议跟进', 'Follow up'),
    waiting: t('已有待办，等待有效跟进', 'Task open, awaiting contact'),
    reminder: t('超过一天未解决，请复核', 'Unresolved after a day, review'),
    resolved: t('已核实跟进', 'Contact verified'),
    changed: t('条件已变化，需复核', 'Scope changed, review'),
    ready: t('待核对', 'Review'),
    running: t('待继续', 'Continue'),
    queued: t('后台办理中', 'Processing'),
    finished: t('已办理', 'Processed'),
    partial: t('部分未完成', 'Incomplete'),
  };
  const watches = entries.filter((e) => e.kind === 'watch');
  const work = entries.filter((e) => e.kind === 'work');
  const flagged = watches
    .filter((e) => e.state === 'active')
    .flatMap((e) => e.items ?? [])
    .filter((i) =>
      [
        'overdue',
        'attention',
        'reminder',
        'inspection',
        'recurring',
        'rejected',
        'uncertain',
        'inspectionDue',
        'reviewDue',
      ].includes(i.status ?? ''),
    ).length;
  const badge = (status?: string) =>
    status === 'fulfilled' || status === 'resolved' || status === 'passed'
      ? 'bg-emerald-50 text-emerald-800'
      : status === 'waiting' || status === 'requested'
        ? 'bg-blue-50 text-blue-800'
        : 'bg-amber-50 text-amber-900';

  const button = (op: string, label: string, e?: Entry) => (
    <button
      type="button"
      disabled={busy}
      className={op === 'review' ? primary : control}
      data-testid={'watch-' + op}
      onClick={() => send(op, e)}
    >
      {label}
    </button>
  );
  return (
    <section
      data-testid="watch-desk"
      className="border-border-subtle text-text-primary mb-5 space-y-3 rounded-xl border p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">
          {t('持续关注与后台办理', 'Monitoring and background work')}
          {!showWork && flagged > 0 && (
            <span className="ml-3 rounded-md bg-amber-50 px-2 py-1 text-sm text-amber-900">
              {flagged} {t('项需关注', 'to review')}
            </span>
          )}
        </h2>
        <div className="flex gap-2">
          <button
            type="button"
            className={control}
            data-testid="watch-work"
            onClick={() => {
              setShowWork(!showWork);
              setReview(undefined);
            }}
          >
            {showWork ? t('我的委托', 'My delegations') : t('办理记录', 'Work receipts')}
          </button>
          {button('list', t('刷新', 'Refresh'))}
        </div>
      </div>
      {error && (
        <p role="alert">
          {error === 'limited'
            ? t('查询频率已达上限，请一分钟后重试。', 'Query limit reached. Retry in one minute.')
            : t('操作未核实，请刷新并核对权限和范围。', 'Refresh and check scope and permissions.')}
        </p>
      )}
      {!showWork && !watches.length && (
        <p>
          {t(
            '查询缺少跟进的客户或已修复的维修工单，展开分析依据即可设置持续关注。',
            'Ask about repaired jobs or customers without recent contact and expand the result to enable monitoring.',
          )}
        </p>
      )}
      {showWork && !work.length && <p>{t('暂无办理记录', 'No work receipts')}</p>}
      <div className="max-h-[65vh] space-y-3 overflow-y-auto">
        {(showWork ? work : watches).map((e) => (
          <article
            key={e.id}
            data-testid={'observation-' + e.kind}
            className="border-border-subtle space-y-2 rounded-lg border p-3"
          >
            <div className="flex flex-wrap justify-between gap-2">
              <strong>
                {statuses[e.state ?? '']} {e.kind === 'work' && e.checked && time(e.checked)}
              </strong>
              {e.kind === 'watch' && e.due && (
                <span>
                  {t('剩余检查', 'Checks left')} {e.remaining} · {t('下次', 'Next')} {time(e.due)}
                </span>
              )}
            </div>
            {e.kind === 'watch' ? (
              <>
                <p className="break-words">{e.conditions}</p>
                <p className="text-text-secondary text-xs">
                  {t('上次检查', 'Last check')} {time(e.checked)} · {t('到期', 'Expires')}{' '}
                  {time(e.expires)}
                </p>
                {!e.items?.length && e.state === 'active' && (
                  <p>
                    {e.checked
                      ? t('当前无可见事项', 'No visible cases')
                      : t('等待首次检查', 'Waiting for first check')}
                  </p>
                )}
                {e.items?.map((item, i) => (
                  <div
                    key={i}
                    data-testid="watch-case"
                    className="border-border-subtle flex flex-wrap justify-between gap-2 border-t py-2"
                  >
                    <div>
                      <strong className="font-medium">{item.label}</strong>
                      {!!item.since && (
                        <span className="text-text-secondary ml-2 text-xs">
                          {t('发现于', 'Found')} {time(new Date(item.since * 1000).toISOString())}
                        </span>
                      )}
                    </div>
                    <span
                      className={'rounded px-2 py-0.5 text-xs font-medium ' + badge(item.status)}
                    >
                      {statuses[item.status ?? '']}
                      {!!item.reminders && ' · ' + item.reminders}
                    </span>
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  {['active', 'exhausted'].includes(e.state ?? '') &&
                    e.items?.some((i) =>
                      [
                        'overdue',
                        'attention',
                        'waiting',
                        'reminder',
                        'inspection',
                        'recurring',
                        'inspectionDue',
                      ].includes(i.status ?? ''),
                    ) &&
                    button(
                      'review',
                      e.items?.some((i) =>
                        ['inspection', 'recurring', 'inspectionDue'].includes(i.status ?? ''),
                      )
                        ? t('核对复检工单', 'Review jobs')
                        : e.items?.some((i) => i.status === 'overdue')
                          ? t('核对到期事项', 'Review overdue items')
                          : t('核对跟进名单', 'Review follow-ups'),
                      e,
                    )}
                  {e.state === 'active' && (
                    <>
                      {button('check', t('立即复查', 'Check now'), e)}
                      {button('pause', t('暂停关注', 'Pause'), e)}
                    </>
                  )}
                  {['paused', 'blocked'].includes(e.state ?? '') &&
                    button('resume', t('重新启用', 'Resume'), e)}
                  {!['cancelled', 'expired'].includes(e.state ?? '') &&
                    button('stop', t('撤销委托', 'Revoke'), e)}
                </div>
                {review?.parent === e.id && review && (
                  <AnalysisActionPanel key={review.id} id={review.id} />
                )}
              </>
            ) : (
              e.id && (
                <>
                  {e.parent && (
                    <p className="text-text-secondary text-xs">
                      {watches.find((w) => w.id === e.parent)?.conditions ||
                        t('来自持续关注', 'From monitoring')}
                    </p>
                  )}
                  <AnalysisActionPanel id={e.id} />
                </>
              )
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
