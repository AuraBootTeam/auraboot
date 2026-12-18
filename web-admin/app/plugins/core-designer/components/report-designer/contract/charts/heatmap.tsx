import type { ReactNode } from 'react';
import Decimal from 'decimal.js';
import { project, type Chart, type Key, type Selection, type Box, type Series } from './model';
const span = 6;
type Pair = [Key, Key];
export type HeatLayout = {
  rows: string[];
  columns: string[];
  positions: [number, number][];
  limit: string;
  negative?: boolean;
};

// Keep one entry per populated tuple, including explicit nulls. Only the
// visible tile needs a rectangular grid, even for sparse high-cardinality axes.
export function heatPage(
  chart: Chart,
  path: Key[],
  selection: Selection | undefined,
  rowPage: number,
  columnPage: number,
  name: (key: Key) => string,
) {
  const rows = new Map<Key, number>(),
    cols = new Map<Key, number>(),
    pairs = new Map<string, Pair>();
  const values = project(chart, path, selection, (leaf) => {
    const pair: Pair = [leaf.path[path.length], leaf.path[path.length + 1]];
    const id = JSON.stringify(pair);
    pairs.set(id, pair);
    if (!rows.has(pair[0])) rows.set(pair[0], rows.size);
    if (!cols.has(pair[1])) cols.set(pair[1], cols.size);
    return id;
  });
  const axis = (keys: Map<Key, number>, page: number) => {
    const pages = Math.max(1, Math.ceil(keys.size / span));
    const current = Math.min(page, pages - 1);
    const start = current * span;
    return {
      current,
      pages,
      start,
      labels: Array.from(keys.keys())
        .slice(start, start + span)
        .map(name),
    };
  };
  const vertical = axis(rows, rowPage),
    horizontal = axis(cols, columnPage);
  const positions: [number, number][] = [];
  let limit = new Decimal(0),
    negative = false;
  const cells = values.flatMap((item) => {
    const pair = pairs.get(item.key!)!;
    const row = rows.get(pair[0])! - vertical.start,
      col = cols.get(pair[1])! - horizontal.start;
    if (item.value !== null) {
      const v = new Decimal(item.value);
      if (v.lt(0)) negative = true;
      if (v.abs().gt(limit)) limit = v.abs();
    }
    if (row < 0 || row >= span || col < 0 || col >= span) return [];
    positions.push([row, col]);
    return [{ ...item, key: pair[0], pair }];
  });
  return {
    cells,
    count: values.length,
    vertical,
    horizontal,
    layout: {
      rows: vertical.labels,
      columns: horizontal.labels,
      positions,
      limit: limit.toString(),
      negative,
    },
  };
}

const short = (s: string, width: number) => {
  const chars = Array.from(s);
  let used = 0;
  for (const [i, ch] of chars.entries()) {
    used += ch.codePointAt(0)! > 255 ? 14 : 8;
    if (used > width) return chars.slice(0, Math.max(0, i - 1)).join('') + '…';
  }
  return s;
};
const number = (s: string) => {
  const v = new Decimal(s);
  const text = v.toString();
  return text.length <= 8 ? text : v.toExponential(2);
};
export function heatPlot(
  layout: HeatLayout,
  series: Series,
  mark: (i: number, s: Series, b: Box, node: ReactNode) => ReactNode,
  missing: string,
) {
  const { rows, columns, positions, negative } = layout;
  const limit = new Decimal(layout.limit);
  const w = 480 / Math.max(1, columns.length),
    h = 222 / Math.max(1, rows.length);
  const index = new Map(positions.map(([r, c], i) => [r * span + c, i]));
  return (
    <g data-testid="heat-matrix">
      {columns.map((label, i) => (
        <text key={i} x={110 + (i + 0.5) * w} y={23} textAnchor="middle" fontWeight={600}>
          <title>{label}</title>
          {short(label, w - 6)}
        </text>
      ))}
      {rows.map((label, r) => (
        <g key={r}>
          <text x={101} y={34 + (r + 0.5) * h + 5} textAnchor="end" fontWeight={600}>
            <title>{label}</title>
            {short(label, 96)}
          </text>
          {columns.map((_, c) => {
            const x = 110 + c * w + 2,
              y = 34 + r * h + 2;
            const i = index.get(r * span + c);
            const box = { x, y, w: w - 4, h: h - 4 };
            if (i === undefined)
              return (
                <rect
                  key={'gap' + c}
                  data-empty="true"
                  x={x}
                  y={y}
                  width={box.w}
                  height={box.h}
                  rx={4}
                  fill="#f1f5f9"
                >
                  <title>{missing}</title>
                </rect>
              );
            const raw = series.values[i];
            const v = new Decimal(raw ?? 0);
            const alpha = limit.isZero() ? 0.12 : 0.12 + 0.88 * v.abs().div(limit).toNumber();
            const fill = raw === null ? '#ffffff' : v.lt(0) ? '#b8433e' : series.color;
            const brightness = [0.299, 0.587, 0.114].reduce(
              (sum, weight, index) =>
                sum + weight * parseInt(fill.slice(index * 2 + 1, index * 2 + 3), 16),
              0,
            );
            return mark(
              i,
              series,
              box,
              <>
                <rect
                  x={x}
                  y={y}
                  width={box.w}
                  height={box.h}
                  rx={4}
                  fill={fill}
                  fillOpacity={alpha}
                  stroke={raw === null ? '#94a3b8' : 'none'}
                  strokeDasharray="4 3"
                />
                <text
                  x={x + box.w / 2}
                  y={y + box.h / 2 + 5}
                  textAnchor="middle"
                  fill={brightness * alpha + 255 * (1 - alpha) < 145 ? 'white' : '#172943'}
                  fontSize={w < 90 ? 12 : 14}
                  fontWeight={600}
                >
                  {raw === null ? '—' : number(raw)}
                </text>
              </>,
            );
          })}
        </g>
      ))}
      {!limit.isZero() && (
        <g fontSize={12}>
          <text x={negative ? 288 : 330} y={277} textAnchor="end">
            {negative ? '−' + number(layout.limit) : '0'}
          </text>
          {Array.from({ length: 10 }, (_, i) => (
            <rect
              key={i}
              x={(negative ? 300 : 340) + i * 16}
              y={267}
              width={16}
              height={9}
              fill={negative && i < 5 ? '#b8433e' : series.color}
              fillOpacity={0.12 + 0.88 * (negative ? Math.abs(i - 4.5) / 4.5 : i / 9)}
            />
          ))}
          <text x={negative ? 470 : 510} y={277}>
            {number(layout.limit)}
          </text>
        </g>
      )}
    </g>
  );
}
