import { useEffect, useRef, useState } from 'react';
import type { CellGridReport, ImportSheet, Style } from '../report';
import { Coordinates, columnName } from './coordinates';
import { tabs } from './workbook';
import { useLabel } from './GridSetup';

function offsets(sizes: number[]) {
  const out = [0];
  for (const size of sizes) out.push(out[out.length - 1] + size);
  return out;
}

function paint(
  canvas: HTMLCanvasElement,
  s: ImportSheet,
  doc: CellGridReport,
  i: number,
  original: boolean,
) {
  const g = tabs(doc)[i].layout;
  const current = new Coordinates(g);
  const widths = g.columns.map((x) => x.widthMm),
    heights = g.rows.map((x) => x.heightMm);
  const x = offsets(original ? s.widths! : widths),
    y = offsets(original ? s.heights! : heights);
  const width = Math.max(offsets(widths).at(-1)!, offsets(s.widths!).at(-1)!);
  const height = Math.max(offsets(heights).at(-1)!, offsets(s.heights!).at(-1)!);
  const scale = Math.min(4, 1200 / width, 900 / height);
  canvas.width = Math.ceil(width * scale) + 2;
  canvas.height = Math.ceil(height * scale) + 2;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(1, 1);
  ctx.scale(scale, scale);
  const refs = new Map(s.checks.map((c) => [c.id, c.ref]));
  const cells = new Map<string, { text: string; style?: Style }>();
  for (const c of s.checks) {
    const live = current.owners.has(c.id) ? current.byId(c.id) : undefined;
    if (!original && !live) continue;
    const content = original ? c.content : live!.content;
    cells.set(original ? c.ref : current.label(c.id), {
      text: content.kind === 'text' ? content.text : (c.original ?? c.formula ?? ''),
      style: original ? c.appearance : doc.styles.find((style) => style.id === live?.style),
    });
  }
  const merges = new Map(
    (original ? s.merges : g.merges).map((m) => [
      original ? refs.get(m.anchor) : current.label(m.anchor),
      m,
    ]),
  );
  const covered = new Set<string>();
  for (let r = 0; r < y.length - 1; r++)
    for (let c = 0; c < x.length - 1; c++) {
      const ref = columnName(c) + (r + 1);
      if (covered.has(ref)) continue;
      const merge = merges.get(ref),
        right = c + (merge?.columnSpan ?? 1),
        bottom = r + (merge?.rowSpan ?? 1);
      if (merge)
        for (let a = r; a < bottom; a++)
          for (let b = c; b < right; b++) covered.add(columnName(b) + (a + 1));
      const w = x[right] - x[c],
        h = y[bottom] - y[r],
        cell = cells.get(ref),
        style = cell?.style;
      ctx.fillStyle = style?.fill ?? '#ffffff';
      ctx.fillRect(x[c], y[r], w, h);
      ctx.strokeStyle = style?.border === 'all' ? '#334155' : '#cbd5e1';
      ctx.lineWidth = 0.2;
      ctx.strokeRect(x[c], y[r], w, h);
      if (!cell?.text) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x[c], y[r], w, h);
      ctx.clip();
      ctx.fillStyle = style?.color ?? '#0f172a';
      ctx.textAlign = style?.align ?? 'left';
      ctx.textBaseline = 'middle';
      ctx.font =
        (style?.bold ? 'bold ' : '') + ((style?.fontPt ?? 10) * 25.4) / 72 + 'px sans-serif';
      ctx.fillText(
        cell.text,
        x[c] + (style?.align === 'right' ? w - 1 : style?.align === 'center' ? w / 2 : 1),
        y[r] + h / 2,
      );
      ctx.restore();
    }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

export function LayoutProof({ doc }: { doc: CellGridReport }) {
  const t = useLabel(),
    a = useRef<HTMLCanvasElement>(null),
    b = useRef<HTMLCanvasElement>(null),
    overlay = useRef<HTMLCanvasElement>(null);
  const [index, choose] = useState(0),
    [open, toggle] = useState(false),
    [pixels, count] = useState(0);
  const sheets = doc.workbookProof!.sheets;
  const sheet = sheets[index];
  const ready = !!(sheet?.widths && sheet.heights && tabs(doc)[index]);
  useEffect(() => {
    if (!open || !ready || !a.current || !b.current || !overlay.current) return;
    const source = paint(a.current, sheet, doc, index, true),
      target = paint(b.current, sheet, doc, index, false);
    let changed = 0;
    for (let j = 0; j < source.data.length; j += 4) {
      if (
        source.data[j] !== target.data[j] ||
        source.data[j + 1] !== target.data[j + 1] ||
        source.data[j + 2] !== target.data[j + 2]
      ) {
        target.data.set([225, 29, 72, 255], j);
        changed++;
      } else target.data[j + 3] = 64;
    }
    overlay.current.width = source.width;
    overlay.current.height = source.height;
    overlay.current.getContext('2d')!.putImageData(target, 0, 0);
    count(changed);
  }, [open, doc, sheet, index, ready]);
  return (
    <details data-testid="layout-proof" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary className="cursor-pointer text-blue-700">
        {t('版式并排核对', 'Compare layouts side by side')}
      </summary>
      <select
        value={index}
        onChange={(e) => choose(Number(e.target.value))}
        aria-label={t('核对工作表', 'Comparison sheet')}
      >
        {sheets.map((s, k) => (
          <option key={s.name} value={k}>
            {s.name}
          </option>
        ))}
      </select>
      {ready && (
        <>
          <p>
            {t(
              '统一缩放并使用相同样例值，红色标记预览像素差异',
              'Same scale and sample values. Red marks changed preview pixels',
            )}{' '}
            · {pixels}
          </p>
          <div className="grid gap-2 sm:grid-cols-3">
            {[a, b, overlay].map((ref, k) => (
              <figure key={k} className="overflow-auto rounded border p-2">
                <figcaption>
                  {[t('原模板', 'Original'), t('当前报表', 'Report'), t('差异', 'Differences')][k]}
                </figcaption>
                <canvas className="max-w-full" ref={ref} />
              </figure>
            ))}
          </div>
        </>
      )}
    </details>
  );
}
