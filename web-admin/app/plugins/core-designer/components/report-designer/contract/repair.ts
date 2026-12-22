import type { ReportDocument } from './report';

export function parentRepair(doc: ReportDocument, id: string | undefined, code: string) {
  if (!id || !['LEFT_PARENT', 'TOP_PARENT'].includes(code) || doc.layout?.kind !== 'cellGrid')
    return;
  const layout = doc.layout;
  const cell = layout.cells.find((c) => c.id === id);
  const side: 'left' | 'top' = code === 'LEFT_PARENT' ? 'left' : 'top';
  const old = cell?.scope[side];
  if (!cell || old?.mode !== 'explicit') return;
  const x = (col: string) => layout.columns.findIndex((c) => c.id === col);
  const y = (row: string) => layout.rows.findIndex((r) => r.id === row);
  const options = layout.cells.filter((c) =>
    side === 'left'
      ? c.row === cell.row &&
        x(c.column) >= 0 &&
        x(c.column) < x(cell.column) &&
        c.content.kind === 'dimension' &&
        c.content.expand === 'down'
      : c.column === cell.column &&
        y(c.row) >= 0 &&
        y(c.row) < y(cell.row) &&
        (c.content.kind === 'axisMember' ||
          (c.content.kind === 'dimension' && c.content.expand === 'right')),
  );
  if (options.length !== 1 || options[0].id === old.cell) return;
  const parent = options[0].id;
  const updated = structuredClone(doc);
  if (updated.layout.kind !== 'cellGrid') return;
  updated.layout.cells.find((c) => c.id === id)!.scope[side] = { mode: 'explicit', cell: parent };
  return { id, side, from: old.cell, to: parent, updated } as const;
}
