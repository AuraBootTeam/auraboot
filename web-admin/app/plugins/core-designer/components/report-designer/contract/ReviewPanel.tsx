import { ReviewImpact, type Impact } from './ReviewImpact';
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
  author?: string;
  reviewer?: string;
  note: string;
  decision?: string;
  origin?: string;
};
type Info = {
  impact?: Impact;
  canReview: boolean;
  reviews: Row[];
  changes: { path: string; kind: string }[];
  truncated: boolean;
  sources: string[];
  subscriptions: number;
};
type Version = { generation: number; action: string; revision: number };
export function ReviewPanel({
  blocked,
  pid,
  revision,
  entries,
  role,
  refresh,
  lock,
}: {
  pid: string;
  revision: number;
  blocked: boolean;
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
    set(undefined);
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
    } catch (error) {
      const messages = new Map([
        [
          'PROMOTION_DEPENDENCY',
          t(
            '目标环境缺少可用的数据依赖。请检查命名查询、模型和指标的发布状态，恢复后可使用原交接码重试。',
            'A data dependency is unavailable in the target environment. Check published queries, models and metrics, then retry with the same code.',
          ),
        ],
        [
          'PROMOTION_INVALID',
          t(
            '交接码不可用。请核对源版本和目标草稿是否一致，并确认交接码未过期、未使用且来自另一环境。',
            'Check that the target draft matches the source release and the code is unused, unexpired and from a different environment.',
          ),
        ],
        [
          'PROMOTION_STALE',
          t(
            '源版本已变更或撤回。请驳回本次申请，再从有效版本重新交接。',
            'The source release has changed or was withdrawn. Reject this request and transfer the current version.',
          ),
        ],
        [
          'REVIEW_CHANGED',
          t(
            '送审后内容或依赖已变更，请重新送审。',
            'The content or dependencies changed after submission. Request a new review.',
          ),
        ],
        [
          'REVIEW_PERMISSION',
          t(
            '当前账号无发布复核权限，请联系管理员。',
            'Contact an administrator for publication review permission.',
          ),
        ],
      ]);
      feedback(
        error instanceof Error
          ? (messages.get(error.message) ?? messages.get(error.name) ?? failure)
          : failure,
      );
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
  const sections = new Map([
    ['$schema', t('格式规范', 'Schema')],
    ['version', t('版本', 'Version')],
    ['mode', t('设计模式', 'Design mode')],
    ['id', t('标识', 'Identity')],
    ['title', t('标题', 'Title')],
    ['bands', t('报表区段', 'Bands')],
    ['datasets', t('数据集', 'Datasets')],
    ['layout', t('布局', 'Layout')],
    ['execution', t('执行设置', 'Execution')],
    ['parameters', t('参数', 'Parameters')],
    ['measures', t('指标', 'Measures')],
    ['page', t('页面', 'Page')],
    ['options', t('运行选项', 'Options')],
    ['sheets', t('工作表', 'Sheets')],
    ['styles', t('样式', 'Styles')],
    ['grid', t('单元格', 'Cells')],
    ['blocks', t('组件', 'Blocks')],
    ['metadata', t('基本信息', 'Metadata')],
  ]);
  const counts = new Map<string, number>();
  for (const change of info?.changes ?? []) {
    const section = sections.get(change.path.split('/')[1]) ?? t('其他设置', 'Other settings');
    counts.set(section, (counts.get(section) ?? 0) + 1);
  }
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
            '首次送审后，此环境的发布和回滚须由另一位有发布复核权限的管理员审批。可直接撤回。获批版本的导出带成员及任务标记。',
            'First request permanently requires a second manager with review permission for publication and rollback here. Withdrawal remains immediate. Approved exports identify the member and job.',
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
        {info?.impact && <ReviewImpact impact={info.impact} />}
        <div className="flex flex-wrap gap-2" data-testid="change-sections">
          {Array.from(counts, ([section, count]) => (
            <span className="rounded border bg-white px-2 py-1 text-xs" key={section}>
              {section} · {count}
            </span>
          ))}
        </div>
        <details>
          <summary className="cursor-pointer">
            {t('查看数据源与变更路径', 'Show sources and change paths')} (
            {info?.sources.length ?? 0})
          </summary>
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
        </details>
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
            ) : !info?.canReview ? (
              <p role="status">
                {t(
                  '仅具有发布复核权限的其他管理员可批准或驳回。',
                  'Only another manager with publication review permission can approve or reject.',
                )}
              </p>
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
                (!to && (blocked || !role.trim())) ||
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
            {pending.origin && (
              <strong>{t('跨环境送审', 'Environment transfer request')} · </strong>
            )}
            {t('待审目标', 'Pending target')}{' '}
            {pending.restore ? '#' + pending.restore : 'v' + pending.revision} ·{' '}
            {pending.audience === '*'
              ? t('全部读者', 'All readers')
              : pending.audience || t('沿用当前授权', 'Keep audience')}{' '}
            · {pending.note}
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
              v{r.revision} · {labels[r.state]} ·{' '}
              {r.mine ? t('我', 'Me') : r.author || t('原申请人', 'Former requester')}{' '}
              {r.reviewer && <>→ {r.reviewer}</>} · {r.note} {r.decision}
            </li>
          ))}
        </ol>
      </fieldset>
      {message && <p role="alert">{message}</p>}
    </details>
  );
}
