import { useState, useRef, useEffect } from 'react';
import { useSmartText } from '~/utils/i18n';

import type { components } from '~/generated/internal-api/schema';

type ActionRow = components['schemas']['AnalysisActionItem'];
type Receipt = Required<Omit<components['schemas']['AnalysisActionReceipt'], 'rows'>> & {
  rows: (Required<Omit<ActionRow, 'result'>> & Pick<ActionRow, 'result'>)[];
};

export function AnalysisActionPanel({ id }: { id: string }) {
  const text = useSmartText();
  const t = (zh: string, en: string) => text({ 'zh-CN': zh, 'en-US': en });
  const [batch, setBatch] = useState<Receipt>();
  const [selected, setSelected] = useState<number[]>([]);
  const [continuous, setContinuous] = useState(false);
  const paused = useRef(false);
  const mounted = useRef(false);
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (batch) region.current?.scrollIntoView({ block: 'nearest' });
  }, [batch]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<false | true | 'limited'>(false);
  const labels: Record<string, string> = {
    preview: t('待确认', 'Review'),
    queued: t('后台办理中，关闭页面后继续', 'Running in background'),
    running: t('执行中', 'Running'),
    paused: t('已暂停', 'Paused'),
    partial: t('部分未完成', 'Incomplete'),
    cancelled: t('已取消', 'Cancelled'),
    finished: t('处理结束', 'Finished'),
    ready: t('可办理', 'Ready'),
    excluded: t('已排除', 'Excluded'),
    pending: t('待办理', 'Pending'),
    failed: t('执行失败', 'Failed'),
    success: t('已办理', 'Completed'),
    duplicate: t('已处理，跳过', 'Duplicate'),
    conflict: t('条件已变化，需重查', 'Changed, query again'),
    denied: t('权限不足', 'Denied'),
  };

  async function run() {
    if (busy || !batch) return;
    paused.current = false;
    setContinuous(true);
    try {
      let current: Receipt | undefined = batch;
      while (mounted.current && current?.state === 'running') {
        const before: number = current.revision;
        const op = paused.current ? 'pause' : 'next';
        current = await step(op, before);
        if (!current || current.revision !== before + 1 || op === 'pause') break;
      }
    } finally {
      setContinuous(false);
    }
  }

  async function step(op: string, revision = batch?.revision ?? 0): Promise<Receipt | undefined> {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const res = await fetch(`/api/ai/aurabot/analysis/${id}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          op,
          revision,
          selected,
        } satisfies components['schemas']['AnalysisActionRequest']),
      });
      if (res.status === 429) {
        setError('limited');
        return;
      }
      const response = await res.json();
      if (!res.ok || response.code !== '0' || !Array.isArray(response.data?.rows))
        throw new Error();
      const next: Receipt = response.data;
      setBatch(next);
      if (next.state === 'preview')
        setSelected(next.rows.flatMap((row, i) => (row.status === 'ready' ? [i] : [])));
      if (op === 'export') {
        const rows = [
          [
            t('对象', 'Record'),
            t('核对依据', 'Evidence'),
            t('状态', 'Status'),
            t('详情', 'Details'),
          ],
          ...next.rows.map((row) => [
            row.label,
            row.evidence,
            labels[row.status],
            row.result ? link(next.target, row.result) : '',
          ]),
        ];
        const csv = rows
          .map((row) =>
            row
              .map(
                (field) =>
                  '"' + field.replace(/^(?=\s*[=+@-]|[\t\r\n])/, "'").replaceAll('"', '""') + '"',
              )
              .join(','),
          )
          .join('\r\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
        a.download = 'actions.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      }
      return next;
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  function link(model: string, pid: string) {
    return '/p/' + encodeURIComponent(model) + '/view/' + encodeURIComponent(pid);
  }
  const button = (op: string, label: string, disabled = false) => (
    <button
      type="button"
      disabled={busy || continuous || disabled}
      onClick={() => step(op)}
      data-testid={'analysis-' + op}
      className="border-border-subtle rounded border px-2 py-1 text-sm disabled:opacity-50"
    >
      {label}
    </button>
  );
  const state = batch?.state;
  return (
    <div ref={region} data-testid="analysis-panel" className="text-text-primary mt-2 space-y-2">
      {(!batch || error) && button('preview', t('核对可办理事项', 'Check available actions'))}
      {error && (
        <p role="alert">
          {error === 'limited' ? t('查询频率已达上限，请一分钟后再核对进度。', 'Query limit reached. Check again in one minute.') : t(
            '未能核实操作，请检查权限和列表变化，再核对办理进度。',
            'Check access and data, then reload progress.',
          )}
        </p>
      )}
      {batch && (
        <>
          <strong>
            {batch.action} · {labels[batch.state]}
          </strong>
          {state !== 'preview' && (
            <p role="status">
              {Object.entries(labels)
                .filter(([status]) => batch.rows.some((row) => row.status === status))
                .map(
                  ([status, label]) =>
                    label + ' ' + batch.rows.filter((row) => row.status === status).length,
                )
                .join(' · ')}
            </p>
          )}
          <div className="max-h-80 space-y-1 overflow-y-auto">
            {batch.rows.map((row, i) => (
              <div
                className="border-border-subtle rounded border p-2"
                data-testid="analysis-line"
                key={i}
              >
                <label className="break-words">
                  {state === 'preview' && row.status === 'ready' && (
                    <input
                      type="checkbox"
                      className="mr-2"
                      checked={selected.includes(i)}
                      disabled={busy}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked ? [...selected, i] : selected.filter((n) => n !== i),
                        )
                      }
                    />
                  )}
                  {row.label} · {labels[row.status]}
                </label>
                <p className="text-text-secondary break-words">{row.evidence}</p>
                {row.result && (
                  <a
                    className="underline"
                    target="_blank"
                    rel="noopener noreferrer"
                    href={link(batch.target, row.result)}
                  >
                    {t('查看办理结果', 'View result')}
                  </a>
                )}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {state === 'preview' &&
              button(
                'confirm',
                t('确认范围', 'Confirm scope') + ' (' + selected.length + ')',
                !selected.length,
              )}
            {state === 'running' && button('background', t('转后台办理剩余项', 'Process remaining in background'))}
            {state === 'queued' && button('preview', t('刷新进度', 'Refresh progress'))}
            {state === 'queued' && button('pause', t('暂停', 'Pause'))}
            {state === 'running' && button('next', t('办理下一条', 'Execute next'))}
            {state === 'running' &&
              !continuous &&
              batch.rows.filter((row) => row.status === 'pending').length > 1 && (
                <button
                  type="button"
                  className="border-border-subtle rounded border px-2 py-1 text-sm"
                  data-testid="analysis-run"
                  disabled={busy}
                  onClick={run}
                >
                  {t('连续办理', 'Run remaining')}
                </button>
              )}
            {state === 'running' &&
              (continuous ? (
                <button
                  type="button"
                  onClick={() => {
                    paused.current = true;
                  }}
                >
                  {t('本条完成后暂停', 'Pause after this row')}
                </button>
              ) : (
                button('pause', t('暂停', 'Pause'))
              ))}
            {state === 'paused' && button('resume', t('继续', 'Resume'))}
            {state === 'partial' &&
              batch.rows.some((row) => row.status === 'failed') &&
              button('retry', t('重试失败项', 'Retry failed'))}
            {!['cancelled', 'finished'].includes(batch.state) &&
              button('cancel', t('取消剩余', 'Cancel remaining'))}
            {state !== 'preview' && button('export', t('下载办理明细', 'Download details'))}
          </div>
        </>
      )}
    </div>
  );
}
