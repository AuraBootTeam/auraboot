import type { components } from '~/generated/internal-api/schema';
import { useLabel } from './GridSetup';

export type Timing = components['schemas']['ReportReadTiming'];

export function ReadTimings({ reads, datasets }: { reads: Timing[]; datasets: { id: string }[] }) {
  const t = useLabel();
  const ordered = [...reads].sort((a, b) => (b.elapsedMicros ?? 0) - (a.elapsedMicros ?? 0));
  if (!ordered.length) return null;
  return (
    <details data-testid="trial-reads" className="rounded-lg border bg-white p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        {t('数据读取明细', 'Data reads')} · {ordered.length} · {t('最长', 'Longest')}{' '}
        {((ordered[0].elapsedMicros ?? 0) / 1000).toFixed(3)} ms
      </summary>
      <p className="my-2 text-xs text-slate-600">
        {t(
          '按耗时降序，含数据读取和逐行处理。扫描行数不等于数据库内部扫描量。',
          'Longest first. Times include row processing. Counts reflect rows scanned by the report engine.',
        )}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left tabular-nums">
          <thead>
            <tr>
              {[
                t('工作表', 'Sheet'),
                t('数据集', 'Dataset'),
                t('期间', 'Period'),
                t('扫描行数', 'Rows'),
                t('耗时', 'Duration'),
              ].map((label) => (
                <th scope="col" key={label} className="p-2 whitespace-nowrap">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ordered.map((r, i) => {
              const order = datasets.findIndex((d) => d.id === r.dataset);
              return (
                <tr key={i} className="border-t">
                  <td className="p-2">{r.sheet || t('当前表', 'Current sheet')}</td>
                  <td className="p-2">
                    {order < 0 ? '—' : t('数据集', 'Dataset') + ' ' + (order + 1)}
                  </td>
                  <td className="p-2">{r.history ? t('历史', 'History') : t('本期', 'Current')}</td>
                  <td className="p-2">{r.scanned}</td>
                  <td className="p-2 whitespace-nowrap">
                    {((r.elapsedMicros ?? 0) / 1000).toFixed(3)} ms
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
