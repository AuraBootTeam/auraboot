import { calendarPreview } from './calendarPreview';
import '../report-operations.css';
import type { Plan } from './PaperSheet';
import { validWatch } from '../watchCells';
import { PolicyEditor, type Options } from '../DeliveryPolicy';
import { useState } from 'react';
import { Inbox } from 'lucide-react';
import { request } from '../../services/reportDesignerService';
import { buttonClass, inputClass, useLabel } from './GridSetup';

import {
  type Schedule,
  type Delivery,
  type RunAction,
  type RunInput,
  schedules,
  post,
} from './runTasks';

export function useSubscriptionForm() {
  const [channel, sendVia] = useState('INBOX'),
    [department, assign] = useState('');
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
  const [hour, minute] = time.split(':').map(Number);

  return {
    channel,
    sendVia,
    department,
    assign,
    format,
    setFormat,
    time,
    setTime,
    zone,
    setZone,
    workdays,
    weekdays,
    dates,
    exclude,
    upstreams,
    depend,
    backlog,
    catchUp,
    holidays,
    once,
    setOnce,
    hour,
    minute,
  };
}
export function SubscriptionInbox({
  preview,
  form,
  input,
  plans,
  delivery,
  act,
  blocked,
  busy,
}: {
  preview?: Plan;
  form: ReturnType<typeof useSubscriptionForm>;
  input: RunInput;
  plans: Schedule[];
  delivery?: Delivery;
  act: RunAction;
  blocked: boolean;
  busy: boolean;
}) {
  const [policy, change] = useState<Options>({});
  const t = useLabel();
  const {
    channel,
    sendVia,
    department,
    assign,
    format,
    setFormat,
    time,
    setTime,
    zone,
    setZone,
    workdays,
    weekdays,
    dates,
    exclude,
    upstreams,
    depend,
    backlog,
    catchUp,
    holidays,
    once,
    setOnce,
    hour,
    minute,
  } = form;
  const datesPreview = once
    ? []
    : calendarPreview(
        new Date(),
        zone,
        time,
        workdays,
        holidays,
        policy.work?.split(/[,，\s]+/).filter(Boolean) ?? [],
      );
  return (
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
              {t('上游任务全部交付后执行', 'Run after all deliveries')} · {upstreams.length}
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
                  {s.format.toUpperCase()} · {s.zone} · {new Date(s.nextAt!).toLocaleString()} ·{' '}
                  {s.id.slice(0, 8)}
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
        <p data-testid="schedule-summary" className="basis-full">
          {once
            ? t('立即投递一次', 'Deliver once now')
            : (workdays ? t('周一至周五', 'Weekdays') : t('每天', 'Daily')) +
              ' · ' +
              (time || t('请选择时间', 'Choose time')) +
              ' · ' +
              zone}{' '}
          · {format === 'xlsx' ? 'Excel' : 'PDF'} ·{' '}
          {policy.keep
            ? t('清理时保留最近', 'Keep latest') + ' ' + policy.keep
            : t('按到期时间', 'Until expiry')}
        </p>
        {!once && (
          <div
            className="w-full rounded-lg border p-3 text-sm"
            aria-live="polite"
            data-testid="schedule-preview"
          >
            {datesPreview ? (
              <>
                {t('预计执行日', 'Scheduled dates')} ·{' '}
                {datesPreview.join(' / ') || t('一年内无执行日', 'No dates within a year')} · {time}{' '}
                {zone}
                <p>
                  {t(
                    '按日历试算，实际执行受时区切换、前置任务和条件影响',
                    'Calendar only. DST, dependencies and rules can affect dispatch.',
                  )}{' '}
                  · {upstreams.length} {t('个前置任务', 'dependencies')}
                </p>
              </>
            ) : (
              <span role="alert">
                {t(
                  '检查时间、时区、日期格式和冲突日期',
                  'Check time, zone, date format and conflicts',
                )}
              </span>
            )}
          </div>
        )}
        <PolicyEditor preview={preview} value={policy} onChange={change} once={once} />
        <button
          className={buttonClass}
          disabled={blocked || !datesPreview || (!once && !time) || !validWatch(policy, once)}
          onClick={() =>
            act(() =>
              post(schedules, {
                input,
                policy: {
                  keep: policy.keep,
                  rule: policy.rule,
                  cell: policy.cell?.trim(),
                  limit: policy.limit,
                  workdays: once ? [] : policy.work?.split(/[,，\s]+/).filter(Boolean),
                },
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
                      t('确认按原交付键补发一次？', 'Retry once with the same delivery key?'),
                    )
                  )
                    void act(() => post('/api/report-portal/tasks/' + d.job_id + '/retry'), true);
                }}
              >
                {t('按原交付键补发', 'Retry with the same key')}
              </button>
            ) : (
              t(' · 请核查接收端', ' · Check receiver')
            ))}
          {d.state === 'DENIED' && t(' · 请核查订阅和权限', ' · Check subscription and access')}
        </p>
      ))}
      {plans
        .filter((s) => s.nextAt)
        .map((s) => (
          <div key={s.id} className="flex flex-wrap items-center gap-2" data-testid="subscription">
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
              onClick={() => act(() => post(schedules + '/' + s.id + '/pause?paused=' + !s.paused))}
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
  );
}
