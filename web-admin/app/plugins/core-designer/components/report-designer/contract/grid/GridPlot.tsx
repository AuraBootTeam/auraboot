import type { GridChart, GridSeries } from '../report';

type Data = GridSeries & { values: (string | number | null)[] };
type Box = { x: number; y: number; width: number; height: number };
const compact = (text: string, n: number) =>
  Array.from(text).length <= n
    ? text
    : Array.from(text)
        .slice(0, n - 1)
        .join('') + '…';
const format = (v: number) => String(Number(v.toPrecision(4)));

export function chartGeometry(chart: GridChart, series: Data[], n: number) {
  const stacked = chart.stack === 'stacked' || chart.stack === 'percent';
  const thresholds = [chart.threshold, chart.rightThreshold];
  const axes = thresholds.map((value) => ({
    min: Math.min(0, Number(value ?? 0)),
    max: Math.max(0, Number(value ?? 0)),
  }));
  const bars = series.filter((s) => s.mark === 'bar');
  const lanes = stacked ? [...new Set(bars.map((s) => s.axis))].sort() : bars.map((s) => s.axis);
  const totals = Array.from({ length: 4 }, () => Array<number>(n).fill(0));
  const sums = totals.map((row) => row.slice());
  const lane = (s: Data, v: number) => (s.axis === 'right' ? 2 : 0) + (v < 0 ? 1 : 0);
  for (const s of bars)
    s.values.forEach((v, i) => {
      if (v != null) totals[lane(s, +v)][i] += Math.abs(+v);
    });
  const ranges = series.map((s) => {
    const axis = axes[s.axis === 'right' ? 1 : 0];
    return s.values.map((raw, i) => {
      if (raw == null) return null;
      const k = lane(s, +raw);
      const stack = stacked && s.mark === 'bar';
      const from = stack ? sums[k][i] : 0;
      const value =
        stack && chart.stack === 'percent'
          ? totals[k][i] === 0
            ? 0
            : (+raw / totals[k][i]) * 100
          : +raw;
      const to = from + value;
      if (stack) sums[k][i] = to;
      axis.min = Math.min(axis.min, to);
      axis.max = Math.max(axis.max, to);
      return { from, to, raw: String(raw) };
    });
  });
  for (const a of axes) if (a.min === a.max) a.max = 1;
  const y = (v: number, a: number) => 348 - (264 * (v - axes[a].min)) / (axes[a].max - axes[a].min);
  const guides = thresholds.flatMap((v, a) =>
    v == null
      ? []
      : [
          {
            a,
            text: (a ? 'R ' : 'L ') + compact(v, 21),
            y: y(+v, a),
            color: a ? '#7e22ce' : '#be123c',
          },
        ],
  );
  const occupied: Box[] = guides.map((g) => ({
    x: g.a ? 716 - g.text.length * 10 : 84,
    y: g.y - 11,
    width: g.text.length * 10,
    height: 22,
  }));
  const step = 632 / Math.max(1, n),
    width = (step * 0.75) / Math.max(1, lanes.length);
  series.forEach((s, j) => {
    if (s.mark !== 'line') return;
    ranges[j].forEach((r, i) => {
      if (r)
        occupied.push({
          x: 84 + step * (i + 0.5) - 7,
          y: y(r.to, s.axis === 'right' ? 1 : 0) - 7,
          width: 14,
          height: 14,
        });
    });
  });
  const marks = series.map((s, j) => {
    const slot = stacked ? lanes.indexOf(s.axis) : bars.indexOf(s);
    const a = s.axis === 'right' ? 1 : 0;
    return ranges[j].map((r, i) => {
      if (!r) return null;
      const x =
        84 + step * (i + 0.5) + (s.mark === 'bar' ? (slot + 0.5) * width - step * 0.375 : 0);
      const end = y(r.to, a),
        start = y(r.from, a);
      let label: Box | undefined;
      if (chart.labels && r.raw.length <= 62) {
        const w = r.raw.length * 10 + 6;
        const left = Math.max(84, Math.min(716 - w, x - w / 2));
        for (const d of [18, -18, 39, -39]) {
          const top = end + (r.to < r.from ? d : -d) - 10;
          if (
            top < 65 ||
            top + 20 > 362 ||
            occupied.some(
              (b) =>
                left < b.x + b.width && left + w > b.x && top < b.y + b.height && top + 20 > b.y,
            )
          )
            continue;
          label = { x: left, y: top, width: w, height: 20 };
          occupied.push(label);
          break;
        }
      }
      return { x, start, end, width, label, raw: r.raw };
    });
  });
  return { marks, guides, axes, step };
}

export function GridPlot({
  chart,
  labels,
  series,
}: {
  chart: GridChart;
  labels: string[];
  series: Data[];
}) {
  const { marks, guides, axes, step } = chartGeometry(chart, series, labels.length);
  const right = series.some((s) => s.axis === 'right') || chart.rightThreshold != null;
  return (
    <svg
      viewBox="0 24 800 370"
      className="h-full w-full"
      fontSize="15"
      role="img"
      aria-label={chart.title}
    >
      {[0, 1, 2, 3, 4].map((k) => (
        <g key={k}>
          <line x1="84" x2="716" y1={348 - k * 66} y2={348 - k * 66} stroke="#e2e8f0" />
          {axes.slice(0, right ? 2 : 1).map((a, i) => (
            <text key={i} x={i ? 722 : 78} textAnchor={i ? 'start' : 'end'} y={353 - k * 66}>
              {format(a.min + ((a.max - a.min) * k) / 4)}
            </text>
          ))}
        </g>
      ))}
      {labels.map((v, i) =>
        i % Math.ceil(70 / step) === 0 ? (
          <text key={i} x={84 + (i + 0.5) * step} y={380} textAnchor="middle">
            {compact(v, 7)}
          </text>
        ) : null,
      )}
      {series.map((s, j) => (
        <g key={j} fill={s.color}>
          <text x={16 + (j % 6) * 130} y={44 + Math.floor(j / 6) * 17}>
            {compact(s.label, 7)} {s.axis === 'right' ? '(R)' : ''}
          </text>
          {s.mark === 'line' && (
            <path
              d={marks[j]
                .map((p, i) => (p ? (marks[j][i - 1] ? 'L' : 'M') + p.x + ' ' + p.end : ''))
                .join(' ')}
              stroke={s.color}
              strokeWidth={3}
              fill="none"
            />
          )}
          {marks[j].map((p, i) =>
            !p ? null : s.mark === 'bar' ? (
              <rect
                key={i}
                x={p.x - p.width / 2}
                y={Math.min(p.start, p.end)}
                width={p.width}
                height={Math.abs(p.start - p.end)}
              />
            ) : (
              <circle key={i} cx={p.x} cy={p.end} r={5} />
            ),
          )}
        </g>
      ))}
      {guides.map((g) => (
        <g key={g.a} fill={g.color} data-testid="grid-chart-limit">
          <line
            x1={84}
            x2={716}
            y1={g.y}
            y2={g.y}
            stroke={g.color}
            strokeDasharray="7 7"
            strokeDashoffset={7 * g.a}
            strokeWidth={2}
          />
          <rect
            x={g.a ? 716 - g.text.length * 10 : 84}
            y={g.y - 11}
            width={g.text.length * 10}
            height={22}
            rx={4}
          />
          <text x={g.a ? 711 : 89} y={g.y + 5} fill="white" textAnchor={g.a ? 'end' : 'start'}>
            {g.text}
          </text>
        </g>
      ))}
      {marks.map((row, j) =>
        row.map((p, i) =>
          p?.label ? (
            <g key={j + ':' + i}>
              <rect {...p.label} fill="white" opacity={0.9} />
              <text
                x={p.label.x + p.label.width / 2}
                y={p.label.y + 15}
                textAnchor="middle"
                fill={series[j].color}
              >
                {p.raw}
              </text>
            </g>
          ) : null,
        ),
      )}
    </svg>
  );
}
