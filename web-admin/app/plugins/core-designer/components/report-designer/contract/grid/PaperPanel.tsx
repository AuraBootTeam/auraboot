import { OutputCheck } from '../OutputCheck';
import { amountCells, type OutputChart } from '../outputPolicy';
import './paper.css';
import { SealedPlot } from '../charts/Board';
import type { Series } from '../charts/model';
import { useBus } from '../panel/Panel';
import { submitValues, type Values } from '../panel/engine';
import { ImprintEditor, updatePaper } from './ImprintEditor';
import { RuntimePanel } from './RuntimePanel';
import { PaperPick } from './paperPick';
import { useContext, useEffect, useRef, useState } from 'react';
import { Printer, ChevronLeft, ChevronRight } from 'lucide-react';
import { usePermission } from '~/contexts/AuthContext';
import type { CellGridReport, Page, Paper } from '../report';
import { request } from '../../services/reportDesignerService';
import { address, Coordinates, type Point } from './coordinates';
import type { Edit } from './commands';
import { buttonClass, inputClass, useLabel } from './GridSetup';

type Label = { text: string; align: 'center' | 'left' | 'right' };
type Box = {
  figure?: {
    png: string;
    title: string;
    rows: number;
    columns: number;
    layer: number;
    categories: string[];
    series: Series[];
    hits: { series: number; index: number; x: number; y: number; w: number; h: number }[];
  };
  child?: Plan;
  id: string;
  row: unknown[];
  column: unknown[];
  x: number;
  colspan: number;
  rowspan: number;
  raw: string | null;
  ink: {
    marks?: { start: number; end: number; bar?: string; icon?: string; tint?: string };
    text: string;
    size: number;
    bold: boolean;
    align: Label['align'];
    fill: string;
    color: string;
  };
};
function Decorated({ ink }: { ink: Box['ink'] }) {
  const m = ink.marks;
  if (!m) return <>{ink.text}</>;
  return (
    <>
      {m.bar && (
        <span
          aria-hidden="true"
          data-bar={m.end - m.start}
          className="absolute"
          style={{
            bottom: '.35mm',
            left: m.start * 100 + '%',
            width: (m.end - m.start) * 100 + '%',
            height: '1.2mm',
            background: m.bar,
          }}
        />
      )}
      {m.icon && (
        <span
          aria-hidden="true"
          data-icon={m.icon}
          className="absolute"
          style={{
            left: '.85mm',
            top: '50%',
            transform: 'translateY(-50%)',
            width: '2.8mm',
            height: '2.8mm',
            background: m.tint,
            borderRadius: m.icon === 'light' ? '50%' : 0,
            clipPath:
              m.icon === 'up'
                ? 'polygon(50% 0,100% 100%,0 100%)'
                : m.icon === 'down'
                  ? 'polygon(0 0,100% 0,50% 100%)'
                  : m.icon === 'flat'
                    ? 'polygon(0 0,100% 50%,0 100%)'
                    : undefined,
          }}
        />
      )}
      {ink.text}
    </>
  );
}
type Line = {
  plot?: import('../charts/Plot').PaperPlot;
  component?: string;
  categories?: string[];
  png?: string;
  index: number;
  track: number;
  height: number;
  boxes: Box[];
};
type Segment = {
  frame?: { name: string; paper: Plan };
  overlay?: string;
  number: number;
  segment: number;
  slice: number;
  widths: number[];
  lines: Line[];
  header: Label[];
  footer: Label[];
  brought?: string;
  subtotal?: string;
  cumulative?: string;
  reason: string;
};
export type Plan = {
  noData?: boolean;
  outputCharts?: OutputChart[];
  chartPreview?: {
    run: string;
    drawn: number;
    reused: number;
    removed: number;
    instances: { cell: string; row: unknown[]; column: unknown[]; reused: boolean }[];
  };
  imprint?: {
    png?: string;
    printImage: boolean;
    fields: {
      cell: string;
      x: number;
      y: number;
      width: number;
      height: number;
      ink: Box['ink'];
    }[];
  };
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  headerHeight: number;
  footerHeight: number;
  scale: number;
  repeat: number;
  digest: string;
  pages: Segment[];
};
const api = '/api/report-definitions/paper';
const mm = (v: number) => v + 'mm';

function Nested({ plan, space, host }: { plan: Plan; space: number; host: string }) {
  const page = plan.pages[0],
    width = page.widths.reduce((a, b) => a + b, 0);
  return (
    <span
      data-testid="nested-grid"
      style={{
        display: 'grid',
        position: 'absolute',
        top: 0,
        left: 0,
        width: mm(width),
        transformOrigin: 'top left',
        transform: 'scale(' + Math.min(1, space / width) + ')',
        gridTemplateColumns: page.widths.map(mm).join(' '),
        gridTemplateRows: page.lines.map((l) => mm(l.height)).join(' '),
      }}
    >
      {page.lines.flatMap((line, y) =>
        line.boxes.map((b) => (
          <span
            key={y + ':' + b.x}
            data-child-position={host + ':' + page.number + '/' + y + '/' + b.x}
            className="relative content-center whitespace-pre"
            style={{
              gridColumn: b.x + 1 + ' / span ' + b.colspan,
              gridRow: y + 1 + ' / span ' + b.rowspan,
              boxShadow: 'inset 0 0 0 .15mm #b2bdcb',
              backgroundColor: b.ink.fill,
              color: b.ink.color,
              fontWeight: b.ink.bold ? 700 : 400,
              fontSize: b.ink.size + 'pt',
              textAlign: b.ink.align,
              padding: b.ink.marks?.icon ? '0 .9mm 0 4.9mm' : '0 .9mm',
              lineHeight: 'max(4.5mm,1.3em)',
            }}
          >
            {b.child ? (
              <Nested
                host={host + ':' + page.number + '/' + y + '/' + b.x}
                plan={b.child}
                space={page.widths.slice(b.x, b.x + b.colspan).reduce((a, b) => a + b, 0)}
              />
            ) : (
              <Decorated ink={b.ink} />
            )}
          </span>
        )),
      )}
    </span>
  );
}
export function Sheet({
  triggers,
  plan,
  page,
  inspect,
}: {
  plan: Plan;
  page: Segment;
  inspect?: (box: Box, line: number, pointLabel?: string) => void;
  triggers?: import('./AnalysisPanel').Inspect[];
}) {
  const t = useLabel();
  const trace = useContext(PaperPick);
  plan = page.frame?.paper ?? plan;
  const bus = useBus();
  const components = new Set(page.lines.map((l) => l.component));
  const picks = new Set(
    bus?.panel.rules.filter((r) => r.event === 'pick' && r.enabled !== false).map((r) => r.source),
  );
  const pick = (source: string, value: string) => bus?.send({ event: 'pick', source, value });
  if (plan.imprint)
    return (
      <article
        className="report-paper relative shrink-0 bg-white shadow-md"
        data-testid="paper-sheet"
        style={{ width: mm(plan.width), height: mm(plan.height) }}
      >
        {plan.imprint.png && plan.imprint.printImage && (
          <img
            alt=""
            className="absolute inset-0 h-full w-full"
            src={'data:image/png;base64,' + plan.imprint.png}
          />
        )}
        {plan.imprint.fields.map((f) => (
          <span
            data-stamp={f.cell}
            key={f.cell}
            className="absolute content-center whitespace-pre"
            style={{
              left: mm(f.x),
              top: mm(f.y),
              width: mm(f.width),
              height: mm(f.height),
              color: f.ink.color,
              fontWeight: f.ink.bold ? 700 : 400,
              fontSize: f.ink.size + 'pt',
              textAlign: f.ink.align,
              lineHeight: 'max(4.5mm,1.3em)',
              padding: '0 .9mm',
            }}
          >
            {f.ink.text}
          </span>
        ))}
      </article>
    );
  const sum = page.widths.reduce((a, b) => a + b, 0);
  const band = (items: Label[], height: number) => (
    <div style={{ height: mm(height), width: mm(sum), position: 'relative', fontSize: '9pt' }}>
      {items.map((item, i) => (
        <span key={i} style={{ position: 'absolute', inset: '1mm 0 0', textAlign: item.align }}>
          {item.text}
        </span>
      ))}
    </div>
  );
  return (
    <>
      {page.lines.map((l) =>
        l.component && picks.has(l.component) && l.categories?.length ? (
          <div
            key={l.index}
            data-testid="chart-choices"
            className="flex flex-wrap gap-2 bg-white p-2 print:hidden"
          >
            {[...new Set(l.categories)].map((c) => (
              <button
                key={c}
                className="rounded border px-3 py-1 text-blue-700 hover:bg-blue-50"
                onClick={() => pick(l.component!, c)}
              >
                {c}
              </button>
            ))}
          </div>
        ) : null,
      )}
      <article
        onClickCapture={
          trace
            ? (event) => {
                if (!(event.target instanceof Element)) return;
                const cell = event.target.closest<HTMLElement>('[data-source],[data-lineage]');
                if (!cell) return;
                const nested = event.target.closest<HTMLElement>('[data-child-position]');
                const id = cell.dataset.source ?? cell.dataset.lineage;
                if (!id) return;
                event.preventDefault();
                event.stopPropagation();
                trace(
                  id,
                  cell.dataset.physical ? (nested ?? cell).innerText : undefined,
                  cell.dataset.testid === 'paper-grid-chart',
                  nested?.dataset.childPosition ?? cell.dataset.instance,
                );
              }
            : undefined
        }
        className="report-paper relative shrink-0 bg-white text-slate-800 shadow-md"
        data-testid="paper-sheet"
        style={{
          width: mm(plan.width),
          height: mm(plan.height),
          padding:
            mm(plan.top) + ' ' + mm(plan.right) + ' ' + mm(plan.bottom) + ' ' + mm(plan.left),
        }}
      >
        {page.overlay && (
          <img
            alt=""
            className="pointer-events-none absolute z-10"
            src={'data:image/png;base64,' + page.overlay}
            style={{
              top: mm(plan.top + plan.headerHeight),
              left: mm(plan.left),
              width: mm(sum),
              height: mm(
                plan.height - plan.top - plan.bottom - plan.headerHeight - plan.footerHeight,
              ),
            }}
          />
        )}
        {band(page.header, plan.headerHeight)}
        <div
          style={{
            display: 'grid',
            width: mm(sum),
            gridTemplateColumns: page.widths.map(mm).join(' '),
            gridTemplateRows: page.lines.map((l) => mm(l.height)).join(' '),
          }}
        >
          {page.lines.map((line, y) =>
            line.plot && line.component && line.categories ? (
              <div
                data-testid="block-art"
                data-lineage={line.component}
                key={'plot' + y}
                className="min-h-0 min-w-0"
                style={{ gridColumn: '1 / -1', gridRow: y + 1 }}
              >
                <div className="h-full print:hidden">
                  <SealedPlot plot={line.plot} id={line.component} labels={line.categories} />
                </div>
                {line.png && (
                  <img
                    data-testid="print-plot"
                    className="hidden h-full w-full print:block"
                    alt=""
                    src={'data:image/png;base64,' + line.png}
                  />
                )}
              </div>
            ) : line.png ? (
              <img
                alt={t('报表图形', 'Report graphic')}
                data-testid="block-art"
                data-lineage={line.component}
                key={'art' + y}
                className="h-full w-full"
                src={'data:image/png;base64,' + line.png}
                style={{ gridColumn: '1 / -1', gridRow: y + 1 }}
              />
            ) : null,
          )}
          {page.lines.flatMap((line, y) =>
            line.boxes.map((b) => {
              const active = picks.has(b.id) && (line.component === b.id || !components.has(b.id));
              const trigger = triggers?.find((t) => t.id === b.id);
              const ink = b.ink;
              return (
                <button
                  key={line.index + ':' + b.x}
                  data-source={b.id}
                  data-instance={page.number + '/' + y + '/' + b.x}
                  data-physical={address({ r: y, c: b.x })}
                  data-panel-pick={active || undefined}
                  disabled={!trace && !inspect && !trigger && !active}
                  data-drill={trigger ? 'true' : undefined}
                  title={trigger ? t('点击钻取', 'Drill down') : undefined}
                  onClick={() => {
                    if (active) pick(b.id, b.raw ?? '');
                    if (trigger) trigger.click(b.raw);
                    else if (!active) inspect?.(b, y);
                  }}
                  className="relative whitespace-pre hover:z-10 hover:outline hover:outline-2 hover:outline-blue-600"
                  style={{
                    textDecoration: trigger || active ? 'underline' : undefined,
                    gridColumn: b.x + 1 + ' / span ' + b.colspan,
                    gridRow: y + 1 + ' / span ' + b.rowspan,
                    boxShadow: 'inset 0 0 0 .15mm #b2bdcb',
                    backgroundColor: ink.fill,
                    color: ink.color,
                    fontWeight: ink.bold ? 700 : 400,
                    fontSize: ink.size + 'pt',
                    lineHeight: 'max(4.5mm,1.3em)',
                    textAlign: ink.align,
                    padding: ink.marks?.icon ? '0 .9mm 0 4.9mm' : '0 .9mm',
                  }}
                >
                  {b.child ? (
                    <Nested
                      host={page.number + '/' + y + '/' + b.x}
                      plan={b.child}
                      space={page.widths.slice(b.x, b.x + b.colspan).reduce((a, b) => a + b, 0)}
                    />
                  ) : (
                    <Decorated ink={ink} />
                  )}
                </button>
              );
            }),
          )}
          {page.lines.flatMap((line, y) =>
            line.boxes.map((b) => {
              const f = b.figure;
              if (!f) return null;
              return (
                <div
                  key={'chart' + y + ':' + b.x}
                  className="relative min-h-0 min-w-0"
                  data-testid="paper-grid-chart"
                  data-source={b.id}
                  style={{
                    gridColumn: b.x + 1 + ' / span ' + f.columns,
                    gridRow: y + 1 + ' / span ' + f.rows,
                    zIndex: 20 + f.layer,
                  }}
                >
                  <img
                    className="absolute inset-0 h-full w-full"
                    alt={f.title || t('图表', 'Chart')}
                    src={'data:image/png;base64,' + f.png}
                  />
                  {f.hits.map((h) => {
                    const s = f.series[h.series],
                      category = f.categories[h.index];
                    const label = [
                      ...b.row,
                      ...b.column,
                      category,
                      s.label,
                      s.values[h.index],
                    ].join(' · ');
                    return (
                      <button
                        key={h.series + ':' + h.index}
                        type="button"
                        aria-label={label}
                        title={label}
                        className="absolute hover:bg-blue-400/25 hover:ring-1 hover:ring-blue-500 print:hidden"
                        style={{
                          left: h.x / 8 + '%',
                          top: h.y / 4 + '%',
                          width: h.w / 8 + '%',
                          height: h.h / 4 + '%',
                        }}
                        onClick={() => {
                          if (picks.has(b.id)) pick(b.id, category);
                          else inspect?.(b, y, label);
                        }}
                      />
                    );
                  })}
                </div>
              );
            }),
          )}
        </div>
        {page.subtotal != null && (
          <div
            style={{ width: mm(sum), fontSize: '9pt' }}
            className="flex justify-end gap-6 py-2 font-bold text-slate-700"
          >
            <span>
              {t('承前', 'Brought forward')} {page.brought}
            </span>
            <span>
              {t('本页', 'Page total')} {page.subtotal}
            </span>
            <span>
              {t('累计', 'Running total')} {page.cumulative}
            </span>
          </div>
        )}
        <div style={{ position: 'absolute', bottom: mm(plan.bottom) }}>
          {band(page.footer, plan.footerHeight)}
        </div>
      </article>
    </>
  );
}

type Props = {
  stored?: { pid: string; revision: number };
  doc: CellGridReport;
  code: string;
  params: Values;
  run: (edit: Edit) => void;
  select: (q: Point) => void;
  idx: Coordinates;
  disabled: boolean;
};
function Thumbnail({ page, plan }: { page: Segment; plan: Plan }) {
  const paper = page.frame?.paper ?? plan;
  const xs = [paper.left],
    ys = [paper.top + paper.headerHeight];
  for (const width of page.widths) xs.push(xs.at(-1)! + width);
  for (const line of page.lines) ys.push(ys.at(-1)! + line.height);
  return (
    <svg
      aria-hidden="true"
      width="84"
      height="74"
      viewBox={['0 0', paper.width, paper.height].join(' ')}
    >
      <rect width={paper.width} height={paper.height} fill="white" stroke="#94a3b8" />
      {page.lines.map((line, i) => (
        <g key={i}>
          {(line.png || line.plot) && (
            <rect
              x={paper.left}
              y={ys[i]}
              width={xs.at(-1)! - paper.left}
              height={line.height}
              fill="#93c5fd"
            />
          )}
          {line.boxes.map((box, j) => (
            <rect
              key={j}
              x={xs[box.x]}
              y={ys[i]}
              width={xs[box.x + box.colspan] - xs[box.x]}
              height={(ys[i + box.rowspan] ?? ys[i + 1]) - ys[i]}
              fill={box.figure ? '#93c5fd' : box.ink.fill || '#f1f5f9'}
              stroke="#94a3b8"
              strokeWidth=".7"
            />
          ))}
        </g>
      ))}
      {paper.imprint?.fields.map((f, i) => (
        <rect key={i} x={f.x} y={f.y} width={f.width} height={f.height} fill="#64748b" />
      ))}
    </svg>
  );
}

export function PaperPanel({ stored, doc, code, params, run, select, idx, disabled }: Props) {
  const t = useLabel();
  const panel = useBus();
  const canExport = usePermission('report.export.execute');
  const [plan, setPlan] = useState<Plan>();
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(75);
  const [contribution, setContribution] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [repeat, setRepeat] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [selected, pick] = useState<{ box: Box; line: number; pointLabel?: string }>();
  const [continuous, setContinuous] = useState(false);
  const serial = useRef(0);
  const lastPreview = useRef<{ code: string; run: string } | undefined>(undefined);
  const page = doc.page;
  const current = plan?.pages[index];
  useEffect(() => {
    serial.current++;
    setBusy(false);
    setPlan(undefined);
    pick(undefined);
    setErr('');
  }, [doc, code, params, width, repeat, contribution]);
  const payload = {
    trial: {
      code,
      dsl: doc,
      parameters: submitValues(params, doc.panel),
    },
    options: {
      version: 1,
      sliceMm: width,
      repeatColumns: repeat,
      contribution,
    },
  };
  type Entry = typeof payload & { digest: string };
  const [batch, queue] = useState<Entry[]>([]);
  const count = batch.length;
  useEffect(() => queue([]), [doc, code]);
  async function preview() {
    const token = ++serial.current;
    setBusy(true);
    setErr('');
    setPlan(undefined);
    pick(undefined);
    try {
      const previous = lastPreview.current?.code === code ? lastPreview.current.run : undefined;
      const result = await request<Plan>(api, {
        method: 'POST',
        body: JSON.stringify({ ...payload, trial: { ...payload.trial, previous } }),
      });
      if (token === serial.current) {
        setIndex(0);
        lastPreview.current = result.chartPreview
          ? { code, run: result.chartPreview.run }
          : undefined;
        setPlan(result);
      }
    } catch (e) {
      if (token !== serial.current) return;
      const reason = e instanceof Error ? e.name + ' ' + e.message : '';
      const hints: Record<string, string> = {
        RULE_LANE: t('不能拆散多栏记录，请调整显隐范围', 'Visibility would split a record lane'),
        RULE_EMPTY_GRID: t('规则隐藏了所有行或列', 'All rows or columns hidden'),
        RULE_DOMAIN: t('条件格式范围无效', 'Invalid rule domain'),
        RULE_EFFECT: t('请选择条件效果', 'Choose a rule effect'),
        LANE_KEYS: t('分栏各行的记录键须一致', 'Match record keys across rows'),
        CHILD_PAGINATION: t(
          '请将多页子表移到独立明细行，避开重复标题、跨行合并和分栏',
          'Place a multi-page child on a detail row outside headers, row spans and lanes',
        ),
        CHILD_WIDTH: t('请加宽子表区域', 'Widen the child area'),
        IMPRINT_SINGLE_PAGE: t('套打仅支持单页', 'Use a single page for imprint'),
        IMPRINT_INSTANCE: t('请选择仅出现一次的普通单元格', 'Choose a single non-nested cell'),
        IMPRINT_HEIGHT: t('请增大套打字段高度', 'Increase field height'),
        IMPRINT_OVERLAP: t('套打字段重叠', 'Fields overlap'),
        IMPRINT_BOUNDS: t('校准后字段超出纸张', 'Calibrated field outside paper'),
        IMPRINT_EMPTY: t('请添加套打字段', 'Add a field'),
        MERGE_TOO_WIDE: t(
          '合并区域或重复列过宽，请增加纸张可用宽度。',
          'Increase the available width for merged and repeated columns.',
        ),
        KEEP_TOO_LARGE: t(
          '同页内容超出页面，请调整行高、列宽、每页行数或同页设置。',
          'Adjust row heights, column widths, the row limit or keep settings.',
        ),
        NO_BODY_SPACE: t('页边距或重复表头过大。', 'Reduce margins or repeated headers.'),
        BREAK_CONFLICT: t(
          '分页位置与同页设置、合并区域或小计冲突，请调整分页条件。',
          'Move the break away from kept rows, merges or totals.',
        ),
        MISSING_GLYPH: t(
          '当前字体无法显示部分字符。',
          'Some characters are unavailable in the report font.',
        ),
        PAGE_CONTRIBUTION: t('请选择可累加的数据行金额。', 'Choose an additive detail amount.'),
      };
      setErr(
        Object.entries(hints).find(([k]) => reason.includes(k))?.[1] ??
          t(
            '无法分页，请核对数据权限、字段、参数与纸张设置。',
            'Check access, fields, parameters and paper settings.',
          ),
      );
    } finally {
      if (token === serial.current) setBusy(false);
    }
  }
  async function output(format: 'pdf' | 'xlsx', print = false, grouped = false) {
    const token = ++serial.current;
    setBusy(true);
    setErr('');
    try {
      const res = await fetch(api + '/' + (grouped ? 'batch' : format), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(grouped ? batch : { ...payload, digest: plan?.digest }),
      });
      if (
        !res.ok ||
        !res.headers
          .get('content-type')
          ?.includes(format === 'pdf' ? 'application/pdf' : 'spreadsheetml')
      )
        throw new Error('OUTPUT');
      const blob = await res.blob();
      if (token !== serial.current) return;
      const url = URL.createObjectURL(blob);
      if (print) {
        const frame = document.createElement('iframe');
        frame.title = t('打印文档', 'Print document');
        frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:none';
        frame.onload = () => {
          frame.contentWindow?.focus();
          frame.contentWindow?.print();
        };
        frame.src = url;
        document.body.appendChild(frame);
        setTimeout(() => {
          frame.remove();
          URL.revokeObjectURL(url);
        }, 120000);
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = doc.title + '.' + format;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
    } catch {
      if (token === serial.current)
        setErr(
          t(
            '输出失败，数据或权限可能已变化，请重新分页预览。',
            'Access or data may have changed. Refresh the paper preview.',
          ),
        );
    } finally {
      if (token === serial.current) setBusy(false);
    }
  }
  function numeric(label: string, v: number, max: number, set: (n: number) => void, min = 0) {
    return (
      <label className="grid gap-1 text-xs" key={label}>
        {label}
        <input
          className={inputClass + ' w-24'}
          type="number"
          min={min}
          max={max}
          step={1}
          value={v}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isInteger(n) && n >= min && n <= max) set(n);
          }}
        />
      </label>
    );
  }
  function move(i: number) {
    setContinuous(false);
    setIndex(i);
    pick(undefined);
  }
  const changePage = (patch: Partial<Page>) => run(updatePaper(patch));
  const settings = ['top', 'bottom', 'left', 'right'] as const;
  const labels = {
    top: t('上', 'Top'),
    left: t('左', 'Left'),
    right: t('右', 'Right'),
    bottom: t('下', 'Bottom'),
  };
  const amounts = amountCells(doc.layout);
  return (
    <>
      <details className="rounded-lg border bg-white p-3" data-testid="paper-panel">
        <summary className="cursor-pointer font-semibold">
          {t('分页与打印', 'Pagination and printing')}
        </summary>
        <fieldset disabled={busy || disabled || panel?.invalid} className="mt-3 space-y-3">
          <ImprintEditor {...{ doc, idx, run }} />
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs">
              {t('纸型', 'Paper')}
              <select
                className={inputClass}
                value={page.paper.kind === 'standard' ? page.paper.size : 'custom'}
                onChange={(e) =>
                  changePage({
                    paper:
                      e.target.value === 'custom'
                        ? { kind: 'custom', widthMm: 210, heightMm: 297 }
                        : {
                            kind: 'standard',
                            size: e.target.value as Extract<Paper, { kind: 'standard' }>['size'],
                          },
                  })
                }
              >
                {['A3', 'A4', 'A5', 'letter', 'legal'].map((v) => (
                  <option key={v}>{v}</option>
                ))}
                <option value="custom">{t('自定义', 'Custom')}</option>
              </select>
            </label>
            {page.paper.kind === 'custom' &&
              (['widthMm', 'heightMm'] as const).map((k) =>
                numeric(
                  k === 'widthMm' ? t('宽 mm', 'Width mm') : t('高 mm', 'Height mm'),
                  page.paper.kind === 'custom' ? page.paper[k] : 0,
                  2000,
                  (v) => {
                    if (page.paper.kind === 'custom')
                      changePage({ paper: { ...page.paper, [k]: v } });
                  },
                  30,
                ),
              )}
            <label className="grid gap-1 text-xs">
              {t('方向', 'Orientation')}
              <select
                className={inputClass}
                value={page.orientation}
                onChange={(e) => changePage({ orientation: e.target.value as Page['orientation'] })}
              >
                <option value="landscape">{t('横向', 'Landscape')}</option>
                <option value="portrait">{t('纵向', 'Portrait')}</option>
              </select>
            </label>
            {settings.map((side) =>
              numeric(labels[side] + ' mm', page.marginMm[side], 100, (v) =>
                changePage({ marginMm: { ...page.marginMm, [side]: v } }),
              ),
            )}
            {numeric(t('每页数据行', 'Rows per page'), page.maxDataRows, 100000, (n) =>
              changePage({ maxDataRows: n }),
            )}
            {numeric(
              t('重复表头行', 'Header rows'),
              doc.layout.repeatHeaderRows,
              Math.min(100, doc.layout.rows.length),
              (n) =>
                run((d) => {
                  d.layout.repeatHeaderRows = n;
                }),
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {(['keepGroup', 'keepTotal'] as const).map((k) => (
              <label key={k} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={page[k]}
                  onChange={(e) => changePage({ [k]: e.target.checked })}
                />
                {k === 'keepGroup'
                  ? t('分组同页', 'Keep groups')
                  : t('小计跟随明细', 'Keep totals')}
              </label>
            ))}
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={page.fit === 'width'}
                onChange={(e) => changePage({ fit: e.target.checked ? 'width' : 'actual' })}
              />
              {t('适应页宽', 'Fit width')}
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs">
              {t('模板默认合计列', 'Template subtotal column')}
              <select
                data-testid="subtotal-source"
                className={inputClass}
                value={page.subtotalSource ?? ''}
                onChange={(e) => {
                  setContribution(null);
                  changePage({ subtotalSource: e.target.value || undefined });
                }}
              >
                <option value="">{t('无', 'None')}</option>
                {page.subtotalSource && !amounts.some((c) => c.id === page.subtotalSource) && (
                  <option disabled value={page.subtotalSource}>
                    {t('来源已失效', 'Invalid source')}
                  </option>
                )}
                {amounts.map((c) => (
                  <option value={c.id} key={c.id}>
                    {address(idx.point(c.id))}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs">
              {t('本次打印 · 页内合计', 'Page subtotal for this run')}
              <select
                className={inputClass}
                value={contribution ?? '@default'}
                onChange={(e) =>
                  setContribution(e.target.value === '@default' ? null : e.target.value)
                }
              >
                <option value="@default">{t('跟随模板', 'Use template')}</option>
                <option value="">{t('无', 'None')}</option>
                {amounts.map((c) => (
                  <option value={c.id} key={c.id}>
                    {address(idx.point(c.id))}
                  </option>
                ))}
              </select>
            </label>
            {numeric(t('分片宽 mm', 'Slice width mm'), width, 2000, setWidth)}
            {numeric(t('重复列数', 'Repeat columns'), repeat, doc.layout.columns.length, setRepeat)}
            <button
              className="rounded-md bg-blue-700 px-3 py-2 text-white disabled:opacity-40"
              onClick={preview}
              disabled={!doc.layout.cells.length || !code}
            >
              {busy ? t('处理中…', 'Working…') : t('分页预览', 'Paper preview')}
            </button>
          </div>
          {err && (
            <p className="text-red-700" role="alert">
              {err}
            </p>
          )}
          {plan?.chartPreview && (
            <details
              className="rounded border bg-slate-50 px-3 py-2 text-xs"
              data-testid="chart-preview-stats"
            >
              <summary className="cursor-pointer font-medium">
                {t('图表重绘', 'Charts drawn')} {plan.chartPreview.drawn} · {t('复用', 'Reused')}{' '}
                {plan.chartPreview.reused} · {t('移除', 'Removed')} {plan.chartPreview.removed}
              </summary>
              <ul className="mt-2 max-h-44 overflow-auto">
                {plan.chartPreview.instances.map((item, i) => {
                  const sheet = idx.owners.get(item.cell);
                  const name = sheet?.grid.sheet?.name;
                  return (
                    <li className="flex justify-between gap-3" key={i}>
                      <span>
                        {[
                          name,
                          sheet
                            ? address(sheet.point(item.cell))
                            : t('动态实例', 'Dynamic instance'),
                          ...item.row,
                          ...item.column,
                        ]
                          .filter((v) => v != null)
                          .join(' · ')}
                      </span>
                      <span>{item.reused ? t('复用', 'Reused') : t('重绘', 'Drawn')}</span>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
          {plan && <OutputCheck charts={plan.outputCharts} />}
          {plan && current && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  aria-label={t('上一页', 'Previous page')}
                  className={buttonClass}
                  disabled={!index}
                  onClick={() => move(index - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                <input
                  className={inputClass + ' w-20'}
                  aria-label={t('跳到页', 'Go to page')}
                  type="number"
                  min={1}
                  max={plan.pages.length}
                  key={index}
                  defaultValue={index + 1}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={(e) => {
                    const n = e.currentTarget.valueAsNumber;
                    if (Number.isInteger(n) && n >= 1 && n <= plan.pages.length) {
                      if (n !== index + 1) move(n - 1);
                    } else e.currentTarget.value = String(index + 1);
                  }}
                />
                <strong className="tabular-nums">
                  {current.frame?.name} {index + 1} / {plan.pages.length}
                </strong>
                <button
                  aria-label={t('下一页', 'Next page')}
                  className={buttonClass}
                  disabled={index + 1 >= plan.pages.length}
                  onClick={() => move(index + 1)}
                >
                  <ChevronRight size={16} />
                </button>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={continuous}
                    onChange={(e) => setContinuous(e.target.checked)}
                  />
                  {t('连续', 'Continuous')}
                </label>
                <select
                  aria-label={t('纸张缩放', 'Paper zoom')}
                  className={inputClass}
                  value={zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                >
                  {[50, 75, 90, 100, 125].map((z) => (
                    <option value={z} key={z}>
                      {z}%
                    </option>
                  ))}
                </select>
                <span className="mr-auto text-xs text-slate-500">
                  {(current.frame?.paper ?? plan).width} × {(current.frame?.paper ?? plan).height}{' '}
                  mm · {((current.frame?.paper ?? plan).scale * 100).toFixed(1)}%
                </span>
                {canExport && doc.policy.formats.includes('pdf') && (
                  <>
                    <button
                      className={buttonClass}
                      disabled={busy || count >= 12}
                      onClick={() => queue([...batch, { ...payload, digest: plan.digest }])}
                    >
                      {t('加入打印队列', 'Queue for print')} · {count}/12
                    </button>
                    {count > 0 && (
                      <details className="basis-full rounded border bg-white p-2">
                        <summary>
                          {t('批量输出', 'Batch output')} · {count}
                        </summary>
                        <p>
                          {t(
                            '按加入顺序输出，整批最多 200 页。修改模板会清空队列。',
                            'Up to 200 pages in insertion order. Template changes clear this queue.',
                          )}
                        </p>
                        {batch.map((item, i) => (
                          <div key={i} className="flex gap-2">
                            <span>
                              {i + 1}. {item.trial.dsl.title} ·{' '}
                              {Object.values(item.trial.parameters).map(String).join(' / ')}
                            </span>
                            <button
                              className={buttonClass}
                              onClick={() => queue(batch.filter((_, n) => n !== i))}
                            >
                              {t('移除', 'Remove')}
                            </button>
                          </div>
                        ))}
                        <button className={buttonClass} onClick={() => output('pdf', false, true)}>
                          {t('下载合订本', 'Download combined file')}
                        </button>
                        <button className={buttonClass} onClick={() => output('pdf', true, true)}>
                          {t('连续打印', 'Print batch')}
                        </button>
                        <button className={buttonClass} onClick={() => queue([])}>
                          {t('清空队列', 'Clear queue')}
                        </button>
                      </details>
                    )}
                    <button className={buttonClass} onClick={() => output('pdf')}>
                      {t('下载 PDF', 'Download PDF')}
                    </button>
                    <button
                      className={buttonClass + ' flex items-center gap-1'}
                      onClick={() => output('pdf', true)}
                    >
                      <Printer size={15} />
                      {t('打印', 'Print')}
                    </button>
                  </>
                )}
                {canExport && doc.policy.formats.includes('xlsx') && (
                  <button className={buttonClass} onClick={() => output('xlsx')}>
                    {t('下载 Excel', 'Download Excel')}
                  </button>
                )}
              </div>
              {selected && (
                <button
                  className="rounded bg-blue-50 px-3 py-2 text-left text-sm text-blue-800"
                  disabled={idx.owner(selected.box.id) !== idx}
                  onClick={() => select(idx.point(selected.box.id))}
                >
                  {address({ r: selected.line, c: selected.box.x })} ← {idx.label(selected.box.id)}{' '}
                  ·{' '}
                  {selected.pointLabel ?? [...selected.box.row, ...selected.box.column].join(' / ')}{' '}
                  · {t('定位模板格', 'Locate template cell')}
                </button>
              )}
              {plan.pages.some((p) => p.frame) && (
                <nav
                  aria-label={t('预览工作表', 'Preview sheets')}
                  className="flex gap-2 overflow-x-auto"
                >
                  {plan.pages.map((p, i) => (
                    <button
                      type="button"
                      key={p.number}
                      className={buttonClass + (index === i ? ' font-bold text-blue-700' : '')}
                      aria-current={index === i}
                      onClick={() => {
                        setIndex(i);
                        pick(undefined);
                        setContinuous(false);
                      }}
                    >
                      {p.frame?.name}
                    </button>
                  ))}
                </nav>
              )}
              {plan.pages.length > 1 && (
                <nav
                  className="flex gap-2 overflow-auto py-1"
                  aria-label={t('页面缩略图', 'Page thumbnails')}
                >
                  {plan.pages.slice(Math.max(0, index - 3), index + 4).map((p) => (
                    <button
                      type="button"
                      key={p.number}
                      className={
                        'rounded border p-1 ' +
                        (current === p ? 'border-blue-600 bg-blue-50' : 'bg-slate-50')
                      }
                      aria-current={current === p}
                      onClick={() => move(p.number - 1)}
                    >
                      <Thumbnail page={p} plan={plan} />
                      {p.number}
                    </button>
                  ))}
                </nav>
              )}
              <div className="max-h-[90vh] overflow-auto bg-slate-200 p-3">
                <div className="mx-auto flex w-max flex-col gap-4" style={{ zoom: zoom / 100 }}>
                  {(continuous ? plan.pages : [current]).map((p) => (
                    <Sheet
                      key={p.number}
                      plan={plan}
                      page={p}
                      inspect={(box, line, pointLabel) => {
                        setIndex(p.number - 1);
                        pick({ box, line, pointLabel });
                      }}
                    />
                  ))}
                </div>
              </div>
            </>
          )}
        </fieldset>
      </details>
      {stored && !disabled && (
        <RuntimePanel
          key={stored.pid + stored.revision}
          input={{ ...stored, parameters: payload.trial.parameters, options: payload.options }}
          render={(plan: Plan, triggers) => (
            <Sheet
              plan={plan}
              triggers={triggers}
              page={plan.pages[0]}
              inspect={(b) => {
                if (idx.owners.get(b.id) === idx) select(idx.point(b.id));
              }}
            />
          )}
        />
      )}
    </>
  );
}
