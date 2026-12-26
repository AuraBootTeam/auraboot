import Decimal from 'decimal.js';
import { headerRows } from './headerRows';
import { eligible, aggregateReport, type Industry, type Mapping } from './industry';
import type { Inspection, Revision } from './catalog';
import { openPackage } from './grid/xlsxPackage';
export type Evidence = {
  digest: string;
  groups: { key: unknown[]; values: Record<string, number | null> }[];
  totals: Record<string, number | null>;
  sources: { id: string; rows: number }[];
  instances?: { id: string; row: unknown[]; column?: unknown[]; value: string | null }[];
};
const clean = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '');
export function matchFields(headers: string[], source: Inspection): Mapping {
  const names = headers.map(clean).filter(Boolean);
  if (new Set(names).size !== names.length) throw Error('AMBIGUOUS');
  function match(fields: Inspection['fields']) {
    const choices = fields.filter(
      (f) => names.includes(clean(f.id)) || names.includes(clean(f.label)),
    );
    if (choices.length !== 1) throw Error('AMBIGUOUS');
    return choices[0].id;
  }
  return {
    dimension: match(source.fields.filter((f) => source.grain.includes(f.id))),
    metric: match(eligible(source)),
  };
}
export async function sheetMapping(file: File, r: Inspection) {
  const read = await openPackage(file);
  const shared = Array.from(
    (await read('xl/sharedStrings.xml', true)).querySelectorAll('si'),
    (n) => n.textContent ?? '',
  );
  const book = await read('xl/workbook.xml'),
    rels = await read('xl/_rels/workbook.xml.rels');
  const sheets = Array.from(book.querySelectorAll('sheets > sheet'));
  if (!sheets.length || sheets.length > 16) throw Error('HEADERS');
  const matches = new Map<string, Mapping>();
  for (const sheet of sheets) {
    if (['hidden', 'veryHidden'].includes(sheet.getAttribute('state') ?? '')) continue;
    const id = sheet.getAttribute('r:id');
    const link = Array.from(rels.querySelectorAll('Relationship')).find(
      (n) => n.getAttribute('Id') === id,
    );
    const target = link?.getAttribute('Target') ?? '';
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    if (
      !/^xl\/worksheets\/[^/]+\.xml$/.test(path) ||
      link?.getAttribute('TargetMode') === 'External'
    )
      throw Error('HEADERS');
    for (const names of headerRows(await read(path), shared)) {
      try {
        const match = matchFields(names, r);
        matches.set(JSON.stringify(match), match);
        break;
      } catch {
        continue;
      }
    }
  }
  if (matches.size === 1) return [...matches.values()][0];
  throw Error('HEADERS');
}
export function propose(prompt: string, release: Revision, r: Inspection) {
  const comparison =
    prompt.trim().match(/^按\s*(.+?)\s*对比\s*(.+?)\s+与\s+(.+?)\s*(图表|表格)$/) ??
    prompt.trim().match(/^by\s+(.+?)\s+compare\s+(.+?)\s+and\s+(.+?)\s+(chart|grid)$/i);
  const query = comparison
    ? [prompt, comparison[1], 'sum', comparison[2], comparison[4]]
    : (prompt.trim().match(/^按\s*(.+?)\s*(汇总|平均|最大|最小|每笔均值)\s*(.+?)\s*(图表|表格)$/) ??
      prompt.trim().match(/^by\s+(.+?)\s+(sum|avg|max|min|per row)\s+(.+?)\s+(chart|grid)$/i));
  if (!query) throw Error('PROMPT');
  const [, group, action, value, layout] = query;
  const zh = prompt.trim().startsWith('按');
  function resolve(name: string, fields: Inspection['fields']) {
    const options = fields.filter((f) => [f.id, f.label].map(clean).includes(clean(name)));
    if (options.length !== 1) throw Error('AMBIGUOUS');
    return options[0].id;
  }
  const m = {
    dimension: resolve(
      group,
      r.fields.filter((f) => r.grain.includes(f.id)),
    ),
    metric: resolve(value, eligible(r)),
  };
  const peer = comparison ? resolve(comparison[3], eligible(r)) : undefined;
  const actions: Record<string, Industry[5]> = {
    汇总: 'sum',
    平均: 'avg',
    最大: 'max',
    最小: 'min',
    sum: 'sum',
    avg: 'avg',
    min: 'min',
    max: 'max',
  };
  const op = actions[action.toLowerCase()];
  const grid = /表格|grid/i.test(layout);
  const caption = comparison ? value + ' vs ' + comparison[3] : action + ' ' + value;
  const doc = aggregateReport(release, r, m, zh, grid, caption, op ?? 'sum', peer);
  if (!op) {
    doc.measures[0].label = zh ? '合计' : 'Sum';
    doc.measures.push({
      kind: 'derived',
      id: 'perRecord',
      dataset: 'main',
      label: caption,
      format: { kind: 'number', scale: 2 },
      expr: {
        kind: 'binary',
        op: 'div',
        left: { kind: 'measure', measure: 'indicator' },
        right: { kind: 'measure', measure: 'entries' },
      },
    });
    if (doc.layout.kind === 'block') {
      for (const block of doc.layout.blocks) {
        if (block.kind === 'chart') block.series[0].measure = 'perRecord';
        if (block.kind === 'groupedTable' || block.kind === 'cards')
          block.measures.unshift('perRecord');
      }
    } else
      for (const cell of doc.layout.cells)
        if (cell.content.kind === 'measure' && cell.content.measure === 'indicator')
          cell.content.measure = 'perRecord';
  }
  return {
    doc,
    m,
    peer,
    operation: op ?? 'SUM / COUNT(*)',
    measure: op ? 'indicator' : 'perRecord',
  };
}
export function explain(e: Evidence, key: string, question: string) {
  const data = e.groups.flatMap((g) => {
    const value = g.values[key];
    return typeof value === 'number' && Number.isFinite(value)
      ? [{ label: g.key.join(' / '), value }]
      : [];
  });

  const q = question.trim().toLowerCase();
  if (['合计', '总值', 'total'].includes(q)) {
    if (!e.sources.some((s) => s.rows > 0)) return;
    const total = e.totals[key];
    return typeof total === 'number' && Number.isFinite(total)
      ? { rows: [{ label: question, value: total }] }
      : undefined;
  }
  if (!data.length || data.length !== e.groups.length) return;
  if (['最大差异', 'gap'].includes(q) && key === 'indicator') {
    const rows = data.map((d, i) => {
      const other = e.groups[i].values.comparison;
      if (typeof other !== 'number' || !Number.isFinite(other)) return;
      const diff = new Decimal(d.value).minus(other);
      return {
        label: d.label + ' · ' + d.value + ' − (' + other + ')',
        value: diff.toString(),
        size: diff.abs(),
      };
    });
    if (
      rows.some((row) => !row) ||
      new Set(e.groups.map((g) => JSON.stringify(g.key))).size !== rows.length
    )
      return;
    const max = rows.reduce((v, row) => Decimal.max(v, row!.size), new Decimal(0));
    return { rows: rows.filter((row) => row?.size.eq(max)).map((row) => row!) };
  }
  if (['最高', '最低', 'max', 'min'].includes(q)) {
    const best = (q === '最高' || q === 'max' ? Math.max : Math.min)(...data.map((d) => d.value));
    return { rows: data.filter((d) => d.value === best) };
  }
  if (!['异常', 'outliers'].includes(q) || data.length < 5) return;
  const median = (values: number[]) => {
    const s = [...values].sort((a, b) => a - b);
    return (s[Math.floor((s.length - 1) / 2)] + s[Math.floor(s.length / 2)]) / 2;
  };
  const middle = median(data.map((d) => d.value));
  const mad = median(data.map((d) => Math.abs(d.value - middle)));
  if (!mad || !Number.isFinite(mad)) return;
  return { rows: data.filter((d) => Math.abs(d.value - middle) > 3 * mad), middle, mad };
}

export function gridEvidence(
  e: Evidence,
  proposal: Pick<ReturnType<typeof propose>, 'doc' | 'measure'>,
) {
  const layout = proposal.doc.layout;
  if (layout.kind !== 'cellGrid') return e;
  const groups = new Map<string, Evidence['groups'][number]>();
  for (const cell of layout.cells) {
    if (cell.row !== layout.rows[1].id || cell.content.kind !== 'measure') continue;
    const key = cell.content.measure;
    if (key !== proposal.measure && key !== 'comparison') continue;
    for (const item of e.instances ?? []) {
      if (item.id !== cell.id || !item.row.length) continue;
      const k = JSON.stringify(item.row);
      const group: Evidence['groups'][number] = groups.get(k) ?? { key: item.row, values: {} };
      if (key in group.values) throw Error('DUPLICATE_GROUP');
      group.values[key] =
        item.value === null || !String(item.value).trim() ? null : Number(item.value);
      groups.set(k, group);
    }
  }
  return { ...e, groups: [...groups.values()] };
}
