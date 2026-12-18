import { eligible, aggregateReport, type Industry, type Mapping } from './industry';
import type { Inspection, Revision } from './catalog';
import { openPackage } from './grid/xlsxPackage';
export type Evidence = {
  digest: string;
  groups: { key: unknown[]; values: Record<string, number | null> }[];
  totals: Record<string, number | null>;
  sources: { id: string; rows: number }[];
  instances?: { id: string; row: unknown[]; value: string | null }[];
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
  const sheet = await read('xl/worksheets/sheet1.xml');
  for (const row of Array.from(sheet.querySelectorAll('sheetData > row')).slice(0, 10)) {
    if (row.querySelector('f')) continue;
    const names = Array.from(row.querySelectorAll('c'), (c) => {
      const value = c.querySelector('v')?.textContent ?? '';
      return c.getAttribute('t') === 's'
        ? (shared[Number(value)] ?? '')
        : (c.querySelector('is')?.textContent ?? value);
    });
    try {
      return matchFields(names, r);
    } catch {
      continue;
    }
  }
  throw Error('HEADERS');
}
export function propose(prompt: string, release: Revision, r: Inspection) {
  const query =
    prompt.trim().match(/^按\s*(.+?)\s*(汇总|平均|最大|最小|每笔均值)\s*(.+?)\s*(图表|表格)$/) ??
    prompt.trim().match(/^by\s+(.+?)\s+(sum|avg|max|min|per row)\s+(.+?)\s+(chart|grid)$/i);
  if (!query) throw Error('PROMPT');
  const [, group, action, value, layout] = query;
  const zh = prompt.trim().startsWith('按');
  const m = matchFields([group, value], r);
  const byId = (id: string) => r.fields.find((f) => f.id === id)!;
  if (![byId(m.dimension).id, byId(m.dimension).label].map(clean).includes(clean(group)))
    throw Error('GRAIN');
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
  const caption = action + ' ' + value;
  const doc = aggregateReport(release, r, m, zh, grid, caption, op ?? 'sum');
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
  return { doc, m, operation: op ?? 'SUM / COUNT(*)', measure: op ? 'indicator' : 'perRecord' };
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
