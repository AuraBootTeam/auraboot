import { useSmartText } from '~/utils/i18n';
import type { ReportDocument } from './report';
import { formatDecimal } from './CalendarPreview';

type Instance = { id: string; row: unknown[]; column: unknown[]; value: string | null };
export function MatrixPreview({ doc, instances }: { doc: ReportDocument; instances: Instance[] }) {
  const t = useSmartText();
  if (doc.layout.kind !== 'cellGrid') return null;
  const cells = doc.layout.cells;
  const measures = cells.filter(
    (c) => c.content.kind === 'measure' || c.content.kind === 'formula',
  );
  const byId = new Map(measures.map((m) => [m.id, m]));
  const cols = new Map<string, string>(),
    rows = new Map<string, string>();
  const values = new Map<string, string>();
  const headers = new Map<string, string>();
  for (const cell of cells)
    if (cell.content.kind === 'text') headers.set(cell.column, cell.content.text);
  const key = (col: string, values: unknown[]) => JSON.stringify([col, values]);
  for (const instance of instances) {
    const cell = byId.get(instance.id);
    if (!cell) continue;
    const column = key(cell.column, instance.column);
    const row = JSON.stringify(instance.row);
    cols.set(
      column,
      instance.column.join(' / ') || headers.get(cell.column) || t({ zh: '数值', en: 'Value' }),
    );
    rows.set(row, instance.row.join(' / ') || t({ zh: '范围合计', en: 'Grand total' }));
    values.set(
      JSON.stringify([row, column]),
      formatDecimal(instance.value, cell.format, doc.policy.rounding),
    );
  }
  const columnOrder = doc.layout.columns.map((c) => c.id);
  const ordered = Array.from(cols.keys()).sort(
    (a, b) => columnOrder.indexOf(JSON.parse(a)[0]) - columnOrder.indexOf(JSON.parse(b)[0]),
  );
  const rowKeys = Array.from(rows.keys()).sort((a, b) => Number(a === '[]') - Number(b === '[]'));
  if (!rows.size || ordered.length * rows.size > 10000) return null;
  return (
    <div className="max-h-80 overflow-auto" data-testid="instance-matrix">
      <table className="w-full text-right text-sm whitespace-nowrap tabular-nums">
        <caption className="pb-2 text-left font-semibold">{doc.title}</caption>
        <thead className="sticky top-0 bg-slate-50">
          <tr>
            <th className="p-2 text-left">{t({ zh: '分组', en: 'Group' })}</th>
            {ordered.map((c) => (
              <th key={c} className="p-2">
                {cols.get(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rowKeys.map((r) => (
            <tr
              key={r}
              className={r === '[]' ? 'bg-teal-50 font-semibold text-teal-900' : 'border-t'}
            >
              <th className="p-2 text-left">{rows.get(r)}</th>
              {ordered.map((c) => (
                <td key={c} className="p-2">
                  {values.get(JSON.stringify([r, c])) ?? '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export type { Instance };
