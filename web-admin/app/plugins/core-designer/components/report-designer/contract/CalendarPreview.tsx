import { windowLabel } from './windowLabel';
import type { Format, ReportDocument } from './report';
import { useSmartText } from '~/utils/i18n';

export type CalendarGrid = {
  months: string[];
  rows: { key: string[]; values: (string | null)[]; windows: Record<string, (string | null)[]> }[];
};

// The server supplies canonical decimal text. Rounding must never pass through binary floats.
export function formatDecimal(
  raw: string | null,
  format: Format | undefined,
  rounding: 'halfUp' | 'halfEven',
) {
  if (raw === null) return '—';
  if (!format || (format.scale === undefined && format.kind !== 'percent')) return raw;
  const percent = format.kind === 'percent';
  const places = format.scale ?? 2;
  const [whole, fraction = ''] = raw.replace(/^-/, '').split('.');
  const numerator = BigInt(whole + fraction) * 10n ** BigInt(places + (percent ? 2 : 0));
  const denominator = 10n ** BigInt(fraction.length);
  let units = numerator / denominator;
  const rest = (numerator % denominator) * 2n;
  if (rest > denominator || (rest === denominator && (rounding === 'halfUp' || units % 2n === 1n)))
    units++;
  const digits = String(units).padStart(places + 1, '0');
  return (
    (raw.startsWith('-') && units !== 0n ? '-' : '') +
    (places ? digits.slice(0, -places) + '.' + digits.slice(-places) : digits) +
    (percent ? '%' : '')
  );
}

export function CalendarPreview({ doc, grid }: { doc: ReportDocument; grid: CalendarGrid }) {
  const t = useSmartText();
  if (doc.layout.kind !== 'cellGrid' || !grid.months.length) return null;
  const cells = doc.layout.cells;
  const windows = cells
    .filter((c) => c.content.kind === 'window')
    .flatMap((c) => {
      const label = cells.find((l) => l.column === c.column && l.content.kind === 'text')?.content;
      if (c.content.kind !== 'window') return [];
      const title =
        label?.kind === 'text'
          ? label.text
          : windowLabel(c.content.operation, (zh, en) => t({ zh, en }));
      const current = c.content.at === 'current';
      return (current ? grid.months : ['']).map((month, index) => ({
        id: c.id,
        index,
        label: [title, month].join(' ').trim(),
        format: c.format,
      }));
    });
  return (
    <div data-testid="report-calendar" className="max-h-80 overflow-auto">
      <table className="w-full text-right text-sm whitespace-nowrap tabular-nums">
        <caption className="pb-2 text-left font-semibold">
          {t({ zh: '月度分析', en: 'Monthly analysis' })}
        </caption>
        <thead className="sticky top-0 bg-slate-50">
          <tr>
            <th className="p-2 text-left">{t({ zh: '分组', en: 'Group' })}</th>
            {grid.months.map((m) => (
              <th key={m} className="p-2">
                {m}
              </th>
            ))}
            {windows.map((w) => (
              <th key={w.id + w.index} className="p-2">
                {w.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.rows.map((row) => (
            <tr key={JSON.stringify(row.key)} className="border-t">
              <th className="p-2 text-left font-normal">{row.key.join(' / ')}</th>
              {row.values.map((v, i) => (
                <td className="p-2" key={grid.months[i]}>
                  {v ?? '—'}
                </td>
              ))}
              {windows.map((w) => (
                <td className="p-2" key={w.id + w.index}>
                  {formatDecimal(
                    row.windows[w.id]?.[w.index] ?? null,
                    w.format,
                    doc.policy.rounding,
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
