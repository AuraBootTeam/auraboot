import { DetailExport } from './DetailExport';
import { MatrixPreview, type Instance } from './MatrixPreview';
import { CalendarPreview, type CalendarGrid } from './CalendarPreview';
import { useState } from 'react';
import { useSmartText } from '~/utils/i18n';
import { request } from '../services/reportDesignerService';
import type { ReportDocument } from './report';

type Result = {
  revision: number;
  calendar?: CalendarGrid;
  instances?: Instance[];
  sources: { id: string; strategy: string; rows: number }[];
  totals: Record<string, number | null>;
  groups: { key: string[]; values: Record<string, number | null> }[];
};

export function DatasetPreview({ pid, doc }: { pid: string; doc: ReportDocument }) {
  const t = useSmartText();
  const [data, setData] = useState<Result>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [params, setParams] = useState<Record<string, string | { start: string; end: string }>>({});
  function update(id: string, value: string | { start: string; end: string }) {
    setData(undefined);
    setError(false);
    setParams({ ...params, [id]: value });
  }
  function sourceTitle(id: string) {
    return (
      doc.measures
        .filter((m) => m.dataset === id)
        .map((m) => m.label)
        .join(' / ') || t({ zh: '数据集', en: 'Dataset' })
    );
  }
  const columns = Object.keys(data?.totals || {});
  const title = (key: string) =>
    doc.measures.find((m) => m.id === key)?.label || t({ zh: '差额', en: 'Difference' });
  async function refresh() {
    setLoading(true);
    setError(false);
    setData(undefined);
    try {
      setData(
        await request<Result>(
          '/api/report-definitions/' + encodeURIComponent(pid) + '/datasets/preview',
          {
            method: 'POST',
            body: JSON.stringify(
              Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '')),
            ),
          },
        ),
      );
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <section className="space-y-4 rounded-xl border bg-white p-5" data-testid="report-dataset">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto font-semibold">{t({ zh: '数据集核对', en: 'Dataset review' })}</h2>
        {doc.parameters.map((p) =>
          p.input !== 'user' ? null : p.kind === 'dateRange' ? (
            <fieldset className="flex flex-wrap items-center gap-2" key={p.id}>
              <legend className="sr-only">{p.label}</legend>
              <span>{p.label}</span>
              {(['start', 'end'] as const).map((end) => {
                const current = params[p.id];
                const range =
                  typeof current === 'object' ? current : (p.default ?? { start: '', end: '' });
                return (
                  <input
                    key={end}
                    type="date"
                    disabled={loading}
                    aria-label={
                      p.label +
                      ' ' +
                      (end === 'start'
                        ? t({ zh: '开始', en: 'Start' })
                        : t({ zh: '结束', en: 'End' }))
                    }
                    className="rounded-md border p-2"
                    value={range[end]}
                    onChange={(e) => update(p.id, { ...range, [end]: e.target.value })}
                  />
                );
              })}
            </fieldset>
          ) : p.kind === 'select' ? (
            <label key={p.id}>
              {p.label}
              <select
                disabled={loading}
                className="ml-2 rounded-md border p-2"
                value={String(params[p.id] ?? '')}
                onChange={(e) => update(p.id, e.target.value)}
              >
                <option value="">{t({ zh: '默认范围', en: 'Default scope' })}</option>
                {p.options.map((o) => (
                  <option key={String(o.value)} value={String(o.value)}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null,
        )}
        <button
          className="rounded-md bg-blue-700 px-4 py-2 text-white disabled:opacity-50"
          disabled={loading}
          onClick={() => void refresh()}
        >
          {loading
            ? t({ zh: '正在查询…', en: 'Loading…' })
            : t({ zh: '预览数据', en: 'Preview data' })}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-red-700">
          {t({
            zh: '无法完成数据核对，请检查数据权限、参数、版本或结果规模。',
            en: 'Check permissions, parameters, versions and result limits.',
          })}
        </p>
      )}
      {data && (
        <>
          <div className="flex flex-wrap gap-3 text-sm text-slate-600">
            {data.sources.map((s) => (
              <span key={s.id} className="rounded bg-slate-100 px-3 py-1">
                {sourceTitle(s.id)} · {s.rows} {t({ zh: '行', en: 'rows' })} ·{' '}
                {s.strategy === 'SOURCE_GROUP'
                  ? t({ zh: '源端分组', en: 'Source groups' })
                  : s.strategy === 'SEMANTIC_GROUP'
                    ? t({ zh: '语义指标', en: 'Semantic metrics' })
                    : s.strategy === 'SEALED_BATCH'
                      ? t({ zh: '封存批次', en: 'Sealed batch' })
                      : t({ zh: '明细', en: 'Details' })}
              </span>
            ))}
          </div>
          <div className="max-h-80 overflow-auto">
            <table className="w-full text-right tabular-nums">
              <thead className="sticky top-0 bg-slate-50">
                <tr>
                  <th className="p-2 text-left">{t({ zh: '分组', en: 'Group' })}</th>
                  {columns.map((k) => (
                    <th className="p-2" key={k}>
                      {title(k)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.groups.map((g) => (
                  <tr className="border-t" key={JSON.stringify(g.key)}>
                    <th className="p-2 text-left font-normal">{g.key.join(' / ')}</th>
                    {columns.map((k) => (
                      <td className="p-2" key={k}>
                        {g.values[k] ?? '—'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-teal-50 font-semibold text-teal-900">
                <tr>
                  <th className="p-2 text-left">{t({ zh: '合计', en: 'Total' })}</th>
                  {columns.map((k) => (
                    <td className="p-2" key={k}>
                      {data.totals[k] ?? '—'}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
          {data.calendar && <CalendarPreview doc={doc} grid={data.calendar} />}
          {data.instances && !data.calendar?.months.length && (
            <MatrixPreview doc={doc} instances={data.instances} />
          )}
        </>
      )}
      <DetailExport pid={pid} doc={doc} params={params} />
    </section>
  );
}
