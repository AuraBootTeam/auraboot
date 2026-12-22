import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, RefreshCw } from 'lucide-react';
import { useSmartText } from '~/utils/i18n';
import { get, post } from '~/shared/services/http-client';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '~/ui/ui/dialog';

type Item = {
  failurePid: string;
  ruleName?: string;
  employeeName?: string;
  failedAt: string;
  enabled: boolean;
  recoveredAt?: string;
  receiptPid?: string;
  auditPid?: string;
  taskPid?: string;
  recordedAt?: string;
};
type Page = { items: Item[]; more: boolean };
const button =
  'rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50';
const primary =
  'rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50';

export function HandoffQueue({ onBack }: { onBack: () => void }) {
  const st = useSmartText();
  const t = (zh: string, en: string) => st({ zh, en });
  const [tab, setTab] = useState<'pending' | 'completed' | 'history'>('pending');
  const completed = tab === 'completed';
  const history = tab === 'history';
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState({ taskPid: '', failurePid: '' });
  const [query, setQuery] = useState(filter);
  const [anchors, setAnchors] = useState<Array<{ beforeAt: string; beforePid: string }>>([]);
  function search(values: typeof filter) {
    setQuery({ taskPid: values.taskPid.trim(), failurePid: values.failurePid.trim() });
    setPage(0);
    setAnchors([]);
  }
  const [revision, refresh] = useState(0);
  const [rows, setRows] = useState<Page | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, select] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    setRows(null);
    setFailed(false);
    get<Page>(
      history ? '/api/automations/handoffs/history' : '/api/automations/handoffs',
      history ? { ...query, ...(page ? anchors[page - 1] : {}) } : { completed, page },
    )
      .then((result) => {
        if (!active) return;
        if (String(result.code) !== '0' || !Array.isArray(result.data?.items)) setFailed(true);
        else if (page && !result.data.items.length) setPage(page - 1);
        else setRows(result.data);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [completed, history, page, revision, query, anchors]);

  async function recover() {
    if (!selected || lock.current) return;
    lock.current = true;
    setBusy(true);
    const uncertain = t(
      '未收到确认。请先刷新已补办记录，勿重新创建任务。',
      'No confirmation. Check completed recoveries before retrying.',
    );
    try {
      const result = await post<string>(
        '/api/automations/logs/' + encodeURIComponent(selected.failurePid) + '/recover-handoff',
      );
      const status = Number(result.httpStatus ?? result.code);
      if (String(result.code) === '0' && result.data) {
        setNotice(
          t('交接已完成，原任务保持不变。', 'Handoff completed. The original task is unchanged.'),
        );
        setTab('completed');
        setPage(0);
      } else if (status === 409)
        setNotice(
          t(
            '已有操作正在处理，请刷新已补办记录。',
            'Recovery in progress. Refresh completed recoveries.',
          ),
        );
      else if (status === 403)
        setNotice(
          t(
            '无法补办。请核对原发起人、员工权限和规则状态。',
            'Check the original initiator, employee access and rule status.',
          ),
        );
      else if (status === 503)
        setNotice(
          t(
            '交接已回滚。请排查故障后再补办。',
            'Handoff rolled back. Resolve the failure before retrying.',
          ),
        );
      else setNotice(uncertain);
    } catch {
      setNotice(uncertain);
    } finally {
      select(null);
      setBusy(false);
      lock.current = false;
      refresh((n) => n + 1);
    }
  }

  const date = (value: string) => new Date(value).toLocaleString();
  return (
    <section
      className="space-y-5 rounded-xl border bg-white p-4 text-slate-900 shadow-sm sm:p-6"
      data-testid="handoff-queue"
    >
      <button
        className="flex items-center gap-1 text-sm text-blue-700"
        disabled={busy}
        onClick={onBack}
      >
        <ArrowLeft size={16} />
        {t('返回自动化', 'Back to automations')}
      </button>
      <div>
        <h2 className="text-xl font-semibold">{t('交接补办', 'Handoff recovery')}</h2>
        <p className="mt-1 text-sm text-slate-600">
          {t(
            '只显示由你发起的交接。任务已创建，补办只添加交接评论并写入审计。',
            'Your handoffs only. Recovery adds a comment and audit to the existing task.',
          )}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
          {(['pending', 'completed', 'history'] as const).map((target) => (
            <button
              key={target}
              disabled={busy}
              aria-pressed={tab === target}
              data-testid={target + '-tab'}
              className="rounded-md px-3 py-2 text-sm font-medium aria-pressed:bg-white aria-pressed:text-blue-700 aria-pressed:shadow-sm"
              onClick={() => {
                setTab(target);
                setFilter({ taskPid: '', failurePid: '' });
                search({ taskPid: '', failurePid: '' });
                setPage(0);
                setNotice('');
              }}
            >
              {target === 'history'
                ? t('历史审计', 'Audit history')
                : target === 'completed'
                  ? t('已补办', 'Completed')
                  : t('待补办', 'Pending')}
            </button>
          ))}
        </div>
        <button
          className={button + ' flex items-center gap-2'}
          onClick={() => refresh((n) => n + 1)}
        >
          <RefreshCw size={14} />
          {t('刷新', 'Refresh')}
        </button>
      </div>
      {history && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            search(filter);
          }}
        >
          {(['taskPid', 'failurePid'] as const).map((field) => (
            <label className="min-w-0 flex-1 basis-64 text-sm" key={field}>
              {field === 'taskPid' ? t('原任务编号', 'Task ID') : t('失败日志编号', 'Failure ID')}
              <input
                type="search"
                name={field}
                maxLength={64}
                autoComplete="off"
                className="mt-1 block w-full rounded-md border px-3 py-2"
                placeholder={t('输入完整编号', 'Exact ID')}
                value={filter[field]}
                onChange={(e) => setFilter({ ...filter, [field]: e.target.value })}
              />
            </label>
          ))}
          <button type="submit" data-testid="history-search" className={primary}>
            {t('查询', 'Search')}
          </button>
          <button
            type="button"
            data-testid="history-clear"
            className={button}
            onClick={() => {
              const empty = { taskPid: '', failurePid: '' };
              setFilter(empty);
              search(empty);
            }}
          >
            {t('清空', 'Clear')}
          </button>
        </form>
      )}
      {tab !== 'pending' && (
        <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          {history
            ? t(
                '这里只列出已关联审计的补办。早期记录可能未关联。若未查到，请核对原任务评论、发起人和环境，勿重复创建任务。',
                'Only linked recoveries appear here. For missing or older entries, check the original task comments, initiator and environment. Do not recreate the task.',
              )
            : t(
                '回执随日志清理。未找到时，请到「历史审计」按失败日志编号核对，勿重复办理。',
                'Receipts expire with log cleanup. Check Audit history for the failure ID before retrying.',
              )}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-950">
          {notice}
        </p>
      )}
      {failed ? (
        <p role="alert">
          {t(
            '无法加载交接记录，请检查权限和服务后刷新。',
            'Unable to load handoffs. Check access and service availability.',
          )}
        </p>
      ) : !rows ? (
        <p role="status">{t('正在加载…', 'Loading…')}</p>
      ) : rows.items.length === 0 ? (
        <p className="py-10 text-center text-slate-500">
          {history
            ? t('暂无关联审计', 'No linked audits')
            : completed
              ? t('暂无补办回执', 'No completed handoffs')
              : t('暂无待补办的交接', 'No pending handoffs')}
        </p>
      ) : (
        <ul className="divide-y border-y">
          {rows.items.map((row) => (
            <li
              key={row.failurePid}
              data-testid="handoff-item"
              className="flex flex-wrap items-center justify-between gap-3 py-4"
            >
              {history ? (
                <div className="min-w-0 space-y-1 text-sm break-all">
                  <h3 className="font-semibold">
                    {t('交接已完成', 'Handoff completed')} · {date(row.recordedAt!)}
                  </h3>
                  <p>
                    {t('原任务', 'Task')} · {row.taskPid}
                  </p>
                  <p>
                    {t('失败日志', 'Failure')} · {row.failurePid}
                  </p>
                  <p>
                    {t('补办回执', 'Receipt')} · {row.receiptPid}
                  </p>
                  <p>
                    {t('动作审计', 'Action audit')} · {row.auditPid}
                  </p>
                </div>
              ) : (
                <div className="min-w-0 space-y-1 break-words">
                  <h3 className="font-semibold">
                    {row.ruleName || t('规则不可用', 'Rule unavailable')}
                  </h3>
                  <p className="text-sm text-slate-600">
                    {row.employeeName || t('员工不可用', 'Employee unavailable')} ·{' '}
                    {date(row.recoveredAt || row.failedAt)}
                  </p>
                  <p className="text-xs break-all text-slate-500">
                    {t('失败日志', 'Failure')} · {row.failurePid}
                  </p>
                  {row.receiptPid && (
                    <p className="text-sm break-all text-emerald-800">
                      {t('补办回执', 'Receipt')} · {row.receiptPid}
                    </p>
                  )}
                </div>
              )}
              {history || row.receiptPid ? (
                <span className="flex items-center gap-1 text-sm text-emerald-700">
                  <CheckCircle2 size={16} />
                  {t('已完成', 'Completed')}
                </span>
              ) : (
                <button
                  className={primary}
                  data-testid="review-handoff"
                  disabled={!row.enabled || !row.employeeName || busy}
                  onClick={() => select(row)}
                >
                  {row.enabled
                    ? t('核对并补办', 'Review handoff')
                    : t('规则已停用', 'Rule disabled')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {(page > 0 || rows?.more) && (
        <div className="flex items-center justify-end gap-2">
          <button className={button} disabled={!page} onClick={() => setPage(page - 1)}>
            {t('上一页', 'Previous')}
          </button>
          <span>{page + 1}</span>
          <button
            className={button}
            disabled={!rows?.more}
            onClick={() => {
              if (history) {
                const last = rows?.items.at(-1);
                if (!last?.recordedAt || !last.auditPid) return;
                setAnchors([
                  ...anchors.slice(0, page),
                  { beforeAt: last.recordedAt, beforePid: last.auditPid },
                ]);
              }
              setPage(page + 1);
            }}
          >
            {t('下一页', 'Next')}
          </button>
        </div>
      )}
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open && !busy) select(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('确认补办交接？', 'Recover this handoff?')}</DialogTitle>
            <DialogDescription>
              {t(
                '请先确认故障已解除。将重新核验数字员工权限，原任务不会重复创建。',
                'Resolve the failure first. Employee access will be rechecked. No new task will be created.',
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1 rounded-lg bg-slate-50 p-4 text-sm break-words">
            <strong>{selected?.ruleName}</strong>
            <p>{selected?.employeeName}</p>
            <p>{selected && date(selected.failedAt)}</p>
            <p className="break-all">
              {t('失败日志', 'Failure')} · {selected?.failurePid}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button className={button} disabled={busy} onClick={() => select(null)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className={primary}
              disabled={busy}
              data-testid="confirm-handoff"
              onClick={recover}
            >
              {busy ? t('补办中…', 'Recovering…') : t('确认补办', 'Confirm recovery')}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
