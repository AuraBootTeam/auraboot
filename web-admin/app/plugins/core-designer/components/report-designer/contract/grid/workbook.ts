import type { CellGridReport, GridLayout, Page } from '../report';
import { blank, uid } from './commands';
import { GridError } from './coordinates';

export type Tab = { layout: GridLayout; page: Page };
export function tabs(doc: CellGridReport): Tab[] {
  const { tabs: others, ...layout } = doc.layout;
  return [
    {
      layout: { ...layout, sheet: layout.sheet ?? { name: 'Sheet1', position: 0 } },
      page: doc.page,
    },
    ...(others ?? []),
  ].sort((a, b) => a.layout.sheet!.position - b.layout.sheet!.position);
}
export function validName(value: string) {
  return (
    !!value &&
    value.trim() === value &&
    value.length <= 31 &&
    !/[\[\]:*?\/\\]/.test(value) &&
    !value.startsWith("'") &&
    !value.endsWith("'") &&
    ![...value].some((c) => c.charCodeAt(0) < 32)
  );
}
export function assemble(doc: CellGridReport, list: Tab[], current: number): CellGridReport {
  if (list.length < 1 || list.length > 16 || !list[current]) throw new GridError('LIMIT');
  const seen = new Set<string>();
  const all = list.map(({ layout, page }, position) => {
    const name = layout.sheet!.name;
    if (!validName(name) || seen.has(name.toUpperCase())) throw new GridError('SHEET_NAME');
    seen.add(name.toUpperCase());
    const grid = { ...layout, sheet: { name, position } };
    delete grid.tabs;
    return { layout: grid, page };
  });
  const focus = all[current];
  if (all.length > 1) focus.layout.tabs = all.filter((_, i) => i !== current);
  return { ...doc, ...focus };
}
export function view(doc: CellGridReport, position: number | undefined) {
  if (position === undefined || position === (doc.layout.sheet?.position ?? 0)) return doc;
  return assemble(doc, tabs(doc), position);
}
export function newGrid(doc: CellGridReport, name: string, position: number) {
  const g = blank(doc.title, doc.datasets.find((s) => s.id === doc.layout.dataset)!).layout;
  g.sheet = { name, position };
  for (const track of [...g.rows, ...g.columns]) track.id = uid();
  return g;
}
export function duplicate(tab: Tab, name: string): Tab {
  const copy = structuredClone(tab);
  const g = copy.layout;
  const ids = new Map<string, string>();
  for (const item of [
    ...g.rows,
    ...g.columns,
    ...g.cells,
    ...(g.regions ?? []),
    ...(g.analytics?.bands ?? []),
    ...(g.analytics?.relations ?? []),
    ...(g.analytics?.axes ?? []),
  ])
    ids.set(item.id, uid());
  function remap(value: unknown) {
    if (!value || typeof value !== 'object') return;
    for (const [key, v] of Object.entries(value)) {
      if (
        typeof v === 'string' &&
        ids.has(v) &&
        [
          'id',
          'cell',
          'row',
          'column',
          'category',
          'categoryEnd',
          'titleCell',
          'source',
          'end',
          'firstRow',
          'lastRow',
          'firstColumn',
          'lastColumn',
          'anchor',
          'trigger',
          'input',
          'axis',
          'parentBand',
          'orderBy',
          'relation',
          'band',
        ].includes(key)
      )
        (value as Record<string, unknown>)[key] = ids.get(v);
      else remap(v);
    }
  }
  remap(g);
  g.sheet!.name = name;
  return copy;
}
// A period is a dataset filter. Fork the binding before changing a shared
// calendar so that two tabs never intersect each other's date predicates.
export function isolateCalendar(doc: CellGridReport, g: GridLayout, name: string) {
  const id = g.dataset,
    ds = structuredClone(doc.datasets.find((d) => d.id === id)!);
  const measures = structuredClone(doc.measures.filter((m) => m.dataset === id));
  const ids = new Map<string, string>([[id, uid()]]);
  for (const m of measures) ids.set(m.id, uid());
  for (const axis of g.analytics?.axes ?? []) {
    if (ids.has(axis.period)) continue;
    const p = structuredClone(doc.parameters.find((p) => p.id === axis.period)!);
    ids.set(p.id, uid());
    p.id = ids.get(p.id)!;
    p.label = name + ' · ' + p.label;
    doc.parameters.push(p);
  }
  function rewrite(obj: unknown) {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (
        typeof v === 'string' &&
        ['measure', 'dataset', 'param', 'period'].includes(k) &&
        ids.has(v)
      )
        (obj as Record<string, string>)[k] = ids.get(v)!;
      else rewrite(v);
    }
  }
  rewrite(g);
  rewrite(ds);
  rewrite(measures);
  ds.id = ids.get(id)!;
  for (const m of measures) m.id = ids.get(m.id)!;
  doc.datasets.push(ds);
  doc.measures.push(...measures);
}
export function manage(
  doc: CellGridReport,
  op: 'add' | 'duplicate' | 'delete' | 'rename' | 'left' | 'right',
  name = '',
) {
  const list = tabs(doc);
  let i = doc.layout.sheet?.position ?? 0;
  const active = list[i];
  if (op === 'rename') active.layout.sheet = { position: i, name };
  if (op === 'add' || op === 'duplicate') {
    const item =
      op === 'add'
        ? { layout: newGrid(doc, name, i + 1), page: structuredClone(doc.page) }
        : duplicate(active, name);
    if (op === 'duplicate' && item.layout.analytics?.axes.length) {
      doc = {
        ...doc,
        datasets: [...doc.datasets],
        measures: [...doc.measures],
        parameters: [...doc.parameters],
      };
      isolateCalendar(doc, item.layout, name);
    }
    list.splice(++i, 0, item);
  }
  if (op === 'delete') {
    list.splice(i, 1);
    i = Math.min(i, list.length - 1);
  }
  if (op === 'left' || op === 'right') {
    const to = i + (op === 'left' ? -1 : 1);
    if (!list[to]) throw new GridError('BOUNDS');
    list.splice(i, 1);
    list.splice(to, 0, active);
    i = to;
  }
  return assemble(doc, list, i);
}
