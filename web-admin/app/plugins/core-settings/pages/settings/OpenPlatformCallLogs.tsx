import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { copyOperationsLink, operationsHref, useAuditText, useOperationsText } from './open-platform-text';
import { useDateFormat } from '~/hooks/useFormatters';
import { CallAuditMessageDetails } from './CallAuditMessageDetails';
import { openPlatformApiFetch } from './open-platform-api';

interface CallAudit {
  auditPid?: string;
  requestId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  occurredAt: string;
  resource?: string | null;
  operation?: string | null;
  recordPid?: string | null;
  eventId?: string | null;
  idempotentReplay?: boolean | null;
}

const pageSize = 25;
const maxOffset = 10000;
const defaultFilters = { keyword: '', windowHours: '24', statusClass: 'all', method: '', lookup: 'keyword',
  status: '', from: '', to: '', minDurationMs: '', auditPid: '' };
const control = 'rounded-control border-border-strong bg-panel h-9 min-w-0 border px-3 text-sm';

export default function OpenPlatformCallLogs({
  installationPid,
  canReadBodies,
}: {
  installationPid: string;
  canReadBodies: boolean;
}) {
  const text = useAuditText();
  const { formatDate } = useDateFormat();
  const local = useOperationsText();
  const [routeParams] = useSearchParams();
  const [query, setQuery] = useState(() => ({
    ...defaultFilters, keyword: routeParams.get('requestId') ?? '',
    lookup: routeParams.has('requestId') ? 'requestId' : 'keyword',
    auditPid: routeParams.get('auditPid') ?? '',
    windowHours: routeParams.has('auditPid') || routeParams.has('requestId') ? '720' : '24',
  }));
  const [advanced, setAdvanced] = useState(routeParams.has('requestId'));
  const [dateError, setDateError] = useState(false);
  const [formVersion, setFormVersion] = useState(0);
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; records: CallAudit[] | null }>();
  const [selected, setSelected] = useState<string | undefined>(routeParams.get('auditPid') ?? undefined);

  const params = new URLSearchParams({
    windowHours: query.windowHours,
    statusClass: query.statusClass,
    limit: String(pageSize + 1),
    offset: String(offset),
  });
  if (query.keyword) params.set(query.lookup, query.keyword);
  if (query.auditPid) params.set('auditPid', query.auditPid);
  if (query.status) params.set('status', query.status);
  if (query.minDurationMs) params.set('minDurationMs', query.minDurationMs);
  if (query.from && query.to) {
    const from = new Date(`${query.from}T00:00:00`);
    const until = new Date(`${query.to}T00:00:00`);
    until.setDate(until.getDate() + 1);
    params.set('since', from.toISOString());
    params.set('until', until.toISOString());
  }
  if (query.method) params.set('method', query.method);
  const path = `/api/open-platform/installations/${installationPid}/audits?${params}`;
  const resultKey = `${attempt}:${path}`;

  useEffect(() => {
    const controller = new AbortController();
    void openPlatformApiFetch<CallAudit[]>(path, { signal: controller.signal })
      .then(records => {
        if (!controller.signal.aborted) setResult({ key: resultKey, records });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ key: resultKey, records: null });
      });
    return () => controller.abort();
  }, [path, resultKey]);

  const current = result?.key === resultKey ? result : undefined;
  const records = current?.records;
  const rows = records?.slice(0, pageSize) ?? [];
  const hasNext = (records?.length ?? 0) > pageSize && offset < maxOffset;
  const selectedCall = rows.find(call => (call.auditPid ?? `${call.requestId}/${call.occurredAt}`) === selected);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const from = String(data.get('from') ?? '');
    const to = String(data.get('to') ?? '');
    if ((from || to) && (!from || !to || from > to)) {
      setDateError(true);
      return;
    }
    setDateError(false);
    setQuery({
      ...defaultFilters,
      lookup: String(data.get('lookup') ?? 'keyword'),
      status: String(data.get('status') ?? ''),
      from, to, minDurationMs: String(data.get('minDurationMs') ?? ''),
      keyword: String(data.get('keyword') ?? '').trim(),
      windowHours: String(data.get('windowHours')),
      statusClass: String(data.get('statusClass')),
      method: String(data.get('method')),
    });
    setOffset(0);
    setSelected(undefined);
    setAttempt(value => value + 1);
  }

  function reset() {
    setQuery(defaultFilters);
    setDateError(false);
    setFormVersion(value => value + 1);
    setOffset(0);
    setSelected(undefined);
    setAttempt(value => value + 1);
  }

  return (
    <section className="min-w-0 space-y-3" aria-label={text('records', 'Call records')}>
      <form key={formVersion} onSubmit={search} onReset={reset} className="flex flex-wrap items-end gap-2">
        <input name="keyword" defaultValue={query.keyword} maxLength={200} className={`${control} min-w-44 flex-1`}
          aria-label={text('search', 'Search request ID or API path')}
          placeholder={local('请求 ID、事件 ID、回执 ID 或接口路径', 'Request ID, event ID, receipt ID, or API path')} />
        <select name="windowHours" defaultValue={query.windowHours} className={control} aria-label={text('timeRange', 'Time range')}>
          <option value="1">{text('lastHour', 'Last hour')}</option>
          <option value="24">{text('lastDay', 'Last 24 hours')}</option>
          <option value="168">{text('lastWeek', 'Last 7 days')}</option>
          <option value="720">{local('最近 30 天', 'Last 30 days')}</option>
        </select>
        <select name="statusClass" className={control} aria-label={text('statusFilter', 'Call status')}>
          <option value="all">{text('allStatuses', 'All statuses')}</option>
          <option value="error">{text('onlyFailures', 'Failed calls')}</option>
          <option value="success">{text('onlySuccess', 'HTTP 2xx')}</option>
        </select>
        <select name="method" className={control} aria-label={text('method', 'HTTP method')}>
          <option value="">{text('allMethods', 'All methods')}</option>
          {['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map(method => (
            <option key={method}>{method}</option>
          ))}
        </select>
        <button type="submit" className="rounded-control bg-accent h-9 px-4 text-sm font-medium text-white">
          {text('applyFilters', 'Search')}
        </button>
        <button type="reset" className={control}>{text('reset', 'Reset')}</button>
        <button type="button" aria-expanded={advanced} className="text-accent h-9 px-2 text-sm"
          onClick={() => setAdvanced(value => !value)}>{local('更多筛选', 'More filters')}</button>
        <div hidden={!advanced} className="flex w-full flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs">{local('查找方式', 'Lookup type')}
            <select name="lookup" defaultValue={query.lookup} className={control}>
              <option value="keyword">{local('关键词', 'Keyword')}</option>
              <option value="requestId">{local('精确请求 ID', 'Exact request ID')}</option>
              <option value="eventId">{local('精确事件 ID', 'Exact event ID')}</option>
              <option value="recordPid">{local('精确记录／回执 ID', 'Exact record / receipt ID')}</option>
            </select>
          </label>
          <label className="grid gap-1 text-xs">{local('HTTP 状态码', 'HTTP status code')}
            <input name="status" type="number" min="100" max="599" className={`${control} w-28`} />
          </label>
          <label className="grid gap-1 text-xs">{local('开始日期', 'Start date')}<input type="date" name="from" className={control} /></label>
          <label className="grid gap-1 text-xs">{local('结束日期', 'End date')}<input type="date" name="to" className={control} /></label>
          <label className="grid gap-1 text-xs">{local('耗时至少（ms）', 'Minimum duration (ms)')}
            <input name="minDurationMs" type="number" min="0" className={`${control} w-28`} />
          </label>
        </div>
        {dateError && <p role="alert" className="w-full text-sm text-red-600">{local('请选择有效的日期范围。', 'Choose a valid date range.')}</p>}
      </form>
      <div className="rounded-card border-border bg-panel min-w-0 border">
        {!current ? (
          <p className="text-text-3 p-6 text-sm" role="status">{text('loading', 'Loading logs')}</p>
        ) : !records ? (
          <div className="p-6 text-sm" role="alert">
            <p>{text('loadFailed', 'Unable to load logs')}</p>
            <button type="button" className="text-accent mt-2" onClick={() => setAttempt(value => value + 1)}>
              {text('retry', 'Retry')}
            </button>
          </div>
        ) : rows.length === 0 ? (
          <p className="text-text-3 p-6 text-sm">{text('noCalls', 'No matching calls')}</p>
        ) : (
          <div className={selectedCall ? 'grid min-w-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]' : 'min-w-0'}>
            <div className={selectedCall ? 'hidden overflow-x-auto lg:block' : 'overflow-x-auto'}>
            <table className="w-full min-w-[36rem] table-fixed text-left text-sm">
              <thead className="bg-hover text-text-2">
                <tr>
                  <th scope="col" className="w-1/4 px-3 py-2">{text('timeAndId', 'Call time / Request ID')}</th>
                  <th scope="col" className="px-3 py-2">{text('api', 'API')}</th>
                  <th scope="col" className="w-20 px-3 py-2">{text('result', 'Result')}</th>
                  <th scope="col" className="w-24 px-3 py-2 text-end">{text('duration', 'Duration')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(call => {
                  const key = call.auditPid ?? `${call.requestId}/${call.occurredAt}`;
                  const expanded = key === selected;
                  return (
                    <CallRow key={key} call={call}
                      formattedTime={formatDate(call.occurredAt, { dateStyle: 'short', timeStyle: 'medium' })}
                      expanded={expanded} onToggle={() => setSelected(expanded ? undefined : key)} />
                  );
                })}
              </tbody>
            </table>
            </div>
            {selectedCall && <CallDetails key={selected} call={selectedCall} installationPid={installationPid}
              canReadBodies={canReadBodies} onClose={() => setSelected(undefined)} />}
          </div>
        )}
        {(offset > 0 || hasNext) && (
          <div className="border-border flex justify-end gap-2 border-t p-3">
            <button type="button" disabled={!current || offset === 0} className={`${control} disabled:opacity-50`}
              onClick={() => { setSelected(undefined); setOffset(value => value - pageSize); }}>
              {text('previous', 'Previous page')}
            </button>
            <button type="button" disabled={!hasNext} className={`${control} disabled:opacity-50`}
              onClick={() => { setSelected(undefined); setOffset(value => value + pageSize); }}>
              {text('next', 'Next page')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function CallRow({ call, formattedTime, expanded, onToggle }: {
  call: CallAudit;
  formattedTime: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
      <tr className="border-border border-t align-top">
        <td className="px-3 py-2">
          <time dateTime={call.occurredAt}>{formattedTime}</time>
          <code title={call.requestId} className="text-text-3 mt-0.5 block truncate text-xs">{call.requestId}</code>
        </td>
        <td className="px-3 py-2">
          <button type="button" aria-expanded={expanded} onClick={onToggle}
            className="text-accent text-left break-all hover:underline">
            <span className="me-2 font-semibold">{call.method}</span><code>{call.path}</code>
          </button>
        </td>
        <td className={`px-3 py-2 tabular-nums ${call.status >= 400 ? 'text-red-600 dark:text-red-400' : ''}`}>{call.status}</td>
        <td className="px-3 py-2 text-end whitespace-nowrap tabular-nums">{call.durationMs} ms</td>
      </tr>
  );
}

function CallDetails({ call, installationPid, canReadBodies, onClose }: {
  call: CallAudit; installationPid: string; canReadBodies: boolean; onClose: () => void;
}) {
  const text = useAuditText();
  const local = useOperationsText();
  return (
    <aside className="border-border min-w-0 space-y-3 p-4 lg:border-s" aria-label={local('调用详情', 'Call details')}>
      <div className="flex items-start justify-between gap-2">
        <div><h2 className="font-semibold">{local('调用详情', 'Call details')}</h2>
          <code className="text-text-2 break-all text-xs">{call.method} {call.path}</code></div>
        <button type="button" className={control} onClick={onClose}>{local('关闭详情', 'Close details')}</button>
      </div>
      <p className="text-text-2 text-sm">HTTP {call.status} · {call.durationMs} ms</p>
            {call.status === 202 && (
              <p className="text-text-2 mb-3 text-xs">
                {text('acceptedHelp', 'HTTP 202 confirms acceptance only. Check the event result for the final outcome.')}
              </p>
            )}
            <dl className="grid gap-3 text-xs sm:grid-cols-2">
              {[
                [text('requestId', 'Request ID'), call.requestId],
                [text('eventId', 'Event ID'), call.eventId],
                [text('resource', 'Resource'), call.resource],
                [text('operation', 'Operation'), call.operation],
                [text('receiptId', 'Record / receipt ID'), call.recordPid],
                [text('replay', 'Duplicate request'), call.idempotentReplay == null ? undefined
                  : call.idempotentReplay ? text('duplicate', 'Duplicate request') : text('firstRequest', 'First request')],
              ].map(([label, value]) => value && (
                <div key={label}>
                  <dt className="text-text-3">{label}</dt>
                  <dd className="break-all">{value}</dd>
                </div>
              ))}
            </dl>
            {call.auditPid && <CallOutcome call={call} installationPid={installationPid} />}
            {canReadBodies && call.auditPid && (
              <CallAuditMessageDetails installationPid={installationPid} auditPid={call.auditPid} />
            )}
    </aside>
  );
}

function CallOutcome({ call, installationPid }: { call: CallAudit; installationPid: string }) {
  const local = useOperationsText();
  const [result, setResult] = useState<{ receiptState?: string; processingDeliveryState?: string; observedOutcome?: string } | null>();
  const [copy, setCopy] = useState<'copied' | 'failed'>();
  const hasEvent = !!call.eventId && call.path.startsWith('/api/open/v1/event-sources/');
  useEffect(() => {
    if (!hasEvent || !call.auditPid) return;
    const controller = new AbortController();
    void openPlatformApiFetch<{ receiptState?: string; processingDeliveryState?: string; observedOutcome?: string }>(
      `/api/open-platform/installations/${installationPid}/audits/${call.auditPid}/outcome`, { signal: controller.signal },
    ).then(value => { if (!controller.signal.aborted) setResult(value); })
      .catch(() => { if (!controller.signal.aborted) setResult(null); });
    return () => controller.abort();
  }, [call.auditPid, hasEvent, installationPid]);
  const label = result?.observedOutcome && ({
    invalidated: local('已作废', 'Invalidated'),
    state_updated: local('业务状态已更新', 'Business state updated'),
    updated: local('已更新', 'Updated'),
    review_required: local('需要人工复核', 'Manual review required'),
    not_linked: local('未关联到业务记录', 'No linked business record'),
    stale_ignored: local('旧事件已忽略', 'Stale event ignored'),
  } as Record<string, string>)[result.observedOutcome];
  return (
    <>
      {hasEvent && <div className="border-border bg-panel my-3 space-y-1 rounded border p-3 text-xs">
        <h3 className="font-medium">{local('业务处理记录', 'Business processing record')}</h3>
        <p>{result === undefined ? local('正在查询处理记录…', 'Loading processing record…')
          : result === null ? local('暂时无法读取处理记录。', 'Unable to load the processing record.')
            : label ? local(`已查询到业务结果：${label}`, `Observed business outcome: ${label}`)
            : result.receiptState === 'completed' ? local('已记录处理完成，请以业务结果为准。', 'Processing completion was recorded. Check the business outcome.')
              : result.processingDeliveryState === 'failed' ? local('事件处理队列报告失败。', 'The processing queue reports a failure.')
                : result.receiptState === 'accepted' ? local('已接收，尚未记录处理完成。', 'Accepted. Processing completion has not been recorded.')
                  : local('没有已关联的处理记录。', 'No linked processing record.')}</p>
      </div>}
      <div className="my-2 flex flex-wrap items-center gap-2">
        <button type="button" className={control} onClick={() => copyOperationsLink(call.requestId, setCopy)}>{local('复制请求 ID', 'Copy request ID')}</button>
        <button type="button" className={control} onClick={() => copyOperationsLink(new URL(operationsHref(installationPid, 'calls', { auditPid: call.auditPid! }), window.location.origin).href, setCopy)}>
          {local('复制详情链接', 'Copy details link')}</button>
        <Link to={operationsHref(installationPid, 'webhooks', { requestId: call.requestId })} className="text-accent text-sm underline">
          {local('按请求 ID 查看投递', 'Find deliveries by request ID')}</Link>
        {copy && <span role="status" className="text-xs">{copy === 'copied' ? local('已复制', 'Copied') : local('无法复制', 'Unable to copy')}</span>}
      </div>
    </>
  );
}
