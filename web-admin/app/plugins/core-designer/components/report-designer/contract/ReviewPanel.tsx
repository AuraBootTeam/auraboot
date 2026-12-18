import { useState, useEffect } from 'react';
import { request } from '../services/reportDesignerService';
import { useLabel, inputClass, buttonClass } from './grid/GridSetup';
type Row = {
  id: string;
  expected: number;
  revision: number;
  restore?: number;
  audience: string;
  state: string;
  mine: boolean;
  author: string;
  reviewer?: string;
  note: string;
  decision?: string;
  origin?: string;
};
type Info = {
  reviews: Row[];
  changes: { path: string; kind: string }[];
  truncated: boolean;
  sources: string[];
  subscriptions: number;
};
type Version = { generation: number; action: string; revision: number };
export function ReviewPanel({
  pid,
  revision,
  entries,
  role,
  refresh,
  lock,
}: {
  pid: string;
  revision: number;
  entries: Version[];
  role: string;
  refresh: () => Promise<void>;
  lock: (v: boolean) => void;
}) {
  const t = useLabel();
  const [from, base] = useState(''),
    [to, target] = useState(''),
    [info, set] = useState<Info>(),
    [busy, wait] = useState(false),
    [message, feedback] = useState(''),
    [note, describe] = useState(''),
    [origin, receipt] = useState(''),
    [ticket, issued] = useState(''),
    [seq, bump] = useState(0);
  const head = entries[0],
    expected = head?.generation ?? 0;
  const url = '/api/report-reviews/' + encodeURIComponent(pid);
  const failure = t(
    '请核对草稿、依赖、授权和送审状态，再刷新。',
    'Check draft, dependencies, audience and review state, then reload.',
  );
  useEffect(() => {
    let live = true;
    const query = new URLSearchParams();
    if (from) query.set('from', from);
    if (to) query.set('to', to);
    request<Info>(url + '?' + query.toString())
      .then((v) => {
        if (live) {
          set(v);
          lock(v.reviews.length > 0);
        }
      })
      .catch(() => {
        if (live) feedback(failure);
      });
    return () => {
      live = false;
    };
  }, [url, from, to, expected, revision, seq, failure, lock]);
  const pending = info?.reviews.find((r) => r.state === 'PENDING');
  async function act(action: string) {
    wait(true);
    feedback('');
    try {
      const id = await request<string>(url, {
        method: 'POST',
        body: JSON.stringify({
          action,
          expected,
          revision,
          role: role.trim(),
          restore: to ? Number(to) : undefined,
          note,
          id: action === 'REQUEST' ? origin.trim() || undefined : pending?.id,
        }),
      });
      if (action === 'PACKAGE') {
        issued(id);
        return;
      }
      lock(true);
      describe('');
      receipt('');
      target('');
      base('');
      set(undefined);
      bump((n) => n + 1);
      await refresh();
    } catch {
      feedback(failure);
    } finally {
      wait(false);
    }
  }
  const labels: Record<string, string> = {
    PENDING: t('待复核', 'Pending'),
    CANCELLED: t('已取消', 'Cancelled'),
    REJECTED: t('已驳回', 'Rejected'),
    APPROVED: t('已发布', 'Approved'),
    ADD: t('新增', 'Added'),
    CHANGE: t('变更', 'Changed'),
    REMOVE: t('移除', 'Removed'),
  };
  const versions = entries
    .filter((e) => e.action !== 'WITHDRAW')
    .map((e) => (
      <option key={e.generation} value={e.generation}>
        #{e.generation} · v{e.revision}
      </option>
    ));
  return (
    <details className="rounded-lg border bg-slate-50 p-3" data-testid="review">
      <summary className="cursor-pointer font-medium">
        {t('发布复核、差异与环境推送', 'Review, compare and promote')}
        {pending && ' · ' + labels.PENDING}
      </summary>
      <fieldset disabled={busy || !info} className="mt-3 min-w-0 space-y-3">
        <p>
          {t(
            '首次送审后，此环境的发布和回滚永久启用双人复核。可直接撤回。获批版本的导出带成员及任务标记。',
            'First request permanently requires a second manager for publication and rollback here. Withdrawal remains immediate. Approved exports identify the member and job.',
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('差异基线', 'Compare from')}
            className={inputClass}
            value={from}
            onChange={(e) => base(e.target.value)}
          >
            <option value="">{t('最新发布记录', 'Latest record')}</option>
            {versions}
          </select>{' '}
          →
          <select
            aria-label={t('比较和送审目标', 'Compare and request')}
            className={inputClass}
            value={to}
            onChange={(e) => target(e.target.value)}
          >
            <option value="">
              {t('当前草稿', 'Draft')} v{revision}
            </option>
            {versions}
          </select>
          <span>
            {t('变更', 'Changes')} {info?.changes.length}
            {info?.truncated ? '+' : ''} · {t('活动订阅', 'Active subscriptions')}{' '}
            {info?.subscriptions}
          </span>
        </div>
        <p className="break-all">
          {t('数据源', 'Sources')} · {info?.sources.join(' · ') || '—'}
        </p>
        <ul className="max-h-36 overflow-auto font-mono text-xs">
          {info?.changes.map((c) => (
            <li key={c.path} className="break-all">
              {labels[c.kind]} {c.path}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <input
            className={inputClass + ' flex-1'}
            aria-label={t('复核说明', 'Review note')}
            placeholder={t('送审和驳回需填写说明', 'Explain requests and rejections')}
            maxLength={300}
            value={note}
            onChange={(e) => describe(e.target.value)}
          />
          {pending ? (
            pending.mine ? (
              <button className={buttonClass} onClick={() => void act('CANCEL')}>
                {t('取消送审', 'Cancel request')}
              </button>
            ) : (
              <>
                <button
                  className={buttonClass}
                  disabled={!note.trim()}
                  onClick={() => void act('REJECT')}
                >
                  {t('驳回变更', 'Reject change')}
                </button>
                <button
                  className={buttonClass}
                  disabled={
                    pending.expected !== expected ||
                    (pending.restore
                      ? Number(to) !== pending.restore
                      : !!to || pending.revision !== revision) ||
                    !!from
                  }
                  onClick={() => void act('APPROVE')}
                >
                  {t('批准并发布', 'Approve and publish')}
                </button>
              </>
            )
          ) : (
            <button
              className={buttonClass}
              disabled={
                !note.trim() ||
                (!to && !role.trim()) ||
                (!!to && (!!origin || Number(to) >= expected || head?.action === 'WITHDRAW'))
              }
              onClick={() => void act('REQUEST')}
            >
              {to ? t('送审回滚', 'Request rollback') : t('送审发布', 'Request approval')}
            </button>
          )}
        </div>
        {pending && (
          <p>
            {t('待审目标', 'Pending target')}{' '}
            {pending.restore ? '#' + pending.restore : 'v' + pending.revision} ·{' '}
            {pending.audience || t('沿用当前授权', 'Keep audience')} · {pending.note}
          </p>
        )}
        <details>
          <summary>{t('跨环境交接', 'Environment transfer')}</summary>
          <p>
            {t(
              '在同租户的目标环境打开同一模板，填写交接码和目标角色后送审。有效期 24 小时，仅一次。草稿须与源发布一致。',
              'Open the same template in another environment of the tenant. Enter the single-use code and target role within 24 hours. Draft must match source release.',
            )}
          </p>
          <button
            className={buttonClass}
            disabled={!head || head.action === 'WITHDRAW'}
            onClick={() => void act('PACKAGE')}
          >
            {t('生成交接码', 'Issue transfer code')}
          </button>
          {ticket && <code className="break-all">{ticket}</code>}
          <input
            className={inputClass}
            placeholder={t('源环境交接码', 'Source transfer code')}
            value={origin}
            onChange={(e) => receipt(e.target.value)}
          />
        </details>
        <ol className="max-h-48 overflow-auto">
          {info?.reviews.map((r) => (
            <li key={r.id} className="border-t py-1 break-all">
              v{r.revision} · {labels[r.state]} · {r.author} → {r.reviewer ?? '—'} · {r.note}{' '}
              {r.decision}
            </li>
          ))}
        </ol>
      </fieldset>
      {message && <p role="alert">{message}</p>}
    </details>
  );
}
