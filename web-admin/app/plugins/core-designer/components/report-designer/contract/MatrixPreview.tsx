import { windowLabel } from './windowLabel';
import { columnName } from './grid/coordinates';
import { useSmartText } from '~/utils/i18n';
import type { ReportDocument } from './report';
import { formatDecimal } from './CalendarPreview';

type Instance = { id: string; row: unknown[]; column: unknown[]; value: string | null };
export function MatrixPreview({ doc, instances }: { doc: ReportDocument; instances: Instance[] }) {
  const t = useSmartText();
  if (doc.layout.kind !== 'cellGrid') return null;
  const layout = doc.layout,
    cells = [...layout.cells];
  const anchors = new Map(cells.map((c) => [c.id, c]));
  for (const { id } of instances) {
    if (!id.includes('#')) continue;
    const [key, y, x] = id.split('#'),
      anchor = anchors.get(key);
    if (!anchor) continue;
    const gridRow = layout.rows[layout.rows.findIndex((r) => r.id === anchor.row) + Number(y)],
      col = layout.columns[layout.columns.findIndex((c) => c.id === anchor.column) + Number(x)];
    if (gridRow && col) cells.push({ ...anchor, id, row: gridRow.id, column: col.id });
  }
  const templateRows = new Map(doc.layout.rows.map((r, i) => [r.id, i + 1]));
  const templateColumns = new Map(doc.layout.columns.map((c, i) => [c.id, columnName(i)]));
  const measures = cells.filter(
    (c) =>
      c.content.kind === 'measure' || c.content.kind === 'formula' || c.content.kind === 'window',
  );
  const byId = new Map(measures.map((m) => [m.id, m]));
  const cols = new Map<string, string>(),
    rows = new Map<string, string>();
  const values = new Map<string, string>();
  const headers = new Map<string, string>();
  const rowLabels = new Map<string, string>();
  for (const cell of cells)
    if (cell.content.kind === 'text') {
      headers.set(cell.column, cell.content.text);
      if (cell.column === layout.columns[0]?.id) rowLabels.set(cell.row, cell.content.text);
    }
  const key = (col: string, values: unknown[]) => JSON.stringify([col, values]);
  for (const instance of instances) {
    const cell = byId.get(instance.id);
    if (!cell) continue;
    // A subtotal formula and a window on different rows can share a template column.
    const column =
      cell.content.kind === 'window'
        ? JSON.stringify([cell.column, instance.column, cell.id])
        : key(cell.column, instance.column);
    const row = key(cell.row, instance.row);
    const header = headers.get(cell.column);
    const title =
      cell.content.kind === 'window'
        ? header || windowLabel(cell.content.operation, (zh, en) => t({ zh, en }))
        : '';
    const label = instance.column.join(' / ');
    if (title || !cols.has(column))
      cols.set(
        column,
        [label, title].filter(Boolean).join(' · ') || header || templateColumns.get(cell.column)!,
      );
    rows.set(
      row,
      [...instance.row, rowLabels.get(cell.row)].filter((v) => v != null && v !== '').join(' / ') ||
        (doc.layout.rows.length > 1
          ? t({
              zh: '第 ' + templateRows.get(cell.row) + ' 行',
              en: 'Row ' + templateRows.get(cell.row),
            })
          : t({ zh: '范围合计', en: 'Grand total' })),
    );
    values.set(
      JSON.stringify([row, column]),
      instance.value && !/^-?\d+(?:\.\d+)?$/.test(instance.value)
        ? instance.value
        : formatDecimal(instance.value, cell.format, doc.policy.rounding),
    );
  }
  const columnOrder = doc.layout.columns.map((c) => c.id);
  const ordered = Array.from(cols.keys()).sort(
    (a, b) => columnOrder.indexOf(JSON.parse(a)[0]) - columnOrder.indexOf(JSON.parse(b)[0]),
  );
  const rowKeys = Array.from(rows.keys()).sort(
    (a, b) => templateRows.get(JSON.parse(a)[0])! - templateRows.get(JSON.parse(b)[0])!,
  );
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
              className={
                JSON.parse(r)[1].length === 0
                  ? 'bg-teal-50 font-semibold text-teal-900'
                  : 'border-t'
              }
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
