import type { GridChart } from '../report';
import { GridError, type Coordinates, type Point } from './coordinates';
import { chartVector } from './chartVector';
import type { openPackage } from './xlsxPackage';
const all = (root: Document | Element, name: string) =>
  Array.from(root.getElementsByTagNameNS('*', name));
const first = (root: Document | Element, name: string) => all(root, name)[0];
const value = (root: Document | Element, name: string) =>
  first(root, name)?.getAttribute('val') ?? '';
const text = (root: Document | Element, name: string) => first(root, name)?.textContent ?? '';
export async function readCharts(
  read: Awaited<ReturnType<typeof openPackage>>,
  path: string,
  xml: Document,
  warnings: Set<string>,
) {
  async function related(base: string, node: Element, kind: string) {
    const id = node.getAttributeNS(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'id',
    );
    const parts = base.split('/');
    const file = parts.pop();
    const rels = await read(parts.join('/') + '/_rels/' + file + '.rels');
    const rel = all(rels, 'Relationship').find((r) => id && r.getAttribute('Id') === id);
    const match = /^(?:\.\.\/|\/xl\/)(drawings|charts)\/([\w.-]+\.xml)$/.exec(
      rel?.getAttribute('Target') ?? '',
    );
    if (!match || match[1] !== kind || rel?.getAttribute('TargetMode') === 'External')
      throw new GridError('PACKAGE');
    return 'xl/' + kind + '/' + match[2];
  }
  const result: { start: Point; end: Point; chart: Document }[] = [];
  const drawing = first(xml, 'drawing');
  if (!drawing) return result;
  const drawingPath = await related(path, drawing, 'drawings');
  const body = await read(drawingPath);
  const anchors = all(body, 'twoCellAnchor');
  if (anchors.length > 64) throw new GridError('LIMIT');
  for (const anchor of anchors) {
    const chart = first(anchor, 'chart');
    if (!chart) continue;
    const corner = (name: string) => {
      const node = first(anchor, name);
      if (!node) throw new GridError('PACKAGE');
      const r = Number(text(node, 'row')),
        c = Number(text(node, 'col'));
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r > 10000 || c > 1024)
        throw new GridError('LIMIT');
      return { r, c };
    };
    const start = corner('from'),
      end = corner('to');
    const rows = end.r - start.r,
      cols = end.c - start.c;
    if (rows < 1 || cols < 1 || rows > 64 || cols > 64) {
      warnings.add(path + ' · chart span');
      continue;
    }
    result.push({ start, end, chart: await read(await related(drawingPath, chart, 'charts')) });
  }
  if (all(body, 'graphicFrame').length !== result.length || first(body, 'pic') || first(body, 'sp'))
    warnings.add(path + ' · objects');
  return result;
}
export function decodeChart(
  idx: Coordinates,
  doc: Document,
  start: Point,
  end: Point,
  layer: number,
): GridChart {
  function refs(node: Element) {
    const formula = text(node, 'f').replaceAll('$', '');
    const bang = formula.lastIndexOf('!');
    const prefix = formula.slice(0, bang + 1);
    const [a, b] = formula.slice(bang + 1).split(':');
    const from = idx.ref(prefix + a, 0).cell,
      to = b ? idx.ref(prefix + b, 0).cell : undefined;
    return { from, to, ids: chartVector(idx, from, to) };
  }
  const right = new Set(
    all(doc, 'valAx')
      .filter((n) => value(n, 'axPos') === 'r')
      .map((n) => value(n, 'axId')),
  );
  const title = first(doc, 'title');
  const result: GridChart = {
    category: '',
    title: title
      ? all(title, 't')
          .map((n) => n.textContent)
          .join('')
          .slice(0, 60) || undefined
      : undefined,
    series: [],
    floating: { rows: end.r - start.r, columns: end.c - start.c, layer },
  };
  const limits: {
    key: 'threshold' | 'rightThreshold';
    raw: string;
    value: number;
    cat: ReturnType<typeof refs>;
  }[] = [];
  for (const s of all(doc, 'ser')) {
    const parent = s.parentElement!;
    if (
      !['barChart', 'lineChart'].includes(parent.localName) ||
      !first(s, 'cat') ||
      !first(s, 'val')
    )
      throw new GridError('REF');
    const cat = refs(first(s, 'cat'));
    const isRight = all(parent, 'axId').some((n) => right.has(n.getAttribute('val') ?? ''));
    const literal = first(first(s, 'val'), 'numLit');
    if (literal && parent.localName === 'lineChart') {
      const title = first(s, 'tx') ? text(first(s, 'tx'), 'v') : '';
      const prefix = isRight ? 'R · ' : 'L · ';
      const raw = title.slice(prefix.length);
      const key = isRight ? 'rightThreshold' : 'threshold';
      const points = all(literal, 'pt');
      if (
        !title.startsWith(prefix) ||
        raw.length > 48 ||
        !/^-?(0|[1-9][0-9]*)([.][0-9]+)?$/.test(raw) ||
        result[key] !== undefined ||
        points.length !== cat.ids.length ||
        !points.every(
          (pt) =>
            text(pt, 'v').trim() !== '' && Number(text(pt, 'v')) === Number(text(points[0], 'v')),
        )
      )
        throw new GridError('REF');
      limits.push({ key, raw, value: Number(text(points[0], 'v')), cat });
      result[key] = raw;
      continue;
    }
    if (result.series.length >= 12) throw new GridError('LIMIT');
    if (['1', 'true'].includes(value(parent, 'showVal'))) result.labels = true;
    const vals = refs(first(s, 'val'));
    if (result.category && (result.category !== cat.from || cat.to !== result.categoryEnd))
      throw new GridError('REF');
    if (cat.ids.length !== vals.ids.length) throw new GridError('REF');
    result.category = cat.from;
    result.categoryEnd = cat.to;
    const mark = parent.localName === 'barChart' ? 'bar' : 'line';
    result.series.push({
      source: vals.from,
      end: vals.to,
      label:
        (first(s, 'tx') ? text(first(s, 'tx'), 'v') : '').slice(0, 60) ||
        'S' + (result.series.length + 1),
      mark,
      axis: isRight ? 'right' : 'left',
      color: /^[0-9a-f]{6}$/i.test(value(s, 'srgbClr')) ? '#' + value(s, 'srgbClr') : '#2563eb',
    });
    if (mark === 'bar') {
      const mode = value(parent, 'grouping');
      result.stack =
        mode === 'percentStacked' ? 'percent' : mode === 'stacked' ? 'stacked' : 'none';
    }
  }
  for (const { key, raw, value, cat } of limits) {
    const axis = key === 'threshold' ? 'left' : 'right';
    const percent =
      result.stack === 'percent' && result.series.some((s) => s.mark === 'bar' && s.axis === axis);
    if (
      cat.from !== result.category ||
      cat.to !== result.categoryEnd ||
      value !== Number(raw) / (percent ? 100 : 1)
    )
      throw new GridError('REF');
  }
  if (!result.series.length) throw new GridError('REF');
  return result;
}
