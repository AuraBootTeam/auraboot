import { type OutputChart } from '../outputPolicy';

import { SealedPlot } from '../charts/Board';
import type { Series } from '../charts/model';
import { useBus } from '../panel/Panel';
import { PaperPick } from './paperPick';
import { useContext } from 'react';
import { address } from './coordinates';
import { useLabel } from './GridSetup';

type Label = { text: string; align: 'center' | 'left' | 'right' };
export type Box = {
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

export function Thumbnail({ page, plan }: { page: Segment; plan: Plan }) {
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
