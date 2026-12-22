import type { ReportStage } from '../report';
export type Frame = ReportStage['items'][number];
export function valid(items: Frame[]) {
  return items.every(
    (a, i) =>
      [a.x, a.y, a.w, a.h, a.page].every(Number.isInteger) &&
      a.x >= 0 &&
      a.y >= 0 &&
      a.w >= 6 &&
      a.h >= 4 &&
      a.x + a.w <= 24 &&
      a.y + a.h <= 16 &&
      a.page >= 1 &&
      a.page <= 12 &&
      items
        .slice(0, i)
        .every(
          (b) =>
            a.id !== b.id &&
            (a.page !== b.page ||
              a.x + a.w <= b.x ||
              b.x + b.w <= a.x ||
              a.y + a.h <= b.y ||
              b.y + b.h <= a.y),
        ),
  );
}
export function reconcile(stage: ReportStage, ids: string[]): ReportStage {
  const items = stage.items.filter((f) => ids.includes(f.id));
  for (const id of ids)
    if (!items.some((f) => f.id === id)) {
      for (let i = 0; i < 48; i++) {
        const frame = {
          id,
          page: 1 + Math.floor(i / 4),
          x: (i % 2) * 12,
          y: (Math.floor(i / 2) % 2) * 8,
          w: 12,
          h: 8,
        };
        if (valid([...items, frame])) {
          items.push(frame);
          break;
        }
      }
    }
  return { ...stage, items };
}
export function moveFrames(items: Frame[], selected: string[], patch: Partial<Frame>) {
  const anchor = items.find((f) => selected.includes(f.id));
  if (!anchor) return items;
  const dx = (patch.x ?? anchor.x) - anchor.x,
    dy = (patch.y ?? anchor.y) - anchor.y;
  const next = items.map((f) =>
    selected.includes(f.id) ? { ...f, ...patch, x: f.x + dx, y: f.y + dy } : f,
  );
  return valid(next) ? next : items;
}
export function styleFor(f: Frame) {
  return { gridColumn: f.x + 1 + ' / span ' + f.w, gridRow: f.y + 1 + ' / span ' + f.h };
}
