import { palettes } from '~/framework/smart/charts/chart-palettes';
import { layer } from './layers';
import { useState } from 'react';
import type { NativeChart, ReportDocument, Dataset } from '../report';
import { uid } from '../grid/commands';
import { buttonClass, inputClass as input, useLabel } from '../grid/GridSetup';
import {
  ChartScatter,
  Radar,
  Gauge,
  ChartNoAxesColumn,
  MapPin,
  Route,
  ArrowUpRight,
  Grid3X3,
  Funnel,
  Circle,
  ChartColumn,
  ChartBar,
  ChartArea,
  ChartLine,
  ChartPie,
  ChartNoAxesCombined,
  Donut,
  Plus,
  Copy,
  Trash2,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import { Channels, axes } from './Channels';
import { Plot } from './Plot';
import { StageEditor } from './Stage';
import { reconcile } from './stageLayout';
type Patch = Pick<ReportDocument, 'charts' | 'chartRefreshSeconds' | 'stage'>;
const numeric = (ds: Dataset) => ds.fields.filter((f) => ['decimal', 'integer'].includes(f.type));
function defaults(ds: Dataset): Pick<NativeChart, 'levels' | 'aggregate' | 'field'> {
  const field = numeric(ds)[0]?.id;
  return {
    levels: [(ds.fields.find((f) => f.type === 'string') ?? ds.fields[0]).id],
    aggregate: field ? 'sum' : 'count',
    field,
  };
}
const accents = palettes.default;
const button = buttonClass + ' inline-flex items-center justify-center gap-1.5';
export function ChartDesigner({
  doc,
  apply: patch,
}: {
  doc: ReportDocument;
  apply: (patch: Patch) => void;
}) {
  const apply = (p: Patch) => {
    if (p.charts && doc.stage)
      patch({
        ...p,
        stage: p.charts.length
          ? reconcile(
              doc.stage,
              p.charts.map((c) => c.id),
            )
          : undefined,
      });
    else patch(p);
  };
  const t = useLabel();
  const [active, select] = useState('');
  const [boundary, setBoundary] = useState<{ id: string; level: string }>();
  const charts = doc.charts ?? [],
    index = Math.max(
      0,
      charts.findIndex((c) => c.id === active),
    ),
    chart = charts[index];
  const options = doc.datasets.filter((ds) => ds.source.kind !== 'semantic' && ds.fields.length);
  const ds = options.find((d) => d.id === chart?.dataset);
  const marks = [
    ['bar', t('柱形图', 'Columns'), ChartColumn],
    ['horizontalBar', t('条形图', 'Bars'), ChartBar],
    ['line', t('折线图', 'Line'), ChartLine],
    ['area', t('面积图', 'Area'), ChartArea],
    ['pie', t('饼图', 'Pie'), ChartPie],
    ['donut', t('环形图', 'Donut'), Donut],
    ['scatter', t('散点图', 'Scatter'), ChartScatter],
    ['bubble', t('气泡图', 'Bubble'), Circle],
    ['radar', t('雷达图', 'Radar'), Radar],
    ['funnel', t('漏斗图', 'Funnel'), Funnel],
    ['waterfall', t('瀑布图', 'Waterfall'), ChartNoAxesColumn],
    ['heatmap', t('热力图', 'Heat map'), Grid3X3],
    ['gauge', t('仪表图', 'Gauge'), Gauge],
    ['region', t('区域地图', 'Regions'), MapPin],
    ['track', t('轨迹图', 'Route'), Route],
    ['flow', t('流向图', 'Flow'), ArrowUpRight],
  ] as const;
  const boundaryLevel =
    chart && boundary?.id === chart.id && chart.levels.includes(boundary.level)
      ? boundary.level
      : chart?.levels[0];
  const heat = chart?.mark === 'heatmap' && chart.levels.length > 1;
  const previewRegions = chart?.regions?.length
    ? layer(chart.regions, chart.levels, boundaryLevel)
    : undefined;
  const previewKeys = previewRegions?.length
    ? Array.from(new Set(previewRegions.map((r) => r.key))).slice(0, 5)
    : ['A', 'B', 'C', 'D', 'E'];
  const update = (patch: Partial<NativeChart>) => {
    if (patch.levels && !patch.dataset && chart.regions?.length) {
      const levels = patch.levels;
      const regions = chart.regions
        .map((r) => ({ ...r, level: r.level ?? chart.levels[0] }))
        .filter((r) => levels.includes(r.level))
        .filter(
          (r) =>
            !r.parent ||
            (levels.indexOf(r.level) > 0 &&
              levels[levels.indexOf(r.level) - 1] ===
                chart.levels[chart.levels.indexOf(r.level) - 1]),
        );
      patch = { ...patch, ...(regions.length ? { regions } : axes('region', ds)) };
    }
    apply({ charts: charts.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  };
  function add(copy = false) {
    const id = uid();
    const next: NativeChart = {
      ...(copy
        ? chart
        : { dataset: options[0].id, group: 'sales', mark: 'bar', ...defaults(options[0]) }),
      color: accents[charts.length % accents.length],
      title: (copy ? chart.title + ' · ' : t('分析图', 'Chart ')) + (charts.length + 1),
      id,
    };
    apply({ charts: [...charts, next] });
    select(id);
  }
  function shift(i: number, j: number) {
    const next = charts.slice();
    next.splice(j, 0, ...next.splice(i, 1));
    apply({ charts: next });
  }
  const moveLevel = (i: number, j: number) => {
    const next = chart.levels.slice();
    next.splice(j, 0, ...next.splice(i, 1));
    update({ levels: next });
  };
  const group = 'flex flex-wrap items-end gap-2';
  return (
    <details
      className="min-w-0 space-y-3 rounded-lg border bg-white p-3 text-sm text-slate-700"
      data-testid="chart-designer"
    >
      <summary className="cursor-pointer font-semibold">
        {t('交互式图表', 'Interactive charts')} · {charts.length}
      </summary>
      <p className="text-xs text-slate-500">
        {t(
          '图表在运行时按权限查询。相同联动组按层级顺序匹配，建议使用相同口径的维度。',
          'Charts query authorized data at run time. Match dimensions by level within a group.',
        )}
      </p>
      <StageEditor charts={charts} stage={doc.stage} onChange={(stage) => patch({ stage })} />
      <div className={group}>
        <button
          className={button}
          disabled={!options.length || charts.length >= 12}
          onClick={() => add()}
        >
          <Plus size={14} />
          {t('新增图表', 'Add chart')}
        </button>
        {chart && (
          <>
            <button className={button} disabled={charts.length >= 12} onClick={() => add(true)}>
              <Copy size={14} />
              {t('复制图表', 'Duplicate chart')}
            </button>
            <label>
              {t('动态刷新', 'Refresh interval')}{' '}
              <select
                aria-label={t('动态刷新', 'Refresh interval')}
                className={input}
                value={doc.chartRefreshSeconds ?? 0}
                onChange={(e) =>
                  apply({ chartRefreshSeconds: Number(e.target.value) || undefined })
                }
              >
                {[...new Set([0, 5, 15, 30, 60, 300, doc.chartRefreshSeconds ?? 0])].map((v) => (
                  <option key={v} value={v}>
                    {v ? v + 's' : t('手动', 'Manual')}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      {!options.length && (
        <p>{t('请先添加含明细字段的数据集', 'Add a dataset with detail fields first')}</p>
      )}
      {chart && (
        <>
          <div className="flex flex-wrap gap-2">
            {charts.map((c, i) => (
              <button
                key={c.id}
                data-testid="report-chart"
                aria-pressed={index === i}
                className={
                  'flex items-center gap-1 rounded-md border px-2 py-1.5 ' +
                  (index === i ? 'border-blue-500 bg-blue-50 text-blue-800' : '')
                }
                draggable
                onDragStart={(e) => e.dataTransfer.setData('application/x-report-chart', c.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  const from = charts.findIndex(
                    (q) => q.id === e.dataTransfer.getData('application/x-report-chart'),
                  );
                  if (from >= 0) shift(from, i);
                }}
                onClick={() => select(c.id)}
              >
                <ChartNoAxesCombined size={15} color={c.color} />
                {c.title}
              </button>
            ))}
          </div>
          <div
            className="grid gap-3"
            style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,340px),1fr))' }}
          >
            <div className="min-w-0 space-y-3">
              <div className={group}>
                {marks.map(([k, name, Icon]) => (
                  <button
                    key={k}
                    aria-pressed={chart.mark === k}
                    title={name}
                    className={
                      'grid justify-items-center gap-1 rounded-lg border p-2 text-xs ' +
                      (chart.mark === k ? 'border-blue-500 bg-blue-50 text-blue-700' : '')
                    }
                    onClick={() => update(axes(k, ds))}
                  >
                    <Icon size={20} />
                    {name}
                  </button>
                ))}
              </div>
              <div className={group}>
                <label>
                  {t('图表标题', 'Chart title')}
                  <input
                    className={input}
                    maxLength={80}
                    value={chart.title}
                    onChange={(e) => update({ title: e.target.value })}
                  />
                </label>
                <label>
                  {t('主题色', 'Accent')}
                  <input
                    type="color"
                    className="h-8 w-12 cursor-pointer"
                    value={chart.color}
                    onChange={(e) => update({ color: e.target.value })}
                  />
                </label>
              </div>
              <div className={group}>
                <label>
                  {t('图表数据集', 'Chart dataset')}
                  <select
                    className={input}
                    value={chart.dataset}
                    onChange={(e) => {
                      const next = options.find((d) => d.id === e.target.value)!;
                      update({ dataset: next.id, ...defaults(next), ...axes(chart.mark, next) });
                    }}
                  >
                    {options.map((d) => (
                      <option key={d.id} value={d.id}>
                        {t('数据集', 'Dataset')} {doc.datasets.indexOf(d) + 1} · {d.fields[0].label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('图表联动组', 'Chart group')}
                  <input
                    className={input}
                    value={chart.group}
                    onChange={(e) => update({ group: e.target.value })}
                  />
                </label>
              </div>
              {ds && (
                <Channels
                  key={chart.id + ':' + chart.dataset}
                  level={boundaryLevel}
                  setTarget={(level) => setBoundary({ id: chart.id, level })}
                  chart={chart}
                  ds={ds}
                  update={update}
                />
              )}
              {ds && (
                <>
                  <div className={group}>
                    <label>
                      {t('聚合方式', 'Aggregation')}
                      <select
                        className={input}
                        value={chart.aggregate}
                        onChange={(e) => {
                          const aggregate = e.target.value as NativeChart['aggregate'];
                          update({
                            aggregate,
                            field:
                              aggregate === 'count'
                                ? undefined
                                : (chart.field ?? numeric(ds)[0].id),
                          });
                        }}
                      >
                        {[
                          ['count', t('行数', 'Count')],
                          ['sum', t('求和', 'Sum')],
                          ['avg', t('平均', 'Mean')],
                          ['min', t('最小', 'Minimum')],
                          ['max', t('最大', 'Maximum')],
                        ].map(([k, l]) => (
                          <option key={k} disabled={k !== 'count' && !numeric(ds).length} value={k}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </label>
                    {chart.aggregate !== 'count' && (
                      <label>
                        {t('数值字段', 'Value field')}
                        <select
                          className={input}
                          value={chart.field}
                          onChange={(e) => update({ field: e.target.value })}
                        >
                          {numeric(ds).map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  {chart.mark === 'heatmap' && (
                    <p className="text-xs text-slate-600">
                      {heat
                        ? t(
                            '前两层组成行列矩阵。下钻进入所选行的下一层。',
                            'The first two levels define the matrix. Drill into a row for its next level.',
                          )
                        : t(
                            '添加第二个维度后显示二维热力图。',
                            'Add a second dimension for a heatmap matrix.',
                          )}
                    </p>
                  )}
                  {chart.levels.map((level, i) => (
                    <div key={level} className={group}>
                      <label>
                        {heat && i < 2
                          ? i === 0
                            ? t('热力行', 'Heatmap rows')
                            : t('热力列', 'Heatmap columns')
                          : t('钻取维度', 'Dimension') + ' ' + (i + 1)}
                        <select
                          className={input}
                          value={level}
                          onChange={(e) =>
                            update({
                              levels: chart.levels.map((v, j) => (j === i ? e.target.value : v)),
                            })
                          }
                        >
                          {ds.fields.map((f) => (
                            <option
                              key={f.id}
                              disabled={f.id !== level && chart.levels.includes(f.id)}
                              value={f.id}
                            >
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        className={button}
                        disabled={!i}
                        aria-label={t('层级上移', 'Move level up')}
                        onClick={() => moveLevel(i, i - 1)}
                      >
                        <ChevronUp size={15} />
                      </button>
                      <button
                        className={button}
                        disabled={i === chart.levels.length - 1}
                        aria-label={t('层级下移', 'Move level down')}
                        onClick={() => moveLevel(i, i + 1)}
                      >
                        <ChevronDown size={15} />
                      </button>
                      <button
                        className={button}
                        disabled={chart.levels.length === 1}
                        aria-label={t('移除层级', 'Remove level')}
                        onClick={() => update({ levels: chart.levels.filter((x) => x !== level) })}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                  <button
                    className={button}
                    disabled={chart.levels.length >= Math.min(ds.fields.length, 5)}
                    onClick={() =>
                      update({
                        levels: [
                          ...chart.levels,
                          ds.fields.find((f) => !chart.levels.includes(f.id))!.id,
                        ],
                      })
                    }
                  >
                    {t('添加层级', 'Add level')}
                  </button>
                </>
              )}
            </div>
            <div className="min-w-0 rounded-lg bg-slate-50 p-3">
              <strong>{chart.title}</strong>
              <div className="aspect-[600/286]">
                <Plot
                  matrix={
                    heat
                      ? {
                          rows: ['A', 'B'],
                          columns: ['X', 'Y', 'Z'],
                          positions: [
                            [0, 0],
                            [0, 1],
                            [0, 2],
                            [1, 0],
                            [1, 2],
                          ],
                          limit: '80',
                        }
                      : undefined
                  }
                  labels={heat ? ['A / X', 'A / Y', 'A / Z', 'B / X', 'B / Z'] : previewKeys}
                  regions={previewRegions}
                  shape={chart.mark}
                  goal={chart.goal}
                  axes={[0, 1, 2, 3, 4].map((i) => ({
                    x: i * 7,
                    y: (i % 2) * 8,
                    size: 1 + i,
                    order: i,
                    toX: 15,
                    toY: 12,
                  }))}
                  series={[
                    {
                      color: chart.color,
                      mark: chart.mark,
                      values: ['28', '63', '45', '80', '56'].slice(0, previewKeys.length),
                      label: chart.title,
                    },
                  ]}
                />
              </div>
              <p className="text-xs text-slate-500">
                {t(
                  '样式预览使用示意值，保存运行后查看真实数据。',
                  'Style preview uses sample values. Save and run to see data.',
                )}
              </p>
            </div>
          </div>
          <div className={group}>
            <button className={button} disabled={!index} onClick={() => shift(index, index - 1)}>
              {t('图表前移', 'Earlier chart')}
            </button>
            <button
              className={button}
              disabled={index === charts.length - 1}
              onClick={() => shift(index, index + 1)}
            >
              {t('图表后移', 'Later chart')}
            </button>
            <button
              className={button}
              onClick={() => apply({ charts: charts.filter((c) => c !== chart) })}
            >
              {t('删除图表', 'Remove chart')}
            </button>
          </div>
        </>
      )}
    </details>
  );
}
