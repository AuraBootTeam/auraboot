import { makeBlock } from './blockCommands';
import { clear, parseInput, selection, uid, validateGrid, write } from './grid/commands';
import { Coordinates } from './grid/coordinates';
import { addWindow } from './grid/structure';
import { formulaText, parseFormula } from './grid/language';
import { differs } from './history';
import { formulaText as metricText, numeric } from './modeling';
import type { Block, BlockReport, CellGridReport, Measure, ReportDocument } from './report';

type Label = (zh: string, en: string) => string;
export type Difference = { target: string; before: string; after: string };
export type Proposal = { next: ReportDocument; changes: Difference[] };
const kinds = {
  chart: ['图表', 'Chart'],
  table: ['明细表', 'Table'],
  groupedTable: ['分组表', 'Groups'],
  crossTab: ['交叉表', 'Pivot'],
  cards: ['指标卡', 'Cards'],
  richText: ['文本', 'Text'],
  pageBreak: ['分页符', 'Page break'],
  barcode: ['条码', 'Barcode'],
  watermark: ['水印', 'Watermark'],
} as const;
export function caption(b: Block, l: Label) {
  return l(kinds[b.kind][0], kinds[b.kind][1]);
}
function one<T extends { id: string; label: string }>(items: T[], name: string) {
  const a = items.filter((f) => f.label === name.trim() || f.id === name.trim());
  if (a.length !== 1) throw Error('BINDING');
  return a[0];
}
function point(a: string) {
  const [, col, row] = /^([A-Z]{1,3})([1-9]\d{0,4})$/i.exec(a)!;
  return {
    r: Number(row) - 1,
    c: [...col.toUpperCase()].reduce((n, x) => 26 * n + x.charCodeAt(0) - 64, 0) - 1,
  };
}
function cellText(d: CellGridReport, a: string, l: Label) {
  const idx = new Coordinates(d.layout),
    c = idx.get(point(a))?.content;
  if (!c) return '—';
  switch (c.kind) {
    case 'text':
      return c.text;
    case 'number':
      return c.value;
    case 'formula':
      return formulaText(c.expr, idx);
    case 'measure':
      return d.measures.find((m) => m.id === c.measure)?.label ?? '?';
    case 'dimension':
      return (
        d.datasets.find((ds) => ds.id === d.layout.dataset)?.fields.find((f) => f.id === c.field)
          ?.label ?? '?'
      );
    case 'window':
      return l('窗口计算', 'Window');
    default:
      throw Error('STRUCTURE');
  }
}
function describe(b: Block, d: BlockReport, l: Label) {
  const ds = 'dataset' in b ? d.datasets.find((a) => a.id === b.dataset) : undefined;
  const field = (id: string) => ds?.fields.find((f) => f.id === id)?.label;
  const metric = (id: string) => d.measures.find((m) => m.id === id)?.label;
  const label = caption(b, l);
  switch (b.kind) {
    case 'chart':
      return [
        label,
        field(b.category),
        ...b.series.map((s) => metric(s.measure)),
        b.shape === 'pie'
          ? l('饼图', 'Pie')
          : b.shape === 'donut'
            ? l('环形图', 'Donut')
            : b.series[0]?.mark === 'line'
              ? l('折线图', 'Line')
              : l('柱状图', 'Bars'),
      ].join(' · ');
    case 'groupedTable':
      return [label, ...b.groups.map((g) => field(g.field)), ...b.measures.map(metric)].join(' · ');
    case 'crossTab':
      return [
        label,
        b.rows.map(field).join(' / ') + ' × ' + b.columns.map(field).join(' / '),
        ...b.measures.map(metric),
      ].join(' · ');
    case 'cards':
      return [label, ...b.measures.map(metric)].join(' · ');
    case 'table':
      return [label, ...b.columns.map((c) => c.label)].join(' · ');
    case 'richText':
      return b.runs.map((r) => r.text).join('');
    default:
      return label;
  }
}
function blockEdit(d: BlockReport, line: string, l: Label): Difference {
  const blocks = d.layout.blocks;
  const name = (n: number) => l('区块 ', 'Block ') + n;
  const grouping = /^(?:区块|block\s*)(\d+)\s*(?:按(.+)分组|group by\s+(.+)|交换行列|swap)$/i.exec(
    line,
  );
  if (grouping) {
    const n = Number(grouping[1]),
      b = blocks[n - 1];
    if (!b) throw Error('BLOCK');
    const before = describe(b, d, l);
    const group = grouping[2] ?? grouping[3];
    if (group && b.kind === 'groupedTable') {
      const ds = d.datasets.find((s) => s.id === b.dataset)!;
      b.groups = group.split(/[,，]/).map((s) => ({ field: one(ds.fields, s).id, subtotal: true }));
    } else if (!group && b.kind === 'crossTab') {
      [b.rows, b.columns] = [b.columns, b.rows];
      [b.rowTotals, b.columnTotals] = [b.columnTotals, b.rowTotals];
    } else throw Error('BLOCK');
    return { target: name(n), before, after: describe(b, d, l) };
  }
  const add =
    /^(?:添加|新增|add\s+)(柱状图|折线图|饼图|分组表|交叉表|指标卡|明细表|分页符|文本|bar|line|pie|groups|pivot|cards|table|break|text)(?:\s+(.+))?$/i.exec(
      line,
    );
  const target = /^(?:删除|移除|remove\s+)(?:第|区块|block\s*)?(\d+)(?:个区块|区块)?$/i.exec(line);
  const modify =
    /^(?:把|将)?(?:第|区块|block\s*)(\d+)(?:个区块|区块)?\s*(?:改为|换成|to|移到|move)\s*(.+)$/i.exec(
      line,
    );
  const last = /^(?:改为|改成|换成|change to\s*)(柱状图|折线图|饼图|bar|line|pie)$/i.exec(line);
  const at = last
    ? blocks.map((b) => b.kind).lastIndexOf('chart')
    : Number(target?.[1] ?? modify?.[1]) - 1;
  const old = blocks[at];
  if (!add && !old) throw Error('BLOCK');
  const before = old ? describe(old, d, l) : '—';
  if (target) {
    if (blocks.length <= 1) throw Error('EMPTY');
    blocks.splice(at, 1);
    return { target: name(at + 1), before, after: '—' };
  }
  const type = (add?.[1] ?? modify?.[2] ?? last?.[1] ?? '').toLowerCase();
  if (modify && /^\d+$/.test(type) && /移到|move/i.test(line)) {
    const index = Number(type) - 1;
    if (!blocks[index]) throw Error('BLOCK');
    blocks.splice(at, 1);
    blocks.splice(index, 0, old);
    return { target: before, before: name(at + 1), after: name(index + 1) };
  }
  const arg = add?.[2]?.trim() ?? '';
  const [x, y, z, extra] = arg.split(/\s*[,，]\s*/);
  const ds = d.datasets[0],
    measures = d.measures.filter((m) => m.dataset === ds.id);
  const get = (s: string) => one(ds.fields, s).id;
  const metric = (s?: string) => (s ? one(measures, s).id : measures[0]?.id);
  let b: Block;
  if (/^(柱状图|折线图|饼图|bar|line|pie)$/.test(type)) {
    const chart = add ? makeBlock(d, 'chart') : old;
    if (chart.kind !== 'chart' || !chart.series.length || z !== undefined) throw Error('CHART');
    if (x) chart.category = get(x);
    if (y) chart.series[0].measure = metric(y);
    const pie = /饼图|pie/.test(type);
    if (pie && chart.series.length !== 1) throw Error('SERIES');
    chart.shape = pie ? 'pie' : 'cartesian';
    chart.series.forEach((s) => {
      s.mark = pie ? 'slice' : /折线图|line/.test(type) ? 'line' : 'bar';
    });
    b = chart;
  } else if (!add) throw Error('BLOCK');
  else if (/^(分组表|groups|交叉表|pivot)$/.test(type)) {
    const table = makeBlock(d, /分组表|groups/.test(type) ? 'groupedTable' : 'crossTab');
    if (extra !== undefined || !x || !measures.length) throw Error('BINDING');
    if (table.kind === 'groupedTable' && z === undefined) {
      table.groups = [{ field: get(x), subtotal: true }];
      table.measures = [metric(y)];
    } else if (table.kind === 'crossTab' && y && get(x) !== get(y)) {
      table.rows = [get(x)];
      table.columns = [get(y)];
      table.measures = [metric(z)];
    } else throw Error('BINDING');
    b = table;
  } else if (/^(指标卡|cards)$/.test(type)) {
    if (!measures.length) throw Error('BINDING');
    b = { kind: 'cards', id: uid(), dataset: ds.id, columns: 1, measures: [metric(arg)] };
  } else if (/^(文本|text)$/.test(type) && arg)
    b = { kind: 'richText', id: uid(), runs: [{ text: arg }] };
  else if (!arg && /^(明细表|table|分页符|break)$/.test(type))
    b = makeBlock(d, /明细表|table/.test(type) ? 'table' : 'pageBreak');
  else throw Error('BLOCK');
  if (add) blocks.push(b);
  return { target: name(add ? blocks.length : at + 1), before, after: describe(b, d, l) };
}
function gridEdit(d: CellGridReport, line: string, l: Label): Difference {
  const grid = d.layout,
    idx = new Coordinates(grid);
  const size =
    /^(?:第)?([A-Z]{1,3}|\d+)\s*(列宽|行高|width|height)\s*(?:设为|改为)?\s*(\d+)(?:mm|毫米)?$/i.exec(
      line,
    );
  if (size) {
    const width = /列宽|width/i.test(size[2]),
      value = Number(size[3]);
    const item = width ? grid.columns[point(size[1] + '1').c] : grid.rows[Number(size[1]) - 1];
    if (!item || value < 1 || value > 500) throw Error('SIZE');
    const prev = 'widthMm' in item ? item.widthMm : item.heightMm;
    if ('widthMm' in item) item.widthMm = value;
    else item.heightMm = value;
    return { target: size[1] + size[2], before: prev + ' mm', after: value + ' mm' };
  }
  const m =
    /^(?:把|将|清空|clear\s+)?([A-Z]{1,3}[1-9]\d*)\s*(?:(?:公式)?(?:改为|设为|写入|set\s+)?\s*(.*))$/i.exec(
      line,
    );
  if (!m) throw Error('CELL');
  const a = m[1].toUpperCase(),
    p = point(a),
    v = m[2].trim(),
    before = cellText(d, a, l);
  if (!idx.contains(p)) throw Error('CELL');
  const ds = d.datasets.find((f) => f.id === grid.dataset)!;
  const window = /^(同比|环比|yoy|mom)\s+([A-Z]+\d+)$/i.exec(v);
  if (/^(清空|clear)/i.test(line) && !v) clear(grid, selection(p));
  else if (window) {
    const source = idx.get(point(window[2]));
    if (!source || idx.get(p)) throw Error('WINDOW');
    addWindow(d, p, source.id, {
      op: 'growth',
      months: /同比|yoy/i.test(window[1]) ? 12 : 1,
      missing: 'null',
    });
  } else if (/^(维度|dimension)\s+/i.test(v)) {
    const f = one(ds.fields, v.replace(/^\S+\s+/, ''));
    write(grid, p, { kind: 'dimension', field: f.id, expand: 'down', order: 'source' });
  } else if (/^(指标|measure)\s+/i.test(v)) {
    const f = one(
      d.measures.filter((m) => m.dataset === ds.id),
      v.replace(/^\S+\s+/, ''),
    );
    write(grid, p, { kind: 'measure', measure: f.id });
  } else if (v.startsWith('=') || /改为|写入|设为|\sset\s/i.test(line))
    write(grid, p, parseInput(v, idx));
  else throw Error('CELL');
  return { target: a, before, after: window ? v : cellText(d, a, l) };
}
function source(doc: ReportDocument) {
  const layout = doc.layout;
  return layout.kind === 'cellGrid'
    ? doc.datasets.find((ds) => ds.id === layout.dataset)!
    : doc.datasets[0];
}

function nativeEdit(d: ReportDocument, line: string, l: Label): Difference {
  const charts = d.charts ?? [];
  const add =
    /^(?:添加交互|add interactive\s+)(柱状图|折线图|饼图|bar|line|pie)\s+([^,，]+)[,，]([^,，]+)$/i.exec(
      line,
    );
  const modify =
    /^(?:交互图|interactive\s+)(\d+)\s*(?:改为|to\s+)(柱状图|折线图|饼图|bar|line|pie)$/i.exec(
      line,
    );
  const remove = /^(?:删除交互图|remove interactive\s+)(\d+)$/i.exec(line);
  const n = add ? charts.length + 1 : Number(modify?.[1] ?? remove?.[1]);
  const old = charts[n - 1];
  const target = l('交互图 ', 'Interactive chart ') + n;
  const kind = add?.[1] ?? modify?.[2] ?? '';
  const mark = /^(柱状图|bar)$/i.test(kind)
    ? 'bar'
    : /^(折线图|line)$/i.test(kind)
      ? 'line'
      : 'pie';
  const markName = (s: string) =>
    s === 'bar' ? l('柱状图', 'Bar') : s === 'line' ? l('折线图', 'Line') : l('饼图', 'Pie');
  if (add) {
    const ds = source(d),
      category = one(ds.fields, add[2]),
      value = one(ds.fields, add[3]);
    if (!numeric(value) || value.id === category.id) throw Error('BINDING');
    const title = category.label + ' · ' + value.label;
    d.charts = [
      ...charts,
      {
        id: uid(),
        title,
        dataset: ds.id,
        levels: [category.id],
        aggregate: 'sum',
        field: value.id,
        mark,
        color: '#2563EB',
        group: 'sales',
      },
    ];
    return { target, before: '—', after: markName(mark) + ' · ' + title };
  }
  if (!old || !['bar', 'line', 'pie'].includes(old.mark)) throw Error('CHART');
  const before = markName(old.mark) + ' · ' + old.title;
  if (remove) {
    charts.splice(n - 1, 1);
    if (!charts.length) delete d.charts;
  } else old.mark = mark;
  return { target, before, after: remove ? '—' : markName(mark) + ' · ' + old.title };
}

function measureEdit(d: ReportDocument, m: RegExpExecArray, l: Label): Difference {
  const ds = source(d);
  const label = m[1].trim(),
    value = m[2].trim();
  const measures = d.measures.filter((v) => v.dataset === ds.id);
  const matches = measures.filter((v) => v.label === label);
  if (matches.length > 1) throw Error('BINDING');
  const old = matches[0];
  if (!label || (old && old.kind !== 'derived')) throw Error('METRIC');
  const common = {
    id: old?.id ?? uid(),
    label,
    dataset: ds.id,
    format: old?.format ?? { kind: 'number' as const, scale: 2 },
  };
  const expr = value.replace(/\[([^\]]+)\]/g, (_, s) => '@' + one(measures, s).id);
  const sum = /^(求和|sum|平均|avg)\((.+)\)$/i.exec(value);
  let next: Measure;
  if (sum && !old) {
    const f = one(ds.fields, sum[2]);
    if (!numeric(f)) throw Error('BINDING');
    next = {
      ...common,
      kind: 'aggregate',
      op: /平均|avg/i.test(sum[1]) ? 'avg' : 'sum',
      field: f.id,
    };
  } else
    next = {
      ...common,
      kind: 'derived',
      expr: parseFormula(
        '=' + expr,
        measures.map((v) => v.id),
      ).expr,
    };
  const before = old ? metricText(old.expr, d) : '—';
  if (old) d.measures[d.measures.indexOf(old)] = next;
  else d.measures.push(next);
  return { target: l('指标 ', 'Measure ') + label, before, after: value };
}
export function propose(doc: ReportDocument, input: string, l: Label): Proposal {
  const next = structuredClone(doc),
    changes: Difference[] = [];
  const lines = input
    .split(/[\n;；]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length || lines.length > 16 || input.length > 2048) throw Error('LIMIT');
  for (const raw of lines) {
    const line = raw.replace(/^(?:请帮我|然后|请|再|帮我)\s*/, '');
    const title = /^(?:把|将)?(?:报表)?标题(?:改为|设为|换成)\s*(.+)$|^title\s+(.+)$/i.exec(line);
    const page = /^(?:设置为|改为|切换到|改成)?(横向|纵向|landscape|portrait)(?:打印|排版)?$/i.exec(
      line,
    );
    const rows = /^(?:每页(?:显示|打印)?|page rows)\s*(\d+)\s*(?:行)?$/i.exec(line);
    const metric = /^(?:新增|修改|添加)?(?:计算)?(?:指标|metric\s+)\s*([^=]+)=(.+)$/i.exec(line);
    if (title) {
      const before = next.title,
        after = (title[1] ?? title[2]).trim();
      if (!after || after.length > 128) throw Error('TITLE');
      if (next.layout.kind === 'block') {
        const first = next.layout.blocks[0];
        if (
          first?.kind === 'richText' &&
          first.style === 'title' &&
          first.runs.length === 1 &&
          first.runs[0].text === before
        )
          first.runs[0].text = after;
      }
      next.title = after;
      changes.push({ target: l('报表标题', 'Report title'), before, after });
    } else if (page) {
      const desc = () =>
        next.page.orientation === 'landscape' ? l('横向', 'Landscape') : l('纵向', 'Portrait');
      const before = desc();
      next.page.orientation = /横向|landscape/i.test(page[1]) ? 'landscape' : 'portrait';
      changes.push({ target: l('打印方向', 'Orientation'), before, after: desc() });
    } else if (rows) {
      const before = String(next.page.maxDataRows);
      next.page.maxDataRows = Number(rows[1]);
      changes.push({ target: l('每页行数', 'Rows per page'), before, after: rows[1] });
    } else if (/^(?:添加交互|交互图|删除交互图|(?:add |remove )?interactive )/i.test(line))
      changes.push(nativeEdit(next, line, l));
    else if (metric) changes.push(measureEdit(next, metric, l));
    else
      changes.push(
        next.layout.kind === 'block'
          ? blockEdit(next as BlockReport, line, l)
          : gridEdit(next as CellGridReport, line, l),
      );
  }
  if (next.layout.kind === 'cellGrid') validateGrid(next.layout);
  if (!differs(next, doc)) throw Error('UNCHANGED');
  return { next, changes };
}
