import { mapRefs } from './language';
import type { Cell, CellGridReport, Style } from '../report';
import { Coordinates, GridError, address, rectangle, type Point } from './coordinates';
import { write, mergeSlots, points, uid, type Selection } from './commands';
import { inside } from './regions';

export type Brush = Pick<Cell, 'style' | 'format' | 'rules'> & { origin?: Point };
export function paint(
  doc: CellGridReport,
  areas: Selection[],
  patch: Partial<Style>,
  brush?: Brush,
  namedStyle?: string,
) {
  const g = doc.layout,
    idx = new Coordinates(g),
    slots = mergeSlots(g, idx),
    seen = new Set<string>();
  const mapped = new Map<string, string>();
  let budget = 250000;
  for (const area of areas)
    for (const p of points(area)) {
      if (--budget < 0) throw new GridError('LIMIT');
      const anchor = slots.get(address(p)),
        q = anchor ? idx.point(anchor) : p;
      if (seen.has(address(q))) continue;
      seen.add(address(q));
      if (
        !idx.get(q) &&
        (namedStyle === '' || (brush && !brush.style && !brush.format && !brush.rules))
      )
        continue;
      const cell = idx.get(q) ?? write(g, q, { kind: 'text', text: ' ' }, idx);
      if (namedStyle !== undefined) {
        if (namedStyle) cell.style = namedStyle;
        else delete cell.style;
        continue;
      }
      if (brush) {
        delete cell.style;
        delete cell.format;
        delete cell.rules;
        if (brush.style) cell.style = brush.style;
        if (brush.format) cell.format = brush.format;
        if (brush.rules) {
          const from = brush.origin;
          cell.rules = brush.rules.map((rule) =>
            from && rule.expr
              ? {
                  ...rule,
                  expr: mapRefs(rule.expr, (ref) =>
                    idx.shift(ref, { r: q.r - from.r, c: q.c - from.c }),
                  ),
                }
              : { ...rule },
          );
        }
        continue;
      }
      const key = cell.style ?? '';
      if (!mapped.has(key)) {
        const style = { ...doc.styles.find((s) => s.id === key), ...patch, id: uid() };
        const signature = (s: Style) =>
          JSON.stringify([s.bold, s.wrap, s.color, s.fill, s.fontPt, s.align, s.border]);
        const match = doc.styles.find((s) => signature(s) === signature(style));
        if (!match) doc.styles.push(style);
        mapped.set(key, (match ?? style).id);
      }
      cell.style = mapped.get(key);
    }
  if (doc.styles.length > 256 || g.cells.length > 100000) throw new GridError('LIMIT');
}
export function extendArea(source: Selection, to: Point) {
  const a = rectangle(source.start, source.end);
  const y = Math.max(a.top - to.r, to.r - a.bottom),
    x = Math.max(a.left - to.c, to.c - a.right);
  if (inside(a, to)) return source;
  return {
    start: {
      r: y >= x ? Math.min(to.r, a.top) : a.top,
      c: x > y ? Math.min(to.c, a.left) : a.left,
    },
    end: {
      r: y >= x ? Math.max(to.r, a.bottom) : a.bottom,
      c: x > y ? Math.max(to.c, a.right) : a.right,
    },
  };
}
