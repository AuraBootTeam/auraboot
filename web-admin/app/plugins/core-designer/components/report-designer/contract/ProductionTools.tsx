import { useState } from 'react';
import { applyHeader, headerCells, sizeTracks, validMm, type Heading } from './production';
import { buttonClass as btn, inputClass as input, useLabel } from './grid/GridSetup';
import { rectangle, address } from './grid/coordinates';
import { type Edit, type Selection } from './grid/commands';
import type { CellGridReport } from './report';

export function HeaderPreview({ columns }: { columns: Heading[] }) {
  const { cells } = headerCells(columns);
  return (
    <span
      data-testid="header-preview"
      className="grid gap-px overflow-auto rounded border border-blue-200 bg-blue-200 text-center text-xs"
      style={{
        gridTemplateColumns: columns
          .map((c) => 'minmax(42px,' + (c.widthMm || 28) + 'fr)')
          .join(' '),
      }}
    >
      {cells.map((x) => (
        <span
          key={x.c + '-' + x.r}
          className={
            'flex items-center justify-center p-2 break-all ' +
            (x.r === 0 ? 'bg-blue-100 font-medium text-blue-950' : 'bg-white text-slate-700')
          }
          style={{
            gridColumn: x.c + 1 + ' / span ' + x.cols,
            gridRow: x.r + 1 + ' / span ' + x.rows,
          }}
        >
          {x.label}
        </span>
      ))}
    </span>
  );
}
export function HeaderDesigner({
  columns,
  apply,
  whole = false,
}: {
  whole?: boolean;
  columns: Heading[];
  apply: (next: Heading[]) => boolean;
}) {
  const t = useLabel();
  const [rows, set] = useState(() =>
    columns.map((c) => ({
      label: c.label,
      path: c.headings?.join(' / ') ?? '',
      width: String(c.widthMm ?? ''),
    })),
  );
  const next = rows.map((r) => ({
    label: r.label.trim(),
    headings: r.path.trim() ? r.path.split('/').map((x) => x.trim()) : [],
    widthMm: r.width ? Number(r.width) : undefined,
  }));
  const valid =
    next.length > 0 &&
    next.every(
      (c) =>
        c.label &&
        c.headings.length <= 3 &&
        c.headings.every((x) => x && x.length <= 128) &&
        (c.widthMm === undefined || validMm(c.widthMm)),
    );
  const [saved, mark] = useState(false);
  return (
    <div
      data-testid="header-designer"
      className="min-w-0 flex-1 space-y-2 rounded-md border border-slate-200 bg-white p-3 text-xs"
    >
      <p>
        {t(
          '用 / 分隔最多三级分组，相邻同级自动合并。空列宽按可用空间分配。',
          'Use / for up to three levels. Adjacent siblings merge. Leave widths blank for automatic sizing.',
        )}
      </p>
      <HeaderPreview columns={next} />
      <div className="max-h-80 space-y-1 overflow-auto">
        {rows.map((row, i) => (
          <div
            key={i}
            className={
              whole
                ? 'grid grid-cols-[1fr_68px] gap-1 border-b border-slate-200 py-2'
                : 'grid grid-cols-[1fr_1fr_80px] gap-1'
            }
          >
            {(['path', 'label', 'width'] as const).map((k, j) => {
              const name = [
                t('分组路径', 'Header path'),
                t('末级标题', 'Leaf label'),
                t('宽 mm', 'Width mm'),
              ][j];
              return (
                <label className={whole && j === 0 ? 'col-span-2 min-w-0' : 'min-w-0'} key={k}>
                  {whole ? (j === 0 ? i + 1 + ' · ' : '') + name : !i && name}
                  <input
                    type={j === 2 ? 'number' : 'text'}
                    step={j === 2 ? 0.1 : undefined}
                    maxLength={j === 1 ? 128 : 390}
                    value={row[k]}
                    title={row[k]}
                    aria-label={name + ' ' + (i + 1)}
                    className={input + ' w-full'}
                    onChange={(e) => {
                      mark(false);
                      set(rows.map((v, n) => (n === i ? { ...v, [k]: e.target.value } : v)));
                    }}
                  />
                </label>
              );
            })}
          </div>
        ))}
      </div>
      <button
        type="button"
        disabled={!valid || saved}
        className={btn}
        onClick={() => mark(apply(next))}
      >
        {saved ? t('已应用', 'Applied') : t('应用分级表头', 'Apply grouped header')}
      </button>
      {!valid && (
        <p role="alert">
          {t(
            '检查标题、分组层数和列宽（1–500 mm）。',
            'Check labels, levels and widths (1–500 mm).',
          )}
        </p>
      )}
    </div>
  );
}

export function GridProduction({
  doc,
  areas,
  run,
}: {
  doc: CellGridReport;
  areas: Selection[];
  run: (edit: Edit) => boolean;
}) {
  const t = useLabel();
  const [width, w] = useState(''),
    [height, h] = useState('');
  const valid = (width || height) && (!width || validMm(+width)) && (!height || validMm(+height));
  const area = areas.at(-1)!;
  const { top, left, right, bottom } = rectangle(area.start, area.end);
  const columns = doc.layout.columns
    .slice(left, right + 1)
    .map((x, i) => ({ widthMm: x.widthMm, label: address({ r: 0, c: left + i }).slice(0, -1) }));
  return (
    <div className="w-full space-y-2" data-testid="grid-production">
      <div className="flex flex-wrap items-center gap-2">
        <label>
          {t('批量列宽 mm', 'Batch width mm')}{' '}
          <input
            className={input + ' w-24'}
            type="number"
            step=".1"
            value={width}
            onChange={(e) => w(e.target.value)}
          />
        </label>
        <label>
          {t('批量行高 mm', 'Batch height mm')}{' '}
          <input
            className={input + ' w-24'}
            type="number"
            step=".1"
            value={height}
            onChange={(e) => h(e.target.value)}
          />
        </label>
        <button
          className={btn}
          disabled={!valid}
          onClick={() =>
            run((d) =>
              sizeTracks(d, areas, width ? +width : undefined, height ? +height : undefined),
            )
          }
        >
          {t('应用至选区', 'Size selection')}
        </button>
        <button
          className={btn}
          disabled={top !== 0 || bottom >= 99 || bottom + 1 >= doc.layout.rows.length}
          onClick={() =>
            run((d) => {
              d.layout.repeatHeaderRows = bottom + 1;
              for (const row of d.layout.rows.slice(0, bottom + 1)) {
                delete row.breakAfter;
                delete row.keepWithNext;
              }
            })
          }
        >
          {t('选区设为重复标题', 'Repeat selected rows')}
        </button>
      </div>
      <p>
        {t(
          '从首行选择连续列，在空白区域创建跨页表头。',
          'Select consecutive columns from row one to build a repeating header in empty cells.',
        )}
      </p>
      {top === 0 && areas.length === 1 && columns.length <= 48 && (
        <HeaderDesigner
          key={JSON.stringify([left, right, columns])}
          columns={columns}
          apply={(next) => run((d) => applyHeader(d, area, next))}
        />
      )}
    </div>
  );
}
