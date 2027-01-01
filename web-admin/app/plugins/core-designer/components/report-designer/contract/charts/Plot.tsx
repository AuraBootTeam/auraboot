import { heatPlot, type HeatLayout } from './heatmap';
import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { arc, domain, intersects, rect, type Box, type Point, type Series } from './model';
import { useLabel } from '../grid/GridSetup';
const width = 600,
  height = 286;
const palette = [
  '#e59428',
  '#8058ca',
  '#df6179',
  '#2775be',
  '#639438',
  '#af6673',
  '#0f9488',
  '#7499ba',
  '#a66f29',
  '#3350a2',
];
const short = (v: string, n = 10) => (v.length > n ? v.slice(0, n - 1) + '…' : v);
const format = (v: number) =>
  new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 }).format(v);
import { advanced, advancedPlot } from './Advanced';
import type { NativeChart } from '../report';
export type PaperPlot = {
  shape: string;
  series: Series[];
  legend: boolean;
  slices?: { label: string; color: string; share: string }[];
  total?: string;
  scales?: Record<string, { min: number; max: number; ticks: string[] }>;
};
type Props = {
  memberColors?: string[];
  directLabels?: boolean;
  valueLabels?: string[];
  paper?: PaperPlot;
  matrix?: HeatLayout;
  axes?: (Record<string, number> | undefined)[];
  goal?: number;
  regions?: NativeChart['regions'];
  labels: string[];
  shape: string;
  series: Series[];
  selected?: number[];
  onPick?: (index: number, seriesIndex: number) => void;
  onBrush?: (indices: number[]) => void;
  legend?: boolean;
};
export function Plot({
  memberColors,
  directLabels,
  valueLabels,
  matrix,
  labels,
  shape,
  axes,
  goal,
  regions,
  series,
  selected = [],
  onPick,
  onBrush,
  legend = true,
  paper,
}: Props) {
  const t = useLabel();
  const [hover, setHover] = useState<{ text: string; pos: Point }>();
  const [brush, draw] = useState<Box>();
  const start = useRef<Point | undefined>(undefined),
    suppress = useRef(false);
  const targets: { index: number; box: Box }[] = [];
  const n = labels.length,
    polar = ['pie', 'donut'].includes(shape),
    horizontal = shape === 'horizontalBar';
  const point = (e: PointerEvent<SVGSVGElement>) =>
    new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
  const end = (e: PointerEvent<SVGSVGElement>) => {
    if (!start.current) return;
    const area = rect(start.current, point(e));
    start.current = undefined;
    draw(undefined);
    if (Math.max(area.w, area.h) < 5) return;
    suppress.current = true;
    onBrush?.(
      [...new Set(targets.filter((m) => intersects(area, m.box)).map((m) => m.index))].sort(
        (a, b) => a - b,
      ),
    );
  };
  function mark(i: number, s: Series, box: Box, node: ReactNode) {
    targets.push({ index: i, box });
    const regionName = regions?.find((r) => r.key === labels[i])?.label;
    const route = shape === 'flow' ? axes?.[i] : undefined;
    const text =
      (regionName ? regionName + ' · ' : '') +
      labels[i] +
      (route ? ' · ' + route.x + ', ' + route.y + ' → ' + route.toX + ', ' + route.toY : '') +
      ' · ' +
      s.label +
      ' ' +
      (valueLabels?.[i] ?? s.values[i] ?? '—');
    const focus = () => setHover({ text, pos: { x: box.x + box.w / 2, y: box.y } });
    return (
      <g
        key={i}
        role="button"
        tabIndex={0}
        aria-label={text}
        aria-pressed={selected.includes(i)}
        data-mark={i}
        onFocus={focus}
        onBlur={() => setHover(undefined)}
        onPointerEnter={focus}
        onPointerLeave={() => setHover(undefined)}
        onClick={() => {
          if (!suppress.current) onPick?.(i, series.indexOf(s));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onPick?.(i, series.indexOf(s));
          }
        }}
        opacity={!selected.length || selected.includes(i) ? 1 : 0.26}
        className="cursor-pointer outline-offset-2 hover:brightness-110"
      >
        {node}
      </g>
    );
  }
  function sectors(s: Series) {
    const values = s.values.map((v) => Number(v)),
      sum = values.reduce((a, b) => a + b, 0);
    if (values.some((v) => v < 0) || !(sum > 0))
      return (
        <text x={300} y={140} textAnchor="middle">
          {t('扇区需要非负值且合计大于零', 'Pie requires a positive total and non-negative values')}
        </text>
      );
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const base = rgb(s.color);
    const colors = palette.filter(
      (color) => Math.hypot(...rgb(color).map((v, i) => v - base[i])) > 56,
    );
    const center = legend ? 202 : 300;
    let angle = -Math.PI / 2;
    return (
      <>
        {shape === 'donut' && (
          <text
            x={center}
            y={147}
            textAnchor="middle"
            fontSize={paper?.total ? Math.min(22, 160 / paper.total.length) : 22}
            fontWeight="600"
          >
            {paper?.total ?? format(sum)}
          </text>
        )}
        {values.map((v, i) => {
          const a = angle,
            b = (angle += (v / sum) * Math.PI * 2),
            mid = (a + b) / 2;
          const slice = paper?.slices?.[i];
          const color =
            slice?.color ?? memberColors?.[i] ?? (i ? colors[(i - 1) % colors.length] : s.color);
          return (
            <g key={i}>
              {v > 0 &&
                mark(
                  i,
                  s,
                  { x: center - 6 + Math.cos(mid) * 88, y: 134 + Math.sin(mid) * 88, w: 12, h: 12 },
                  <path
                    transform={`translate(${center},140)`}
                    d={arc(a, b, shape === 'donut' ? 66 : 0, 120)}
                    fill={color}
                    stroke="white"
                    strokeWidth={2}
                  />,
                )}
              {legend && (slice || i < 9) && (
                <g
                  data-sector={i}
                  transform={'translate(370,' + (36 + i * 26) + ')'}
                  onClick={() => {
                    if (!suppress.current) onPick?.(i, series.indexOf(s));
                  }}
                  className="cursor-pointer"
                >
                  <circle r={5} fill={color} />
                  <text x={12} y={4}>
                    {slice?.label ?? short(labels[i], 13)}
                  </text>
                  <text x={204} y={4} textAnchor="end" fontWeight="600">
                    {slice?.share ?? ((100 * v) / sum).toFixed(1) + '%'}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </>
    );
  }
  function cartesian() {
    const left = horizontal ? 110 : 60,
      right = series.some((s) => s.axis === 'right') ? 542 : 580,
      top = legend ? 42 : 18,
      bottom = 252;
    const span = horizontal ? right - left : bottom - top,
      step = (horizontal ? bottom - top : right - left) / n;
    const axes = ['left', ...(right === 542 ? ['right'] : [])];
    const bars = series.filter((s) => s.mark === 'bar' || horizontal);
    const bw = Math.min(
      directLabels && !horizontal ? 104 : Infinity,
      (step * 0.68) / Math.max(1, bars.length),
    );
    return (
      <>
        {axes.map((axis) => {
          const frozen = paper?.scales?.[axis];
          const { min, max } = frozen ?? domain(series, axis);
          return [0, 1, 2, 3, 4].map((k) => {
            const f = k / 4,
              y = bottom - span * f,
              x = left + span * f;
            return (
              <g key={axis + k}>
                {axis === 'left' && (
                  <line
                    x1={horizontal ? x : left}
                    y1={horizontal ? top : y}
                    x2={horizontal ? x : right}
                    y2={horizontal ? bottom : y}
                    stroke="#e2e8f0"
                  />
                )}
                <text
                  x={horizontal ? x : axis === 'left' ? left - 9 : right + 9}
                  y={horizontal ? bottom + 19 : y + 4}
                  textAnchor={horizontal ? 'middle' : axis === 'left' ? 'end' : 'start'}
                  fill="#64748b"
                >
                  {frozen?.ticks[k] ?? format(min + (max - min) * f)}
                </text>
              </g>
            );
          });
        })}
        {labels.map(
          (name, i) =>
            i % Math.ceil(n / 8) === 0 && (
              <text
                key={i}
                x={horizontal ? left - 8 : left + step * (i + 0.5)}
                y={horizontal ? top + step * (i + 0.5) + 4 : bottom + 20}
                textAnchor={horizontal ? 'end' : 'middle'}
              >
                {short(name, horizontal ? 12 : Math.min(14, Math.max(4, Math.floor(step / 8))))}
              </text>
            ),
        )}
        {series.map((s, j) => {
          const side = s.axis ?? 'left';
          const { min, max } = paper?.scales?.[side] ?? domain(series, side);
          const scale = (v: number) =>
            horizontal
              ? left + (span * (v - min)) / (max - min)
              : bottom - (span * (v - min)) / (max - min);
          const origin = scale(0);
          const points = s.values.map((v, i) => ({
            x: left + step * (i + 0.5),
            y: scale(Number(v)),
            v,
          }));
          const path = points
            .map((p, i) =>
              p.v === null ? '' : (i && points[i - 1].v != null ? 'L' : 'M') + p.x + ' ' + p.y,
            )
            .join(' ');
          return (
            <g key={j}>
              {legend && (
                <g
                  transform={'translate(' + (left + (j * (right - left)) / series.length) + ',17)'}
                >
                  <circle r={5} fill={s.color} />
                  <text x={10} y={4}>
                    {paper ? s.label : short(s.label, Math.max(3, Math.floor(48 / series.length)))}
                  </text>
                </g>
              )}
              {!bars.includes(s) && (
                <>
                  {s.mark === 'area' &&
                    points
                      .slice(1)
                      .map(
                        (p, i) =>
                          p.v != null &&
                          points[i].v != null && (
                            <polygon
                              key={i}
                              points={[
                                points[i].x,
                                origin,
                                points[i].x,
                                points[i].y,
                                p.x,
                                p.y,
                                p.x,
                                origin,
                              ].join(' ')}
                              fill={s.color}
                              opacity={0.12}
                            />
                          ),
                      )}
                  <path d={path} stroke={s.color} strokeWidth={3} fill="none" />
                </>
              )}
              {points.map(({ x, y, v }, i) => {
                if (v == null) return null;
                if (!bars.includes(s))
                  return mark(
                    i,
                    s,
                    { x: x - 6, y: y - 6, w: 12, h: 12 },
                    <circle cx={x} cy={y} r={6} fill={s.color} stroke="#fff" strokeWidth={2} />,
                  );
                const offset = step * i + (step - bw * bars.length) / 2 + bars.indexOf(s) * bw;
                const box = horizontal
                  ? {
                      x: Math.min(y, origin),
                      y: top + offset,
                      w: Math.max(2, Math.abs(origin - y)),
                      h: bw,
                    }
                  : {
                      x: left + offset,
                      y: Math.min(y, origin),
                      w: bw,
                      h: Math.max(2, Math.abs(origin - y)),
                    };
                return mark(
                  i,
                  s,
                  box,
                  <>
                    {' '}
                    <rect
                      x={box.x}
                      y={box.y}
                      width={box.w}
                      height={box.h}
                      fill={memberColors?.[i] ?? s.color}
                      rx={Math.min(5, bw / 3)}
                    />
                    {directLabels && !horizontal && n <= 7 && (
                      <text
                        x={box.x + box.w / 2}
                        y={Math.max(13, box.y - 6)}
                        fontSize="13"
                        fontWeight="600"
                        textAnchor="middle"
                        fill="currentColor"
                      >
                        {(valueLabels?.[i] ?? String(s.values[i])).length <= 10
                          ? (valueLabels?.[i] ?? s.values[i])
                          : format(Number(s.values[i]))}
                      </text>
                    )}
                  </>,
                );
              })}
            </g>
          );
        })}
      </>
    );
  }
  if (!n || !series.length)
    return (
      <div className="grid h-48 place-items-center text-slate-500">
        {t('当前筛选无数据', 'No matching data')}
      </div>
    );
  return (
    <svg
      data-testid="native-plot"
      data-shape={shape}
      viewBox={
        '0 0 ' +
        width +
        ' ' +
        (polar && legend && paper?.slices?.length ? Math.max(height, 30 + n * 26) : height)
      }
      className="block h-full w-full touch-pan-y text-slate-700 select-none"
      fill="currentColor"
      fontSize={13}
      onPointerDown={(e) => {
        suppress.current = false;
        if (e.button === 0 && onBrush && e.pointerType !== 'touch') {
          start.current = point(e);
          setHover(undefined);
        }
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const area = rect(start.current, point(e));
        if (Math.max(area.w, area.h) > 4) {
          e.currentTarget.setPointerCapture(e.pointerId);
          draw(area);
        }
      }}
      onPointerUp={end}
      onPointerCancel={() => {
        start.current = undefined;
        draw(undefined);
      }}
      onLostPointerCapture={() => {
        draw(undefined);
        start.current = undefined;
      }}
      onPointerLeave={() => {
        if (!brush) start.current = undefined;
        setHover(undefined);
      }}
    >
      {matrix
        ? heatPlot(matrix, series[0], mark, t('无记录', 'No records'))
        : advanced.includes(shape)
          ? advancedPlot(
              shape,
              series[0],
              labels,
              mark,
              axes,
              goal,
              regions,
              t('缺失或无效', 'Missing or invalid'),
            )
          : polar
            ? sectors(series[0])
            : cartesian()}
      {brush && (
        <rect
          x={brush.x}
          y={brush.y}
          width={brush.w}
          height={brush.h}
          fill="#2563eb"
          fillOpacity=".12"
          stroke="#2563eb"
          strokeDasharray="5 3"
          pointerEvents="none"
        />
      )}
      {hover && !brush && (
        <g
          pointerEvents="none"
          transform={
            'translate(' +
            Math.min(330, Math.max(6, hover.pos.x - 98)) +
            ',' +
            Math.max(3, hover.pos.y - 39) +
            ')'
          }
        >
          <rect width={264} height={30} fill="#0f172a" rx={6} />
          <text x={12} y={20} fill="white">
            {short(hover.text, 31)}
          </text>
        </g>
      )}
    </svg>
  );
}
