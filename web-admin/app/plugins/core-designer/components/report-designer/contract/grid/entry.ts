import { columnName } from './coordinates';
import Decimal from 'decimal.js';
import type { EntryForm, EntryTable, Field } from '../report';
import { openPackage } from './xlsxPackage';

export type DataRow = { key: string; values: Record<string, string | number | boolean | null> };
export type Rows = Record<string, DataRow[]>;
export type Form = {
  sheets?: import('./EntryCanvas').EntrySheet[];
  config: EntryForm;
  fields: Record<string, Record<string, Field>>;
};
const Exact = Decimal.clone({ precision: 80 });
export const fresh = (t: EntryTable): DataRow => ({
  key: crypto.randomUUID(),
  values: Object.fromEntries(t.columns.map((c) => [c.field, c.initial ?? ''])),
});
export function evaluate(form: Form, rows: Rows) {
  const next = structuredClone(rows);
  const master = next[form.config.tables[0].dataset]?.[0]?.values;
  for (const t of form.config.tables)
    for (const { values } of next[t.dataset] ?? []) {
      for (const c of t.columns) {
        if (t.link?.detail === c.field) values[c.field] = master?.[t.link.master] ?? '';
        if (c.formula) {
          const { left, right, op } = c.formula;
          try {
            const a = new Exact(String(values[left] ?? '')),
              b = new Exact(String(values[right] ?? ''));
            const n =
              op === 'add'
                ? a.plus(b)
                : op === 'subtract'
                  ? a.minus(b)
                  : op === 'multiply'
                    ? a.mul(b)
                    : a.div(b).toDecimalPlaces(12);
            values[c.field] = n.isFinite() && Math.abs(n.e) < 80 ? n.toFixed() : null;
          } catch {
            values[c.field] = null;
          }
        }
      }
    }
  return next;
}
export function paste(
  t: EntryTable,
  rows: DataRow[],
  matrix: string[][],
  start: number,
  offset: number,
) {
  const out = structuredClone(rows);
  if (
    start + matrix.length > (t.single ? 1 : 300) ||
    matrix.some((line) => line.length + offset > t.columns.length)
  )
    throw Error('SIZE');
  matrix.forEach((line, i) => {
    const row = out[start + i] ?? (out[start + i] = fresh(t));
    line.forEach((v, j) => {
      const c = t.columns[offset + j];
      if (!c.formula && c.field !== t.link?.detail) row.values[c.field] = v;
    });
  });
  return out;
}

export class EntryImportError extends Error {
  constructor(
    readonly reason:
      | 'HEADER'
      | 'FORMULA'
      | 'MERGE'
      | 'CAPACITY'
      | 'ADDRESS'
      | 'COLUMN'
      | 'VALUE'
      | 'EMPTY',
    readonly sheet: string,
    readonly cell: string,
    readonly expected?: string,
  ) {
    super(reason);
  }
}

export function importSpace(table: EntryTable, rows: Rows, persisted = false) {
  const list = rows[table.dataset];
  const blank =
    !persisted &&
    list.length === 1 &&
    table.columns.every((c) => {
      if (c.formula || c.field === table.link?.detail) return true;
      return (list[0].values[c.field] ?? '') === (c.initial ?? '');
    });
  const start = table.single || blank ? 0 : list.length;
  const others = Object.entries(rows).reduce(
    (n, [id, batch]) => (id === table.dataset ? n : n + batch.length),
    0,
  );
  const limit = Math.min(table.single ? 1 : 300, 300 - others);
  return { start, limit, capacity: Math.max(0, limit - start) };
}

export function entryMatrix(
  doc: Document,
  sheet: string,
  shared: string[],
  labels: string[],
  capacity: number,
) {
  const matrix: string[][] = [];
  const merge = doc.querySelector('mergeCell');
  if (merge)
    throw new EntryImportError('MERGE', sheet, merge.getAttribute('ref')?.split(':')[0] || 'A1');
  for (const row of doc.querySelectorAll('sheetData > row')) {
    const rowNumber = matrix.length + 1;
    const address = 'A' + rowNumber;
    if (rowNumber > capacity + 1)
      throw new EntryImportError('CAPACITY', sheet, address, String(capacity));
    if (row.hasAttribute('r') && row.getAttribute('r') !== String(rowNumber))
      throw new EntryImportError('ADDRESS', sheet, address);
    const seen = new Set<number>();
    const line = Array<string>(labels.length).fill('');
    for (const cell of row.querySelectorAll('c')) {
      const ref = cell.getAttribute('r') ?? '';
      const parts = ref.match(/^([A-Z]{1,3})([1-9][0-9]*)$/);
      if (!parts || Number(parts[2]) !== rowNumber)
        throw new EntryImportError('ADDRESS', sheet, address);
      const i = [...parts[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
      if (seen.has(i)) throw new EntryImportError('ADDRESS', sheet, ref);
      seen.add(i);
      if (i >= labels.length) throw new EntryImportError('COLUMN', sheet, ref);
      if (cell.querySelector('f')) throw new EntryImportError('FORMULA', sheet, ref, labels[i]);
      const kind = cell.getAttribute('t') ?? 'n',
        raw = cell.querySelector('v')?.textContent ?? '';
      let value: string | undefined;
      switch (kind) {
        case 's':
          if (/^\d+$/.test(raw)) value = shared[Number(raw)];
          break;
        case 'inlineStr':
          value = [...cell.querySelectorAll('is t')].map((n) => n.textContent).join('');
          break;
        case 'b':
          if (raw === '0' || raw === '1') value = String(raw === '1');
          break;
        case 'str':
        case 'n':
        case 'd':
          value = raw;
          break;
      }
      if (typeof value !== 'string' || value.length > 4096)
        throw new EntryImportError('VALUE', sheet, ref, labels[i]);
      line[i] = value;
    }
    if (rowNumber === 1) {
      const mismatch = labels.findIndex((name, i) => line[i] !== name);
      if (mismatch >= 0)
        throw new EntryImportError('HEADER', sheet, columnName(mismatch) + '1', labels[mismatch]);
    }
    matrix.push(line);
  }
  if (matrix.length < 2) throw new EntryImportError('EMPTY', sheet, matrix.length ? 'A2' : 'A1');
  return matrix.slice(1);
}

export async function readEntries(file: File, labels: string[], capacity = 300) {
  const read = await openPackage(file);
  const first = (await read('xl/workbook.xml')).querySelector('sheets > sheet');
  const id = first?.getAttribute('r:id');
  const rels = await read('xl/_rels/workbook.xml.rels');
  const rel = [...rels.querySelectorAll('Relationship')].find((r) => r.getAttribute('Id') === id);
  const path = rel?.getAttribute('Target')?.replace(/^\/xl\//, '');
  if (
    !id ||
    rel?.getAttribute('TargetMode') === 'External' ||
    !path ||
    !/^worksheets\/[\w.-]+\.xml$/.test(path)
  )
    throw Error('PACKAGE');
  const shared = [...(await read('xl/sharedStrings.xml', true)).querySelectorAll('si')].map((si) =>
    [...si.querySelectorAll('t')].map((t) => t.textContent).join(''),
  );
  return entryMatrix(
    await read('xl/' + path),
    first?.getAttribute('name') ?? '',
    shared,
    labels,
    capacity,
  );
}

export function approvalCount(events: { action: string }[]) {
  const start = events.findIndex((e) => e.action === 'SUBMIT');
  if (start < 0) return undefined;
  return events.slice(0, start).filter((e) => e.action === 'APPROVE').length;
}

// Reuse the exact serialized command and request ID if an approval response is lost.
export async function recoverDecision<T>(body: string, send: (body: string) => Promise<T>) {
  try {
    return await send(body);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return send(body);
  }
}

export type EntryLink = { generation: number; period: string; entryId?: string | null };
export function entryUrl(pid: string, task: EntryLink) {
  const params = new URLSearchParams({
    entryPeriod: task.period,
    entryGeneration: String(task.generation),
  });
  if (task.entryId) params.set('entryId', task.entryId);
  return '/reports/view/' + encodeURIComponent(pid) + '?' + params;
}

export function readEntryLink(search: string, generation: number) {
  const params = new URLSearchParams(search);
  if (!['entryPeriod', 'entryGeneration', 'entryId'].some((k) => params.has(k))) return undefined;
  const period = params.get('entryPeriod') ?? '',
    id = params.get('entryId');
  if (
    params.getAll('entryGeneration').length !== 1 ||
    params.get('entryGeneration') !== String(generation) ||
    params.getAll('entryPeriod').length !== 1 ||
    !/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(period) ||
    params.getAll('entryId').length > 1 ||
    (id === null ? period.length !== 4 : !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id))
  )
    return null;
  return { period, id: id ?? undefined };
}
