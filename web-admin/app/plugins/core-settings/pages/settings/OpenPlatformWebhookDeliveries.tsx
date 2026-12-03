import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { copyOperationsLink, operationsHref, useOperationsText } from './open-platform-text';
import { useDateFormat } from '~/hooks/useFormatters';
import ConfirmDialog from '~/ui/ConfirmDialog';
import { HttpMessageDetails, storedHttpBody } from '~/ui/smart/diagnostics/HttpMessageDetails';
import { openPlatformApiFetch as api } from './open-platform-api';

const control = 'rounded-control border-border-strong bg-panel h-9 max-w-full border px-3 text-sm disabled:opacity-50';
const primary = 'rounded-control bg-accent h-9 px-3 text-sm font-medium text-white disabled:opacity-50';
const pageSize = 25;
const maxOffset = 10000;

interface Delivery {
  pid: string;
  subscriptionPid: string;
  subscriptionName?: string;
  eventId?: string;
  requestId?: string;
  status: string;
  retryCount: number;
  maxRetries: number;
  responseStatus?: number;
  failureReason?: string;
  nextRetryAt?: string;
  lastAttemptAt?: string;
  deliveredAt?: string;
  replayCount: number;
  lastReplayedAt?: string;
  createdAt: string;
  replayable: boolean;
  testDelivery: boolean;
}
interface Attempt {
  startedAt: string;
  completedAt: string;
  outcome: 'delivered' | 'failed' | 'blocked';
  responseStatus?: number;
  replayNumber: number;
}
interface Subscription {
  pid: string;
  name: string;
  eventType: string;
  eventVersion: number;
  compatible: boolean;
  rotationStatus: string;
  rotationDueAt?: string;
  enabled: boolean;
  canTest: boolean;
  maxRetries?: number;
  timeoutMs?: number;
}
interface Counts { attention: number; deadLetters: number; waiting: number; delivered: number }
interface Messages { requestBody?: string; responseBody?: string }
type Filter = Record<'lookup' | 'query' | 'status' | 'range' | 'from' | 'to' | 'subscriptionPid', string>;
const defaultFilter: Filter = { lookup: 'keyword', query: '', status: '', range: '24', from: '', to: '', subscriptionPid: '' };
const lookups = ['keyword', 'eventId', 'requestId', 'deliveryPid'] as const;
const dateOptions = { dateStyle: 'short', timeStyle: 'medium' } as const;

function statusLabels(text: ReturnType<typeof useOperationsText>) {
  return {
    attention: text('待处理', 'Needs attention'), retrying: text('待重试', 'Waiting to retry'), pending: text('待投递', 'Pending'),
    processing: text('投递中', 'Sending'), success: text('已送达', 'Delivered'),
    dead_letter: text('死信', 'Dead letter'), failed: text('失败', 'Failed'),
  };
}

export default function OpenPlatformWebhookDeliveries({ installationPid, canManage, active }: {
  installationPid: string; canManage: boolean; active: boolean;
}) {
  const text = useOperationsText();
  const { formatDate } = useDateFormat();
  const labels = statusLabels(text);
  const [params] = useSearchParams();
  const initialLookup = lookups.find(key => params.has(key)) ?? 'keyword';
  const [filter, setFilter] = useState<Filter>({
    ...defaultFilter, lookup: initialLookup, query: params.get(initialLookup) ?? '',
    range: params.has(initialLookup) ? '' : '24', subscriptionPid: params.get('subscriptionPid') ?? '',
  });
  const [selected, setSelected] = useState<string | null>(params.get('deliveryPid'));
  const [offset, setOffset] = useState(0);
  const [section, setSection] = useState<'deliveries' | 'subscriptions'>(params.get('section') === 'subscriptions' ? 'subscriptions' : 'deliveries');
  const [refresh, setRefresh] = useState(0);
  const [range, setRange] = useState(filter.range);
  const [formError, setFormError] = useState(false);
  const [selection, setSelection] = useState<Subscription | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<'queued' | 'failed'>();
  const [aux, setAux] = useState<{ subscriptions: Subscription[]; counts: Counts } | null>();
  const [result, setResult] = useState<{ key: string; rows?: Delivery[] }>();
  const base = `/api/open-platform/installations/${installationPid}`;
  const query = new URLSearchParams({ offset: String(offset), limit: String(pageSize + 1) });
  if (filter.query) query.set(filter.lookup, filter.query);
  if (filter.status) query.set('status', filter.status);
  if (filter.subscriptionPid) query.set('subscriptionPid', filter.subscriptionPid);
  const queryString = query.toString();
  const resultKey = `${refresh}:${queryString}:${filter.range}:${filter.from}:${filter.to}`;

  useEffect(() => {
    const abort = new AbortController();
    void Promise.all([
      api<Subscription[]>(`${base}/webhook-health`, { signal: abort.signal }),
      api<Counts>(`${base}/webhook-deliveries/overview`, { signal: abort.signal }),
    ]).then(([subscriptions, counts]) => {
      if (!abort.signal.aborted) setAux({ subscriptions, counts });
    }).catch(() => { if (!abort.signal.aborted) setAux(null); });
    return () => abort.abort();
  }, [base, refresh]);

  useEffect(() => {
    const abort = new AbortController();
    const search = new URLSearchParams(queryString);
    if (filter.range === 'custom') {
      const from = new Date(`${filter.from}T00:00:00`);
      const until = new Date(`${filter.to}T00:00:00`);
      until.setDate(until.getDate() + 1);
      search.set('since', from.toISOString());
      search.set('until', until.toISOString());
    } else if (filter.range) {
      search.set('since', new Date(Date.now() - Number(filter.range) * 3600000).toISOString());
    }
    void api<Delivery[]>(`${base}/webhook-deliveries?${search}`, { signal: abort.signal })
      .then(rows => { if (!abort.signal.aborted) setResult({ key: resultKey, rows }); })
      .catch(() => { if (!abort.signal.aborted) setResult({ key: resultKey }); });
    return () => abort.abort();
  }, [base, filter, queryString, resultKey]);

  const current = result?.key === resultKey ? result : undefined;
  const rows = current?.rows?.slice(0, pageSize);
  const nextPage = (current?.rows?.length ?? 0) > pageSize && offset < maxOffset;
  const refreshList = useCallback(() => setRefresh(value => value + 1), []);
  const onDeliveryChange = useCallback(() => {
    setNotice(current => current === 'queued' ? undefined : current);
    refreshList();
  }, [refreshList]);
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const next = { ...defaultFilter, ...Object.fromEntries(values) } as Filter;
    next.range = range;
    next.query = next.query.trim();
    if (range === 'custom' && (!next.from || !next.to || next.from > next.to)) {
      setFormError(true);
      return;
    }
    setFormError(false);
    setFilter(next);
    setSelected(null);
    setOffset(0);
    refreshList();
  }
  async function sendTest() {
    if (!selection || !canManage || busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const receipt = await api<{ deliveryLogPid: string }>(`${base}/webhook-subscriptions/${selection.pid}/test`, { method: 'POST' });
      setSelection(null);
      setSection('deliveries');
      setFilter({ ...defaultFilter, lookup: 'deliveryPid', query: receipt.deliveryLogPid, range: '' });
      setRange('');
      setOffset(0);
      setSelected(receipt.deliveryLogPid);
      setNotice('queued');
      refreshList();
    } catch {
      setNotice('failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section data-testid="open-platform-operations-panel" aria-busy={!current && section === 'deliveries'} className="min-w-0 space-y-4">
      <nav aria-label={text('Webhook 页面', 'Webhook pages')} className="border-border flex items-center gap-5 border-b">
        {([['deliveries', text('投递记录', 'Delivery records')], ['subscriptions', text('订阅配置', 'Subscriptions')]] as const).map(([key, label]) => (
          <button key={key} type="button" aria-current={section === key ? 'page' : undefined}
            className={`border-b-2 px-1 pb-2 text-sm ${section === key ? 'border-accent text-accent font-medium' : 'border-transparent'}`}
            onClick={() => setSection(key)}>{label}</button>
        ))}
        <button type="button" className="text-accent ms-auto pb-2 text-sm" onClick={refreshList}>{text('刷新', 'Refresh')}</button>
      </nav>
      {notice && !selection && <p role={notice === 'failed' ? 'alert' : 'status'} className="text-text-2 text-sm">
        {notice === 'queued' ? text('测试投递已排队，可在详情追踪。', 'Test queued. Follow its status in the details.')
          : text('无法发送测试，请检查订阅及权限。', 'Test could not be queued. Check the subscription and access.')}
      </p>}
      {section === 'subscriptions' ? (
        <div className="rounded-card border-border bg-panel divide-border divide-y border">
          {!aux ? <p className="p-4 text-sm">{aux === null ? text('无法加载订阅，请刷新。', 'Unable to load subscriptions. Refresh to retry.') : text('正在加载…', 'Loading…')}</p>
            : aux.subscriptions.length === 0 ? <p className="p-4 text-sm">{text('当前环境暂无订阅', 'No subscriptions for this environment')}</p>
              : aux.subscriptions.map(subscription => (
                <article key={subscription.pid} className="flex flex-wrap items-start justify-between gap-3 p-4">
                  <div className="min-w-0 space-y-1">
                    <h2 className="font-semibold">{subscription.name}</h2>
                    <p className="text-text-2 break-all text-sm">{subscription.eventType} · v{subscription.eventVersion}</p>
                    <p className="text-text-2 text-xs">
                      {subscription.enabled ? text('已启用', 'Enabled') : text('已停用', 'Disabled')} · {subscription.compatible ? text('事件版本兼容', 'Event version compatible') : text('事件版本不兼容', 'Incompatible event version')} · {rotationLabel(subscription.rotationStatus, text)}
                      {subscription.rotationDueAt && ` · ${formatDate(subscription.rotationDueAt)}`}
                    </p>
                    {subscription.maxRetries != null && <p className="text-text-2 text-xs">{text('重试上限', 'Retry limit')} {subscription.maxRetries} · {text('超时', 'Timeout')} {subscription.timeoutMs ?? '—'} ms</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className={control} onClick={() => {
                      setFilter({ ...defaultFilter, subscriptionPid: subscription.pid });
                      setRange('24'); setOffset(0); setSelected(null); setSection('deliveries');
                    }}>{text('查看投递', 'View deliveries')}</button>
                    <Link to={`/p/webhook/view/${encodeURIComponent(subscription.pid)}`} className="text-accent px-2 text-sm">{text('订阅详情', 'Subscription details')}</Link>
                    {canManage && active && subscription.enabled && subscription.canTest && (
                      <button type="button" className={primary} onClick={() => { setNotice(undefined); setSelection(subscription); }}>{text('发送测试', 'Send test')}</button>
                    )}
                  </div>
                </article>
              ))}
        </div>
      ) : (
        <>
          {aux && <div className="rounded-card border-border bg-panel grid grid-cols-2 border sm:grid-cols-4">
            {([
              ['attention', text('待处理', 'Needs attention'), aux.counts.attention],
              ['dead_letter', text('死信', 'Dead letter'), aux.counts.deadLetters],
              ['retrying', text('待重试', 'Waiting to retry'), aux.counts.waiting],
              ['success', text('已送达', 'Delivered'), aux.counts.delivered],
            ] as const).map(([status, label, count]) => (
              <button key={status} type="button" aria-pressed={filter.status === status}
                className={`border-border border-e p-3 text-left last:border-e-0 ${filter.status === status ? 'bg-hover' : ''}`}
                onClick={() => {
                  setFilter({ ...defaultFilter, status: filter.status === status ? '' : status }); setRange('24');
                  setSelected(null); setOffset(0);
                }}>
                <span className="text-text-2 text-xs">{label} · 24h</span><strong className="block text-xl tabular-nums">{count}</strong>
              </button>
            ))}
          </div>}
          <div className="rounded-card border-border bg-panel min-w-0 border">
            <form key={JSON.stringify(filter)} onSubmit={apply} className="border-border flex flex-wrap gap-2 border-b p-3">
              <select name="lookup" defaultValue={filter.lookup} aria-label={text('查找方式', 'Lookup type')} className={control}>
                <option value="keyword">{text('任一标识', 'Any identifier')}</option>
                <option value="eventId">{text('事件 ID', 'Event ID')}</option>
                <option value="requestId">{text('请求 ID', 'Request ID')}</option>
                <option value="deliveryPid">{text('投递 ID', 'Delivery ID')}</option>
              </select>
              <input name="query" maxLength={200} defaultValue={filter.query} aria-label={text('按事件、请求或投递 ID 搜索', 'Search by event, request or delivery ID')}
                placeholder={text('事件 ID、请求 ID 或投递 ID', 'Event, request or delivery ID')} className={`${control} min-w-44 flex-1`} />
              <select name="status" defaultValue={filter.status} aria-label={text('投递状态', 'Delivery status')} className={control}>
                <option value="">{text('全部状态', 'All statuses')}</option>
                {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <select name="subscriptionPid" defaultValue={filter.subscriptionPid} aria-label={text('订阅', 'Subscription')} className={control}>
                <option value="">{text('全部订阅', 'All subscriptions')}</option>
                {aux?.subscriptions.map(subscription => <option key={subscription.pid} value={subscription.pid}>{subscription.name}</option>)}
              </select>
              <select aria-label={text('时间范围', 'Time range')} value={range} onChange={event => setRange(event.target.value)} className={control}>
                <option value="24">{text('最近 24 小时', 'Last 24 hours')}</option>
                <option value="1">{text('最近 1 小时', 'Last hour')}</option>
                <option value="168">{text('最近 7 天', 'Last 7 days')}</option>
                <option value="">{text('所有已保留记录', 'All retained records')}</option>
                <option value="custom">{text('自定义日期', 'Custom dates')}</option>
              </select>
              {range === 'custom' && <>
                <input type="date" name="from" required defaultValue={filter.from} aria-label={text('开始日期', 'Start date')} className={control} />
                <input type="date" name="to" required defaultValue={filter.to} aria-label={text('结束日期', 'End date')} className={control} />
              </>}
              <button type="submit" className={primary}>{text('查询', 'Search')}</button>
              <button type="button" className={control} onClick={() => {
                setFilter(defaultFilter); setRange('24'); setOffset(0); setSelected(null); setFormError(false);
              }}>{text('重置', 'Reset')}</button>
              {formError && <p role="alert" className="w-full text-sm text-red-600">{text('请选择有效的日期范围。', 'Choose a valid date range.')}</p>}
            </form>
            <div className={selected ? 'grid min-w-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]' : 'min-w-0'}>
              <div className={selected ? 'hidden min-w-0 lg:block' : 'min-w-0'}>
                {!current ? <p role="status" className="p-6 text-sm">{text('正在加载投递…', 'Loading deliveries…')}</p>
                  : !rows ? <div role="alert" className="space-y-2 p-6 text-sm"><p>{text('无法加载投递。', 'Unable to load deliveries.')}</p><button type="button" className={control} onClick={refreshList}>{text('重试', 'Retry')}</button></div>
                    : rows.length === 0 ? <p className="p-6 text-sm">{text('没有符合筛选条件的投递', 'No deliveries match this filter')}</p>
                      : <div className="overflow-x-auto">
                        <table className="w-full min-w-[27rem] text-left text-sm">
                          <thead className="bg-hover text-text-2"><tr>
                            <th scope="col" className="p-3">{text('事件／订阅', 'Event / Subscription')}</th>
                            <th scope="col" className="p-3">{text('状态', 'Status')}</th>
                            <th scope="col" className="p-3">{text('响应', 'Response')}</th>
                            <th scope="col" className="p-3">{text('最近尝试', 'Last attempt')}</th>
                          </tr></thead>
                          <tbody>{rows.map(row => (
                            <tr key={row.pid} className={`border-border border-t ${selected === row.pid ? 'bg-hover' : ''}`}>
                              <td className="p-3"><button type="button" className="text-accent break-all text-left font-medium hover:underline"
                                aria-expanded={selected === row.pid} onClick={() => setSelected(row.pid)}>{row.subscriptionName ?? text('订阅已删除', 'Deleted subscription')}</button>
                                <p className="text-text-2 break-all text-xs">{row.eventId ?? row.pid}{row.testDelivery && ` · ${text('测试', 'Test')}`}</p>
                              </td><td className="p-3 whitespace-nowrap">{statusMark(row, labels)}</td>
                              <td className="p-3 tabular-nums">{row.responseStatus ?? '—'}</td>
                              <td className="p-3">{row.lastAttemptAt ? formatDate(row.lastAttemptAt, dateOptions) : '—'}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      </div>}
                {(offset > 0 || nextPage) && <div className="border-border flex justify-end gap-2 border-t p-3">
                  <button type="button" className={control} disabled={!current || offset === 0}
                    onClick={() => { setOffset(value => value - pageSize); setSelected(null); }}>{text('上一页', 'Previous page')}</button>
                  <button type="button" className={control} disabled={!nextPage}
                    onClick={() => { setOffset(value => value + pageSize); setSelected(null); }}>{text('下一页', 'Next page')}</button>
                </div>}
              </div>
              {selected && <DeliveryDetail key={selected} pid={selected} installationPid={installationPid}
                canManage={canManage} trackQueuedTest={notice === 'queued'} onClose={() => setSelected(null)} onChange={onDeliveryChange} />}
            </div>
          </div>
        </>
      )}
      {selection && <ConfirmDialog open title={text('发送测试投递', 'Send a test delivery')}
        content={<>
          <p>{text(`只向「${selection.name}」发送带测试标记的事件，并使用该订阅的签名配置。`,
            `Send a marked test event only to ${selection.name}, using that subscription’s signing configuration.`)}</p>
          <p className="mt-2 break-all text-xs">{selection.eventType} · v{selection.eventVersion} · <code>X-Webhook-Test: true</code></p>
          {notice === 'failed' && <p role="alert" className="mt-2 text-red-600">{text('无法发送测试，请检查订阅及权限。', 'Test could not be queued. Check the subscription and access.')}</p>}
        </>}
        confirmText={text('发送测试事件', 'Send test event')} onConfirm={() => void sendTest()}
        onCancel={() => setSelection(null)} confirmDisabled={busy} cancelDisabled={busy} />}
    </section>
  );
}

function deliveryLabel(row: Delivery, labels: ReturnType<typeof statusLabels>) {
  const status = row.status === 'pending' && row.retryCount > 0 ? 'retrying' : row.status;
  return labels[status as keyof typeof labels] ?? status;
}

function statusMark(row: Delivery, labels: ReturnType<typeof statusLabels>) {
  const tone = row.status === 'success' ? 'text-green-700 dark:text-green-300'
    : row.status === 'dead_letter' || row.status === 'failed' ? 'text-red-700 dark:text-red-300'
      : row.status === 'pending' ? 'text-amber-700 dark:text-amber-300' : 'text-text-2';
  return <span className={`inline-flex items-center gap-1.5 ${tone}`}>
    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />{deliveryLabel(row, labels)}
  </span>;
}

function rotationLabel(status: string, text: ReturnType<typeof useOperationsText>) {
  return ({
    healthy: text('签名状态正常', 'Signing healthy'), due: text('签名密钥即将轮换', 'Signing rotation due'),
    overdue: text('签名密钥已过轮换期限', 'Signing rotation overdue'), missing: text('未配置签名', 'Signing missing'),
  })[status] ?? text('签名状态未知', 'Signing status unknown');
}

function DeliveryDetail({ pid, installationPid, canManage, trackQueuedTest, onClose, onChange }: {
  pid: string; installationPid: string; canManage: boolean; trackQueuedTest: boolean; onClose: () => void; onChange: () => void;
}) {
  const text = useOperationsText();
  const labels = statusLabels(text);
  const { formatDate } = useDateFormat();
  const base = `/api/open-platform/installations/${installationPid}/webhook-deliveries/${encodeURIComponent(pid)}`;
  const [record, setRecord] = useState<Delivery>();
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [messages, setMessages] = useState<Messages>();
  const [tab, setTab] = useState<'attempts' | 'messages' | 'related'>('attempts');
  const [loadError, setLoadError] = useState(false);
  const [messageError, setMessageError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [messageRetry, setMessageRetry] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [replayError, setReplayError] = useState(false);
  const [copy, setCopy] = useState<'copied' | 'failed'>();
  const isPending = record?.status === 'pending' || record?.status === 'processing';
  const trackInitial = useRef(trackQueuedTest);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let observedPending = refresh > 0 || trackInitial.current;
    const load = async () => {
      try {
        const [delivery, history] = await Promise.all([
          api<Delivery>(base, { signal: abort.signal }), api<Attempt[]>(`${base}/attempts`, { signal: abort.signal }),
        ]);
        if (abort.signal.aborted) return;
        setRecord(delivery); setAttempts(history); setLoadError(false);
        if (['pending', 'processing'].includes(delivery.status)) {
          observedPending = true;
          timer = setTimeout(() => void load(), 2000);
        } else if (observedPending) {
          trackInitial.current = false;
          onChange();
        }
      } catch {
        if (!abort.signal.aborted) setLoadError(true);
      }
    };
    void load();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [base, onChange, refresh]);

  useEffect(() => {
    if (tab !== 'messages' || !canManage) return;
    const abort = new AbortController();
    setMessages(undefined);
    setMessageError(false);
    void api<Messages>(`${base}/messages`, { signal: abort.signal })
      .then(value => { if (!abort.signal.aborted) setMessages(value); })
      .catch(() => { if (!abort.signal.aborted) setMessageError(true); });
    return () => abort.abort();
  }, [base, canManage, messageRetry, record?.lastAttemptAt, record?.status, tab]);

  async function replay() {
    if (busy || !record?.replayable || !canManage) return;
    setBusy(true);
    setReplayError(false);
    try {
      await api(`${base}/replay`, { method: 'POST' });
      setRecord({ ...record, status: 'pending', responseStatus: undefined, failureReason: undefined, replayable: false });
      setConfirm(false);
      setRefresh(value => value + 1);
      onChange();
    } catch {
      setReplayError(true);
    } finally {
      setBusy(false);
    }
  }
  const displayTime = (value?: string) => value ? formatDate(value, dateOptions) : '—';
  return (
    <aside aria-label={text('投递详情', 'Delivery details')} className="border-border min-w-0 space-y-3 p-4 lg:border-s">
      <div className="flex items-start justify-between gap-2">
        <div><h2 className="text-base font-semibold">{record?.subscriptionName ?? text('投递详情', 'Delivery details')}</h2>
          {record && <p className="text-text-2 break-all text-xs">{record.eventId ?? pid}</p>}</div>
        <button type="button" className={control} onClick={onClose}>{text('关闭详情', 'Close details')}</button>
      </div>
      {loadError && <p role="alert" className="text-sm">{text('无法加载投递详情。', 'Unable to load delivery details.')} <button type="button" className="text-accent underline" onClick={() => setRefresh(value => value + 1)}>{text('重试', 'Retry')}</button></p>}
      {!record && !loadError && <p role="status" className="text-text-2 text-sm">{text('正在加载详情…', 'Loading details…')}</p>}
      {record && (
        <>
          <div className="bg-hover rounded-control space-y-1 p-3 text-sm">
            <b>{statusMark(record, labels)}{record.responseStatus ? ` · HTTP ${record.responseStatus}` : ''}</b>
            {record.failureReason && <p className="text-text-2">{record.failureReason === 'authority_revoked'
              ? text('订阅授权已失效，投递被阻断。', 'Subscription authority was revoked. Delivery was blocked.')
              : record.responseStatus ? text('接收端未确认收件。', 'The receiver did not acknowledge delivery.')
                : text('未取得接收端的 HTTP 响应。', 'No HTTP response from the receiver was recorded.')}</p>}
            {isPending && record.nextRetryAt && <p>{text('计划发送时间', 'Scheduled for')} {displayTime(record.nextRetryAt)}</p>}
            {record.status === 'success' && record.deliveredAt && <p>{text('送达时间', 'Delivered at')} {displayTime(record.deliveredAt)}</p>}
          </div>
          <div className="border-border flex flex-wrap gap-3 border-b">
            {([['attempts', text('尝试记录', 'Attempt history')], ['messages', text('请求与响应', 'Request and response')], ['related', text('关联信息', 'Related information')]] as const).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={tab === key} className={`border-b-2 pb-2 text-sm ${tab === key ? 'border-accent text-accent' : 'border-transparent'}`} onClick={() => setTab(key)}>{label}</button>
            ))}
          </div>
          {tab === 'attempts' && (
            <ol className="border-border space-y-3 border-s ps-4 text-sm">
              {attempts.length === 0 && <li className="text-text-2">{text('暂无已记录的尝试。', 'No recorded attempts yet.')}</li>}
              {attempts.map((attempt, index) => <li key={`${attempt.completedAt}/${index}`}>
                <b>{attempt.outcome === 'delivered' ? text('已送达', 'Delivered') : attempt.outcome === 'blocked' ? text('被阻断', 'Blocked') : text('失败', 'Failed')}
                  {attempt.responseStatus ? ` · HTTP ${attempt.responseStatus}` : ''}
                  {attempt.replayNumber > 0 && ` · ${text('重放', 'Replay')} ${attempt.replayNumber}`}</b>
                <p className="text-text-2 text-xs">{displayTime(attempt.startedAt)} · {Math.max(0, Date.parse(attempt.completedAt) - Date.parse(attempt.startedAt))} ms</p>
              </li>)}
            </ol>
          )}
          {tab === 'messages' && (
            !canManage ? <p className="text-text-2 text-sm">{text('报文需要运行维护权限。', 'Messages require runtime management access.')}</p>
            : messageError ? <p role="alert" className="text-sm">{text('无法读取报文。', 'Unable to load messages.')} <button type="button" className="text-accent underline" onClick={() => setMessageRetry(value => value + 1)}>{text('重试', 'Retry')}</button></p>
            : !messages ? <p role="status" className="text-sm">{text('正在读取报文…', 'Loading messages…')}</p>
            : <HttpMessageDetails request={storedHttpBody(messages.requestBody)} response={storedHttpBody(messages.responseBody)} />
          )}
          {tab === 'related' && (
            <div className="space-y-2 text-sm">
              {record.requestId && <p className="break-all">{text('请求 ID', 'Request ID')} <code>{record.requestId}</code> <Link className="text-accent underline"
                to={operationsHref(installationPid, 'calls', { requestId: record.requestId })}>{text('按请求 ID 查看调用', 'Find calls by request ID')}</Link></p>}
              {record.subscriptionPid && <Link className="text-accent underline" to={`/p/webhook/view/${encodeURIComponent(record.subscriptionPid)}`}>{text('订阅详情', 'Subscription details')}</Link>}
            </div>
          )}
          <div className="border-border flex flex-wrap gap-2 border-t pt-3">
            <button type="button" className={control} onClick={() => copyOperationsLink(new URL(operationsHref(installationPid, 'webhooks', { deliveryPid: pid }), window.location.origin).href, setCopy)}>
              {text('复制投递链接', 'Copy delivery link')}
            </button>
            {canManage && record.replayable && <button type="button" className={`${primary} ms-auto`} onClick={() => { setReplayError(false); setConfirm(true); }}>{text('重放投递', 'Replay delivery')}</button>}
          </div>
          {copy && <p role="status" className="text-xs">{copy === 'copied' ? text('已复制', 'Copied') : text('无法复制，请检查剪贴板权限。', 'Unable to copy. Check clipboard permissions.')}</p>}
          {replayError && !confirm && <p role="alert" className="text-sm text-red-600">{text('无法重放，请刷新确认投递状态。', 'Replay failed. Refresh and check the delivery status.')}</p>}
          {confirm && <ConfirmDialog open title={text('重放这次投递？', 'Replay this delivery?')}
            content={<>
              <p>{text('将向原订阅再次发送，保留原事件标识。', 'Resend to the original subscription with the original event identifier.')}</p>
              {replayError && <p role="alert" className="mt-2 text-red-600">{text('无法重放，请刷新确认投递状态。', 'Replay failed. Refresh and check the delivery status.')}</p>}
            </>}
            confirmText={text('确认重放', 'Confirm replay')} onConfirm={() => void replay()}
            onCancel={() => setConfirm(false)} confirmDisabled={busy} cancelDisabled={busy} />}
        </>
      )}
    </aside>
  );
}
