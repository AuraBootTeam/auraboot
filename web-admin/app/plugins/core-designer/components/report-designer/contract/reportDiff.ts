import { differs } from './history';
import type { ReportDocument, Cell, Block } from './report';
import type { Label } from './inspection';
import { Coordinates } from './grid/coordinates';
import { formulaText } from './grid/language';

type Line = { label: string; before: string; after: string };
const equal = (a: unknown, b: unknown) => !differs(a, b);
function text(doc: ReportDocument, c: Cell, idx: Coordinates, t: Label) {
  const n = c.content;
  if (n.kind === 'text') return n.text;
  if (n.kind === 'number') return n.value;
  if (n.kind === 'formula')
    try {
      return formulaText(n.expr, idx);
    } catch {
      return t('公式', 'Formula');
    }
  if (n.kind === 'dimension')
    return (
      doc.datasets
        .find((d) => d.id === idx.owner(c.id).grid.dataset)
        ?.fields.find((f) => f.id === n.field)?.label ?? t('字段', 'Field')
    );
  if (n.kind === 'measure')
    return doc.measures.find((m) => m.id === n.measure)?.label ?? t('指标', 'Measure');
  if (n.kind === 'parameter')
    return doc.parameters.find((p) => p.id === n.param)?.label ?? t('参数', 'Parameter');
  return c.chart?.title ?? t('数据', 'Data');
}
function caption(b: Block, t: Label) {
  if (b.kind === 'richText') return b.runs.map((r) => r.text).join('');
  if (b.kind === 'watermark') return b.text;
  if ('title' in b && b.title) return b.title;
  if (b.kind === 'table') return b.columns.map((x) => x.label).join(' / ');
  return t('区块', 'Block');
}
export function compareReports(before: ReportDocument, after: ReportDocument, t: Label) {
  const rows: Line[] = [];
  let count = 0;
  function add(label: string, a: string, b: string) {
    count++;
    if (rows.length >= 200) return;
    rows.push({
      label,
      before: a.slice(0, 300),
      after: (a === b ? b + ' · ' + t('配置有变化', 'Settings changed') : b).slice(0, 330),
    });
  }
  const none = t('无', 'None');
  function section(label: string, a: unknown, b: unknown) {
    if (equal(a, b)) return;
    const show = (v: unknown) =>
      v == null
        ? none
        : Array.isArray(v)
          ? String(v.length)
          : typeof v === 'string' || typeof v === 'number'
            ? String(v)
            : t('已配置', 'Configured');
    add(label, show(a), show(b));
  }
  section(t('标题', 'Title'), before.title, after.title);
  section(t('说明', 'Description'), before.description, after.description);
  const a = before.layout,
    b = after.layout;
  if (a.kind !== b.kind)
    add(
      t('设计模式', 'Layout'),
      a.kind === 'block' ? 'Block' : 'CellGrid',
      b.kind === 'block' ? 'Block' : 'CellGrid',
    );
  if (a.kind === 'block' && b.kind === 'block') {
    const old = new Map(a.blocks.map((x, i) => [x.id, { x, i }]));
    const next = new Map(b.blocks.map((x, i) => [x.id, { x, i }]));
    for (const id of new Set([...old.keys(), ...next.keys()])) {
      const left = old.get(id),
        right = next.get(id);
      if (left?.i === right?.i && equal(left?.x, right?.x)) continue;
      add(
        t('区块', 'Block'),
        left ? left.i + 1 + ' · ' + caption(left.x, t) : none,
        right ? right.i + 1 + ' · ' + caption(right.x, t) : none,
      );
    }
  }
  if (a.kind === 'cellGrid' && b.kind === 'cellGrid' && !equal(a, b)) {
    const left = new Coordinates(a),
      right = new Coordinates(b);
    for (const id of new Set([...left.owners.keys(), ...right.owners.keys()])) {
      const x = left.owners.has(id) ? left.byId(id) : undefined;
      const y = right.owners.has(id) ? right.byId(id) : undefined;
      const from = x ? left.label(id) : '',
        to = y ? right.label(id) : '';
      if (from === to && equal(x, y)) continue;
      add(
        from && to && from !== to ? from + ' → ' + to : from || to,
        x ? text(before, x, left, t) : none,
        y ? text(after, y, right, t) : none,
      );
    }
    const config = (idx: Coordinates) =>
      Array.from(idx.sheets.values(), ({ grid }) => {
        const { cells, tabs, ...settings } = grid;
        void cells;
        void tabs;
        return settings;
      });
    section(t('工作表与行列', 'Sheets and axes'), config(left), config(right));
  }
  for (const [name, title] of [
    ['parameters', t('参数', 'Input')],
    ['measures', t('指标', 'Measure')],
    ['charts', t('图表', 'Chart')],
  ] as const) {
    const labels = (doc: ReportDocument) =>
      new Map((doc[name] ?? []).map((x) => [x.id, 'label' in x ? x.label : x.title]));
    const left = labels(before),
      right = labels(after);
    for (const id of new Set([...left.keys(), ...right.keys()]))
      section(title, left.get(id), right.get(id));
  }
  for (const [key, title] of [
    ['datasets', t('数据集', 'Datasets')],
    ['measures', t('指标', 'Measures')],
    ['parameters', t('参数', 'Inputs')],
    ['panel', t('参数面板与事件', 'Panel and events')],
    ['charts', t('图表', 'Charts')],
    ['styles', t('样式', 'Styles')],
    ['page', t('纸张', 'Page')],
    ['bands', t('页眉页脚', 'Bands')],
    ['policy', t('报表策略', 'Policy')],
    ['execution', t('执行', 'Execution')],
    ['stage', t('大屏', 'Stage')],
    ['chartRefreshSeconds', t('刷新间隔', 'Refresh interval')],
  ] as const)
    section(title, before[key], after[key]);
  section(
    t('填报', 'Entry'),
    'fill' in before ? before.fill : null,
    'fill' in after ? after.fill : null,
  );
  return { rows, count };
}
