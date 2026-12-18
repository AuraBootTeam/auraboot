import type { ReactNode } from 'react';
import type { EntryTable, Style } from '../report';
import { address } from './coordinates';
import { useLabel } from './GridSetup';

export type EntrySheet = {
  name: string;
  widths: number[];
  heights: number[];
  slots: {
    row: number;
    column: number;
    rows: number;
    columns: number;
    anchor?: string;
    caption?: string;
    style?: Style;
  }[];
};

export function EntryCanvas({
  sheets,
  table,
  control,
}: {
  sheets: EntrySheet[];
  table: EntryTable;
  control: (j: number) => ReactNode;
}) {
  const t = useLabel();
  const fields = new Map(table.columns.flatMap((c, j) => (c.cell ? [[c.cell, j] as const] : [])));
  const placed = new Set<number>();
  const panels = sheets.map((sheet, index) => {
    const inputs = sheet.slots.filter((c) => c.anchor && fields.has(c.anchor));
    if (!inputs.length) return null;
    const top = Math.max(0, Math.min(...inputs.map((c) => c.row)) - 1);
    const left = Math.max(0, Math.min(...inputs.map((c) => c.column)) - 1);
    const bottom = Math.max(...inputs.map((c) => c.row + c.rows));
    const right = Math.max(...inputs.map((c) => c.column + c.columns));
    const slots = sheet.slots.filter((c) =>
      c.anchor
        ? fields.has(c.anchor)
        : c.row < bottom && c.column < right && c.row + c.rows > top && c.column + c.columns > left,
    );
    // Keep original addresses, but collapse long unused gaps between form sections.
    const tracks = (axis: 'row' | 'column') => {
      const used = new Set<number>();
      for (const slot of slots)
        for (let i = 0; i < (axis === 'row' ? slot.rows : slot.columns); i++)
          used.add(slot[axis] + i);
      const list = Array.from(used).sort((a, b) => a - b);
      return {
        positions: new Map(list.map((x, i) => [x, i + 1])),
        css: list
          .map((i) =>
            axis === 'column'
              ? Math.max(168, Math.min(400, sheet.widths[i] * 3.78)) + 'px'
              : 'minmax(' + Math.max(32, sheet.heights[i] * 3.78) + 'px, auto)',
          )
          .join(' '),
      };
    };
    const x = tracks('column'),
      y = tracks('row');
    return (
      <section
        key={index}
        className="max-w-full overflow-auto rounded border bg-slate-50"
        data-testid="entry-canvas"
      >
        {sheet.name && <h4 className="sticky left-0 p-2 font-medium">{sheet.name}</h4>}
        <div
          className="grid w-max gap-px bg-slate-200 p-px"
          style={{ gridTemplateColumns: x.css, gridTemplateRows: y.css }}
        >
          {slots.map((slot) => {
            const at = address({ r: slot.row, c: slot.column }),
              j = slot.anchor ? fields.get(slot.anchor) : undefined;
            if (j !== undefined) placed.add(j);
            const style = slot.style;
            return (
              <div
                key={at}
                data-address={at}
                className="flex flex-col justify-center bg-white p-2 break-words"
                style={{
                  gridColumn: x.positions.get(slot.column) + ' / span ' + slot.columns,
                  gridRow: y.positions.get(slot.row) + ' / span ' + slot.rows,
                  color: style?.color,
                  backgroundColor: style?.fill,
                  fontWeight: style?.bold ? 700 : undefined,
                  textAlign: style?.align,
                  fontSize: style?.fontPt ? style.fontPt + 'pt' : undefined,
                }}
              >
                {j === undefined ? (
                  slot.caption
                ) : (
                  <>
                    <span className="text-xs font-medium">{at}</span>
                    {control(j)}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </section>
    );
  });
  return (
    <div className="space-y-2">
      {panels}
      {placed.size < table.columns.length && (
        <div className="rounded border p-2">
          <h4 className="mb-2 text-xs text-slate-600">{t('其他字段', 'Other fields')}</h4>
          <div className="grid gap-2 md:grid-cols-3">
            {table.columns.map((c, j) =>
              placed.has(j) ? null : <div key={c.field}>{control(j)}</div>,
            )}
          </div>
        </div>
      )}
    </div>
  );
}
