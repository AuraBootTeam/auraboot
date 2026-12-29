import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { request } from '../../services/reportDesignerService';
import { Surface } from '../Continuity';
import { initial, type Query, type Output } from './analysis';
import { useLabel } from './GridSetup';

type Data = NonNullable<Output['data']>;
export function csvDetails(data: Pick<Data, 'columns' | 'rows' | 'count'>) {
  if (
    !data.columns.length ||
    !data.count ||
    data.rows.length !== data.count ||
    data.rows.some((r) => r.length !== data.columns.length)
  )
    throw Error('INCOMPLETE');
  const quote = (v: string | null) => {
    const value = v ?? '';
    const unsafe = /^[\s\p{Cc}]*[=+@－＝＋＠-]/u.test(value) && !/^-\d+(?:\.\d+)?$/.test(value);
    return '"' + (unsafe ? "'" : '') + value.replaceAll('"', '""') + '"';
  };
  return (
    '\ufeff' + [data.columns, ...data.rows].map((row) => row.map(quote).join(',')).join('\r\n')
  );
}
export function ScopedExport({ id, query, data }: { id: string; query: Query; data: Data }) {
  const t = useLabel();
  const [open, set] = useState(false),
    [whole, all] = useState(false),
    [busy, wait] = useState(false),
    [error, warn] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  function close() {
    pending.current?.abort();
    wait(false);
    set(false);
  }
  async function save() {
    const controller = new AbortController();
    pending.current = controller;
    wait(true);
    warn(false);
    try {
      const result = await request<Data>('/api/report-runs/' + id + '/analysis/export', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ ...(whole ? initial(query.sheet) : query), details: true, page: 0 }),
      });
      if (controller.signal.aborted) return;
      if (!whole && (result.total !== data.total || result.count !== data.count))
        throw Error('CHANGED');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(
        new Blob([csvDetails(result)], { type: 'text/csv;charset=utf-8' }),
      );
      a.download =
        t('分析明细', 'Analysis') +
        '-' +
        (whole ? t('全表', 'Sheet') : t('当前范围', 'Selection')) +
        '-' +
        result.count +
        '-' +
        new Date().toISOString().slice(0, 10) +
        '.csv';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      close();
    } catch {
      if (!controller.signal.aborted) warn(true);
    } finally {
      if (!controller.signal.aborted) wait(false);
    }
  }
  return (
    <>
      <button
        className="ux-tool"
        onClick={() => {
          set(true);
          all(false);
          warn(false);
        }}
      >
        <Download size={15} />
        {t('导出分析明细', 'Export analysis details')}
      </button>
      {open && (
        <Surface title={t('导出实时明细', 'Export live rows')} onClose={close}>
          <fieldset disabled={busy} className="space-y-3">
            <label className="block">
              <input type="radio" name="exportRange" checked={!whole} onChange={() => all(false)} />{' '}
              {t('当前范围', 'Current selection')} ·{' '}
              {query.path.map((k) => k ?? t('空值', 'Null')).join(' / ')} {query.minimum || '—'} ~{' '}
              {query.maximum || '—'} · {data.count} {t('条', 'rows')} · {data.total}
            </label>
            <label className="block">
              <input type="radio" name="exportRange" checked={whole} onChange={() => all(true)} />{' '}
              {t(
                '当前工作表全部授权明细（清除局部筛选）',
                'All permitted sheet rows without local filters',
              )}
            </label>
            <p>
              {t(
                '保留报表查询参数，重新核对数据权限。最多 10,000 条，内容超限请缩小范围。',
                'Keeps report inputs and rechecks access. Narrow the selection for large results (10,000 rows maximum).',
              )}
            </p>
            {error && (
              <p role="alert">
                {t(
                  '请检查权限、范围或数据变化，刷新分析后重试。',
                  'Check access, size or changed results and refresh.',
                )}
              </p>
            )}
            <button className="report-action" disabled={!whole && !data.count} onClick={save}>
              {t('下载 CSV', 'Download CSV')}
            </button>
          </fieldset>
        </Surface>
      )}
    </>
  );
}
