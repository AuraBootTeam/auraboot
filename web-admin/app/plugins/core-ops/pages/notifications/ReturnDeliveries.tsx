import { useState } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import { useI18n } from '~/contexts/I18nContext';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';

const endpoint = '/api/admin/reliable-integration/dead-letters';
const eventType = 'inventory.production_material.returned.v1';
type Status = 'open' | 'replayed' | 'quarantined';
type Entry = {
  eventId: string;
  eventType: string;
  subject: string;
  status: Status;
  failedAt: string;
  replayCount: number;
};
type Detail = {
  deadLetter: Entry;
  receipts: { consumerCode: string; status: string }[];
  replayHistory: { attempt: number; reason: string }[];
  quarantine?: { reason: string };
};
type List = { records: Entry[]; pages: number; total: number };
const action =
  'rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-gray-600';

export function ReturnDeliveries() {
  const { hasRole } = useAuth();
  if (!hasRole('tenant_admin')) return null;
  return <DeliveryPanel />;
}

function DeliveryPanel() {
  const { hasPermission } = useAuth();
  const [document, setDocument] = useState<{ pid: string; code: string }>();
  const { locale } = useI18n();
  const l = (zh: string, en: string) => (locale.startsWith('zh') ? zh : en);
  const statuses: Record<Status, string> = {
    open: l('待处理', 'Open'),
    replayed: l('已重试', 'Replay requested'),
    quarantined: l('已隔离', 'Quarantined'),
  };
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Status>('open');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<List>();
  const [detail, setDetail] = useState<Detail>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'replay' | 'quarantine'>();
  const [notice, setNotice] = useState('');
  const current = detail?.deadLetter;
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch {
      setError(
        l(
          '暂时无法确认回执状态，请刷新核对后再操作。',
          'Unable to confirm delivery state. Refresh before proceeding.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  async function load(status: Status, number: number) {
    setFilter(status);
    setPage(number);
    setList(undefined);
    setDetail(undefined);
    setReason('');
    setDecision(undefined);
    const res = await fetchResult<List>(endpoint, {
      method: 'get',
      params: { status, eventType, pageNum: number, pageSize: 10 },
    });
    if (!ResultHelper.isSuccess(res) || !res.data) throw new Error();
    setList(res.data);
  }
  async function inspect(id: string) {
    setDetail(undefined);
    setReason('');
    setDecision(undefined);
    const res = await fetchResult<Detail>(endpoint + '/' + encodeURIComponent(id), {
      method: 'get',
    });
    if (
      !ResultHelper.isSuccess(res) ||
      res.data?.deadLetter.eventId !== id ||
      res.data.deadLetter.eventType !== eventType
    )
      throw new Error();
    setDocument(undefined);
    const pid = /^inv_material_return\/([0-9A-Z]{26})$/.exec(res.data.deadLetter.subject)?.[1];
    if (pid && hasPermission('model.inv_material_return.read')) {
      try {
        const source = await fetchResult<{ pid: string; inv_mr_code: string }>(
          '/api/dynamic/inv_material_return/' + pid,
          { method: 'get' },
        );
        if (ResultHelper.isSuccess(source) && source.data?.pid === pid && source.data.inv_mr_code)
          setDocument({ pid, code: source.data.inv_mr_code });
      } catch {
        // A missing warehouse record must not grant access through the admin queue.
      }
    }
    setDetail(res.data);
  }
  async function submit() {
    if (!current || current.status !== 'open' || !decision || !reason.trim()) return;
    const { eventId, replayCount } = current;
    setDecision(undefined);
    setDetail(undefined);
    const res = await fetchResult(endpoint + '/' + encodeURIComponent(eventId) + '/' + decision, {
      method: 'post',
      params: { reason: reason.trim(), expectedReplayCount: replayCount },
    });
    if (!ResultHelper.isSuccess(res)) {
      if (String(res.code) === '409') {
        setError(
          l('该回执已更新，请刷新后重新核对。', 'Delivery changed. Refresh before proceeding.'),
        );
        return;
      }
      throw new Error();
    }
    await inspect(eventId);
    setNotice(
      decision === 'replay'
        ? l(
            '已提交重试，请刷新核对 MES 是否已应用。',
            'Replay requested. Refresh to verify MES application.',
          )
        : l('此回执已隔离。', 'Delivery quarantined.'),
    );
  }
  const applied = detail?.receipts.some(
    (r) => r.consumerCode === 'manufacturing.material-return-receipt.v1' && r.status === 'applied',
  );
  const reload = () => run(() => (current ? inspect(current.eventId) : load(filter, page)));
  return (
    <section
      className="mb-4 rounded-xl border border-gray-200 text-sm text-gray-800 dark:border-gray-700 dark:text-gray-100"
      aria-busy={busy}
    >
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-4 py-3 font-semibold"
        disabled={busy}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) void run(() => load('open', 1));
        }}
      >
        {l('退料回执异常', 'Material return delivery issues')}
        <span className="text-indigo-600">{open ? l('收起', 'Collapse') : l('查看', 'View')}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t p-4 dark:border-gray-700">
          <p className="text-amber-800 dark:text-amber-300">
            {l(
              '退料已入库。重试只投递原回执，请勿重复收货。',
              'Stock was already received. Replay only sends the original event. Do not receive again.',
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {current ? (
              <button
                type="button"
                className={action}
                disabled={busy}
                onClick={() => void run(() => load(filter, page))}
              >
                {l('返回列表', 'Back to list')}
              </button>
            ) : (
              (Object.keys(statuses) as Status[]).map((status) => (
                <button
                  key={status}
                  type="button"
                  aria-pressed={status === filter}
                  disabled={busy}
                  className={action + ' aria-pressed:bg-indigo-600 aria-pressed:text-white'}
                  onClick={() => void run(() => load(status, 1))}
                >
                  {statuses[status]}
                </button>
              ))
            )}
            <button
              type="button"
              className={action + ' ml-auto'}
              disabled={busy}
              onClick={() => void reload()}
            >
              {l('刷新', 'Refresh')}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-red-600">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          {busy ? (
            <p role="status">{l('处理中…', 'Working…')}</p>
          ) : current && detail ? (
            <div className="space-y-3 break-words">
              {document && (
                <a
                  className="font-semibold text-indigo-600 underline"
                  href={'/p/inv_material_return/view/' + document.pid}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {l('核对退料单', 'Review return')} {document.code} ↗
                </a>
              )}
              <p className="break-all">
                {l('事件编号', 'Event ID')} · {current.eventId}
              </p>
              <p>
                {statuses[current.status]} · {l('重试次数', 'Replay attempts')}{' '}
                {current.replayCount} ·{' '}
                {applied
                  ? l('MES 已应用', 'Applied by MES')
                  : l('未确认 MES 应用', 'MES application unconfirmed')}
              </p>
              {detail.replayHistory.map((h) => (
                <p key={h.attempt}>
                  {l('重试', 'Replay')} {h.attempt} · {h.reason}
                </p>
              ))}
              {detail.quarantine && (
                <p>
                  {l('隔离原因', 'Quarantine reason')} · {detail.quarantine.reason}
                </p>
              )}
              {current.status === 'open' &&
                !applied &&
                (decision ? (
                  <div className="space-y-2">
                    {decision === 'quarantine' && (
                      <p className="text-red-600">
                        {l(
                          '隔离后无法再重试，请先核实处置依据。',
                          'Quarantine prevents further replay. Verify your decision first.',
                        )}
                      </p>
                    )}
                    <label className="block">
                      {l('处理原因', 'Reason')}
                      <textarea
                        className="mt-1 block w-full rounded-lg border p-2 dark:bg-gray-900"
                        required
                        maxLength={512}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={action + ' bg-indigo-600 text-white'}
                        disabled={!reason.trim() || busy}
                        onClick={() => void run(submit)}
                      >
                        {decision === 'replay'
                          ? l('确认重试', 'Confirm replay')
                          : l('确认隔离', 'Confirm quarantine')}
                      </button>
                      <button
                        type="button"
                        className={action}
                        onClick={() => {
                          setDecision(undefined);
                          setReason('');
                        }}
                      >
                        {l('取消', 'Cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className={action + ' bg-indigo-600 text-white'}
                      onClick={() => setDecision('replay')}
                    >
                      {l('重试原回执', 'Replay original event')}
                    </button>
                    <button
                      type="button"
                      className={action + ' text-red-600'}
                      onClick={() => setDecision('quarantine')}
                    >
                      {l('隔离回执', 'Quarantine event')}
                    </button>
                  </div>
                ))}
            </div>
          ) : (
            list &&
            !error && (
              <>
                {!list.records.length && <p>{l('当前没有匹配的回执', 'No matching deliveries')}</p>}
                {list.records.map((entry) => (
                  <button
                    type="button"
                    className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 p-3 text-left hover:bg-indigo-50 dark:bg-gray-900"
                    key={entry.eventId}
                    onClick={() => void run(() => inspect(entry.eventId))}
                  >
                    <span className="font-medium break-all">{entry.eventId}</span>
                    <span>
                      {new Date(entry.failedAt).toLocaleString(locale)} ·{' '}
                      {l('重试次数', 'Replay attempts')} {entry.replayCount}
                    </span>
                    <span className="text-indigo-600">{l('核对回执', 'Inspect')}</span>
                  </button>
                ))}
                {(list.pages > 1 || page > 1) && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className={action}
                      disabled={page === 1}
                      onClick={() => void run(() => load(filter, page - 1))}
                    >
                      {l('上一页', 'Previous')}
                    </button>
                    {page} / {list.pages}
                    <button
                      type="button"
                      className={action}
                      disabled={page >= list.pages}
                      onClick={() => void run(() => load(filter, page + 1))}
                    >
                      {l('下一页', 'Next')}
                    </button>
                  </div>
                )}
              </>
            )
          )}
        </div>
      )}
    </section>
  );
}
