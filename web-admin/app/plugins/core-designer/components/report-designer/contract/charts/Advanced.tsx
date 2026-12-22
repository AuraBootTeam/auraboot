import { projectPaths, separateRoutes, validPoint as geo } from './geography';
import type { ReactNode } from 'react';
import type { NativeChart } from '../report';
import type { Box, Series } from './model';
type XY = [number, number];
type Metric = Record<string, number> | undefined;
export const advanced = [
  'scatter',
  'bubble',
  'radar',
  'funnel',
  'waterfall',
  'heatmap',
  'gauge',
  'region',
  'track',
  'flow',
];
const format = (n: number) =>
  new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 }).format(n);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const short = (v: string) => (v.length <= 12 ? v : v.slice(0, 11) + '…');
const box = (x: number, y: number, r: number) => ({ x: x - r, y: y - r, w: r * 2, h: r * 2 });
function scale(values: number[], a: number, b: number) {
  const min = Math.min(...values),
    max = Math.max(...values);
  const divisor = Math.max(Math.abs(min), Math.abs(max), 1);
  return (v: number) =>
    max === min
      ? (a + b) / 2
      : a + ((v / divisor - min / divisor) / (max / divisor - min / divisor)) * (b - a);
}
export function advancedPlot(
  shape: string,
  s: Series,
  labels: string[],
  mark: (i: number, s: Series, b: Box, node: ReactNode) => ReactNode,
  axes: Metric[] = [],
  goal = 100,
  regions: NativeChart['regions'] = [],
  missing = '',
) {
  const values = s.values.map((v) => (v === null ? NaN : Number(v)));
  const rows = values.flatMap((v, i) =>
    finite(v) ? [{ i, v, key: labels[i], a: axes[i] ?? {} }] : [],
  );
  const color = s.color,
    abs = Math.max(...rows.map((r) => Math.abs(r.v)), 0) || 1;
  const heat = (v: number) => (v < 0 ? '#c14d39' : color);
  const intensity = (v: number) => 0.16 + (0.84 * Math.abs(v)) / abs;
  const notice = (n: number) =>
    n > 0 ? (
      <text x={590} y={282} textAnchor="end" fontSize={11} fill="#a34720">
        {missing} {n}
      </text>
    ) : null;
  const dots = (i: number, x: number, y: number, r: number, v: number) =>
    mark(
      i,
      s,
      box(x, y, r),
      <>
        <circle
          cx={x}
          cy={y}
          r={r}
          fill={heat(v)}
          fillOpacity={0.82}
          stroke="white"
          strokeWidth={1.5}
        />
        <text x={x} y={Math.max(12, y - r - 4)} fontSize={11} textAnchor="middle">
          {short(labels[i])}
        </text>
      </>,
    );
  if (shape === 'scatter' || shape === 'bubble') {
    const valid = rows.filter(
      ({ a }) => finite(a.x) && (shape === 'scatter' || (finite(a.size) && a.size >= 0)),
    );
    const xs = valid.map(({ a }) => a.x),
      ys = valid.map((r) => r.v),
      X = scale(xs, 66, 542),
      Y = scale(ys, 225, 54),
      max = Math.max(1, ...valid.map((r) => r.a.size ?? 0));
    return (
      <>
        <path d="M51 24 V239 H566" fill="none" stroke="#94a3b8" />
        {valid.length > 0 &&
          [...new Set([Math.min(...xs), Math.max(...xs)])].map((x) => (
            <text key={x} x={X(x)} y={260} textAnchor="middle">
              {format(x)}
            </text>
          ))}
        {valid.length > 0 &&
          [...new Set([Math.min(...ys), Math.max(...ys)])].map((y) => (
            <g key={y}>
              <path d={'M51 ' + Y(y) + ' H566'} stroke="#e2e8f0" />
              <text x={45} y={Y(y) + 4} textAnchor="end">
                {format(y)}
              </text>
            </g>
          ))}
        {valid
          .sort((a, b) => (b.a.size ?? 0) - (a.a.size ?? 0))
          .map((r) =>
            dots(
              r.i,
              X(r.a.x),
              Y(r.v),
              shape === 'bubble' ? 4 + 22 * Math.sqrt(r.a.size / max) : 7,
              r.v,
            ),
          )}
        {notice(labels.length - valid.length)}
      </>
    );
  }
  if (shape === 'region' || shape === 'track' || shape === 'flow') {
    const area = shape === 'region' && regions.length > 0;
    const valid = rows.filter(({ key, a }) =>
      area
        ? regions.some((r) => r.key === key)
        : geo(a.x, a.y) &&
          (shape !== 'flow' || geo(a.toX, a.toY)) &&
          (shape !== 'track' || finite(a.order)),
    );
    if (shape === 'track') valid.sort((a, b) => a.a.order - b.a.order || a.i - b.i);
    const projected = projectPaths(
      area
        ? regions.flatMap((r) => r.rings)
        : shape === 'track'
          ? [valid.map(({ a }) => [a.x, a.y])]
          : valid.map(({ a }) =>
              shape === 'flow'
                ? [
                    [a.x, a.y],
                    [a.toX, a.toY],
                  ]
                : [[a.x, a.y]],
            ),
      area ? regions.flatMap((r, i) => r.rings.map(() => i)) : undefined,
    );
    const paths = shape === 'flow' ? separateRoutes(projected) : projected;
    let cursor = 0;
    const boundaries = area
      ? regions.map((r) => ({
          key: r.key,
          label: r.label,
          rings: r.rings.map(() => paths[cursor++]),
        }))
      : [];
    const path = (r: (typeof boundaries)[number]) =>
      r.rings.map((ring) => 'M' + ring.map((point) => point.join(',')).join('L') + 'Z').join('');
    const line = shape === 'track' ? paths[0].map((point) => point.join(',')).join(' ') : '';
    return (
      <>
        <rect x={4} y={5} width={592} height={260} rx={10} fill="#eef6f9" />
        {[1, 2, 3, 4, 5].map((j) => (
          <path
            key={j}
            d={'M' + j * 100 + ' 5V265 M4 ' + j * 44 + 'H596'}
            stroke="#dcebed"
            fill="none"
          />
        ))}
        {area &&
          boundaries.map((r, j) => (
            <path key={j} d={path(r)} fillRule="evenodd" fill="#cbd5e1" stroke="white" />
          ))}
        {shape === 'track' && (
          <polyline points={line} stroke={color} strokeWidth={2.5} fill="none" />
        )}
        {valid.map(({ i, key, v }, j) => {
          if (area) {
            const parts = boundaries.filter((r) => r.key === key);
            const pts = parts.flatMap((r) => r.rings.flat());
            const xs = pts.map((p) => p[0]),
              ys = pts.map((p) => p[1]),
              x = Math.min(...xs),
              y = Math.min(...ys),
              w = Math.max(...xs) - x,
              h = Math.max(...ys) - y;
            return mark(
              i,
              s,
              { x, y, w, h },
              <>
                <path
                  d={parts.map(path).join('')}
                  fillRule="evenodd"
                  fill={heat(v)}
                  fillOpacity={intensity(v)}
                  stroke="white"
                />
                <text
                  x={x + w / 2}
                  y={y + h / 2}
                  textAnchor="middle"
                  fill={intensity(v) > 0.65 ? 'white' : '#18324d'}
                >
                  {short(parts[0].label ?? key)}
                </text>
              </>,
            );
          }
          const [x, y] = shape === 'track' ? paths[0][j] : paths[j][0];
          if (shape === 'flow') {
            const [tx, ty] = paths[j][1],
              angle = (Math.atan2(ty - y, tx - x) * 180) / Math.PI,
              scale = Math.min(1, Math.hypot(tx - x, ty - y) / 24);
            return mark(
              i,
              s,
              box(x, y, 10),
              <>
                <line
                  x1={x}
                  y1={y}
                  x2={tx}
                  y2={ty}
                  stroke={heat(v)}
                  strokeWidth={scale * (2 + (6 * Math.abs(v)) / abs)}
                  opacity={0.65}
                />
                <circle cx={x} cy={y} r={scale === 0 ? 6 : 6 * scale} fill={heat(v)} />
                <path
                  transform={
                    'translate(' + tx + ' ' + ty + ') rotate(' + angle + ') scale(' + scale + ')'
                  }
                  d="M0 0L-14 7L-14 -7Z"
                  fill={heat(v)}
                />
                <text x={x} y={y - 12} textAnchor="middle">
                  {short(key)}
                </text>
              </>,
            );
          }
          if (shape === 'track')
            return mark(
              i,
              s,
              box(x, y, 12),
              <>
                <circle cx={x} cy={y} r={11} fill={color} />
                <text x={x} y={y + 4} textAnchor="middle" fill="white">
                  {j + 1}
                </text>
                <text x={x} y={y - 16} textAnchor="middle">
                  {short(key)}
                </text>
              </>,
            );
          return dots(i, x, y, 5 + 14 * Math.sqrt(Math.abs(v) / abs), v);
        })}
        {notice(labels.length - valid.length)}
      </>
    );
  }
  if (shape === 'radar') {
    const count = Math.max(3, labels.length),
      mixed = rows.some((r) => r.v < 0);
    const pt = (i: number, d: number): XY => [
      300 + Math.sin((2 * Math.PI * i) / count) * d,
      142 - Math.cos((2 * Math.PI * i) / count) * d,
    ];
    const point = (i: number, v: number) => pt(i, 5 + 95 * (mixed ? (v / abs + 1) / 2 : v / abs));
    return (
      <>
        {[29, 52, 76, 100].map((d) => (
          <polygon
            key={d}
            fill="none"
            stroke={mixed && d === 52 ? '#94a3b8' : '#dbe4ee'}
            points={Array.from({ length: count }, (_, i) => pt(i, d).join(',')).join(' ')}
          />
        ))}
        {rows.length === count && (
          <polygon
            points={rows.map((r) => point(r.i, r.v).join(',')).join(' ')}
            stroke={color}
            strokeWidth={2}
            fill={color}
            fillOpacity={0.16}
          />
        )}
        {rows.map(({ i, v, key }) => {
          const [x, y] = point(i, v),
            [a, b] = pt(i, 120);
          return mark(
            i,
            s,
            box(x, y, 8),
            <>
              <circle cx={x} cy={y} r={5} fill={heat(v)} />
              <text x={a} y={b + 4} textAnchor={a > 315 ? 'start' : a < 285 ? 'end' : 'middle'}>
                {short(key)}
              </text>
            </>,
          );
        })}
        {notice(labels.length - rows.length)}
      </>
    );
  }
  if (shape === 'funnel') {
    const valid = rows.filter((r) => r.v >= 0),
      h = 240 / Math.max(1, valid.length);
    return (
      <>
        {valid.map(({ i, v, key }, j) => {
          const y = 9 + j * h,
            w = (175 * v) / abs,
            next = (175 * (valid[j + 1]?.v ?? v)) / abs;
          return mark(
            i,
            s,
            { x: 210 - w, y, w: w * 2, h },
            <>
              <polygon
                points={[
                  [210 - w, y],
                  [210 + w, y],
                  [210 + next, y + h - 2],
                  [210 - next, y + h - 2],
                ]
                  .map((p) => p.join(','))
                  .join(' ')}
                fill={color}
                opacity={1 - (0.6 * j) / valid.length}
              />
              <text x={400} y={y + h / 2 + 4}>
                {short(key)} · {format(v)}
              </text>
            </>,
          );
        })}
        {notice(labels.length - valid.length)}
      </>
    );
  }
  if (shape === 'waterfall') {
    let acc = 0;
    const totals = rows.map((r) => {
      const start = acc;
      acc += r.v / abs;
      return { ...r, start, end: acc };
    });
    const Y = scale([0, ...totals.map((r) => r.end)], 228, 42),
      w = 548 / (rows.length + 1);
    return (
      <>
        <line x1={16} y1={Y(0)} x2={582} y2={Y(0)} stroke="#94a3b8" />
        {totals.map(({ start, end, i, key, v }, j) => {
          const x = 22 + w * j,
            y = Math.min(Y(start), Y(end)),
            h = Math.max(2, Math.abs(Y(start) - Y(end)));
          return mark(
            i,
            s,
            { x, y, w: w * 0.75, h },
            <>
              <rect x={x} y={y} width={w * 0.75} height={h} fill={heat(v)} rx={2} />
              <path
                d={'M' + (x + w * 0.75) + ' ' + Y(end) + ' h' + w * 0.25}
                stroke="#64748b"
                strokeDasharray="3 2"
              />
              <text x={x + w * 0.375} y={y - 5} textAnchor="middle" fontSize={11}>
                {format(v)}
              </text>
              <text x={x + w * 0.375} y={252} textAnchor="middle">
                {short(key)}
              </text>
            </>,
          );
        })}
        <rect
          x={22 + w * rows.length}
          width={w * 0.75}
          y={Math.min(Y(0), Y(acc))}
          height={Math.abs(Y(acc) - Y(0))}
          fill="#334155"
        />
        <text x={22 + w * (rows.length + 0.375)} y={252} textAnchor="middle">
          Σ
        </text>
        {notice(labels.length - rows.length)}
      </>
    );
  }
  const cols = Math.min(4, labels.length),
    w = 576 / cols,
    h = 250 / Math.ceil(labels.length / cols);
  return (
    <>
      {rows.map(({ i, key, v }) => {
        const x = 12 + (i % cols) * w,
          y = 9 + Math.floor(i / cols) * h,
          cx = x + w / 2,
          cy = y + h / 2;
        const r = Math.min(w * 0.4, h * 0.56),
          frac = Math.min(1, Math.max(0, v / goal));
        return mark(
          i,
          s,
          { x, y, w, h },
          shape === 'gauge' ? (
            <>
              <rect x={x} y={y} width={w} height={h} fill="transparent" />
              <path
                d={'M' + (cx - r) + ' ' + cy + 'a' + r + ' ' + r + ' 0 0 1 ' + r * 2 + ' 0'}
                fill="none"
                stroke="#e2e8f0"
                strokeWidth={8}
              />
              <path
                d={'M' + (cx - r) + ' ' + cy + 'a' + r + ' ' + r + ' 0 0 1 ' + r * 2 + ' 0'}
                pathLength={1}
                strokeDasharray={frac + ' 1'}
                fill="none"
                stroke={heat(v)}
                strokeWidth={8}
              />
              <text x={cx} y={cy} textAnchor="middle">
                {format(v)} / {format(goal)}
              </text>
              <text x={cx} y={cy + 20} textAnchor="middle">
                {short(key)}
              </text>
            </>
          ) : (
            <>
              <rect
                x={x + 2}
                y={y + 2}
                width={w - 4}
                height={h - 4}
                rx={5}
                fill={heat(v)}
                fillOpacity={intensity(v)}
              />
              <text
                x={cx}
                y={cy - 3}
                textAnchor="middle"
                fill={intensity(v) > 0.65 ? 'white' : '#18324d'}
              >
                {short(key)}
                <tspan x={cx} dy={18} fontWeight="bold">
                  {format(v)}
                </tspan>
              </text>
            </>
          ),
        );
      })}
      {notice(labels.length - rows.length)}
    </>
  );
}
