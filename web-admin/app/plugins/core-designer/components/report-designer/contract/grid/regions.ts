import type { GridLayout, GridRegion } from '../report';
import { Coordinates, GridError, rectangle, type Point } from './coordinates';
export type Rect = ReturnType<typeof rectangle>;
export const inside = (a: Rect, p: Point) =>
  p.r >= a.top && p.r <= a.bottom && p.c >= a.left && p.c <= a.right;
const overlap = (a: Rect, b: Rect) =>
  a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
export function frames(g: GridLayout) {
  return (g.regions ?? []).map((f) => ({
    ...f,
    top: g.rows.findIndex((r) => r.id === f.firstRow),
    bottom: g.rows.findIndex((r) => r.id === f.lastRow),
    left: g.columns.findIndex((c) => c.id === f.firstColumn),
    right: g.columns.findIndex((c) => c.id === f.lastColumn),
  }));
}
export function validateFrames(g: GridLayout, idx: Coordinates) {
  const zones = frames(g);
  if (!zones.length) return;
  if (zones.length > 24) throw new GridError('LIMIT');
  const ownsRows = (z: (typeof zones)[number]) => z.lanes > 1 && z.top !== z.bottom;
  for (const z of zones) {
    if (
      (z.laneHeaderRows ?? 0) > g.repeatHeaderRows ||
      (!!z.laneHeaderRows &&
        (z.lanes === 1 ||
          zones.some(
            (other) =>
              other !== z &&
              !!other.laneHeaderRows &&
              z.left <= other.right &&
              z.right >= other.left,
          ))) ||
      z.left < 0 ||
      z.top < g.repeatHeaderRows ||
      z.left > z.right ||
      z.top > z.bottom ||
      (z.lanes > 1 &&
        (z.bottom - z.top >= 32 ||
          (z.bottom !== z.top &&
            g.cells.some((c) => {
              const q = idx.point(c.id);
              return (
                q.r >= z.top &&
                q.r <= z.bottom &&
                !zones.some(
                  (peer) => peer.top === z.top && peer.bottom === z.bottom && inside(peer, q),
                )
              );
            })))) ||
      zones.some(
        (other) =>
          other !== z &&
          (overlap(z, other) ||
            ((ownsRows(z) || ownsRows(other)) &&
              z.top <= other.bottom &&
              z.bottom >= other.top &&
              !(
                ownsRows(z) &&
                ownsRows(other) &&
                z.top === other.top &&
                z.bottom === other.bottom
              ))),
      )
    )
      throw new GridError('REGION');
    for (const b of g.analytics?.bands ?? [])
      if (
        g.rows.findIndex((r) => r.id === b.firstRow) <= z.bottom &&
        g.rows.findIndex((r) => r.id === b.lastRow) >= z.top
      )
        throw new GridError('REGION');
    for (const m of g.merges) {
      const { r: top, c: left } = idx.point(m.anchor);
      const a = { top, left, right: left + m.columnSpan - 1, bottom: top + m.rowSpan - 1 };
      if (
        z.laneHeaderRows &&
        top < g.repeatHeaderRows &&
        a.bottom >= g.repeatHeaderRows - z.laneHeaderRows &&
        left <= z.right &&
        a.right >= z.left &&
        (top < g.repeatHeaderRows - z.laneHeaderRows ||
          a.bottom >= g.repeatHeaderRows ||
          left < z.left ||
          a.right > z.right)
      )
        throw new GridError('REGION');
      if (z.lanes > 1 && z.top !== z.bottom && overlap(z, a) && m.rowSpan > 1)
        throw new GridError('REGION');
      if (
        overlap(z, a) &&
        (!inside(z, { r: top, c: left }) || !inside(z, { r: a.bottom, c: a.right }))
      )
        throw new GridError('REGION');
    }
  }
  const owner = (id: string) => zones.find((z) => inside(z, idx.point(id)));
  for (const c of g.cells)
    for (const parent of Object.values(c.scope))
      if (parent.mode === 'explicit' && owner(parent.cell) !== owner(c.id))
        throw new GridError('REGION');
}
export function defineRegion(
  g: GridLayout,
  r: Rect,
  lanes: number,
  flow: GridRegion['flow'],
  id: string,
  laneHeaderRows = 0,
) {
  const existing = frames(g).find(
    (f) => f.top === r.top && f.left === r.left && f.right === r.right && f.bottom === r.bottom,
  );
  if (existing) {
    Object.assign(g.regions!.find((z) => z.id === existing.id)!, { lanes, flow, laneHeaderRows });
    return;
  }
  (g.regions ??= []).push({
    id,
    firstRow: g.rows[r.top].id,
    lastRow: g.rows[r.bottom].id,
    firstColumn: g.columns[r.left].id,
    lastColumn: g.columns[r.right].id,
    lanes,
    ...(laneHeaderRows ? { laneHeaderRows } : {}),
    flow,
  });
}
