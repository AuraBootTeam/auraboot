import Decimal from 'decimal.js';
import type { EntryForm, EntryTable, Field } from '../report';
import { openPackage } from './xlsxPackage';

export type DataRow = { key: string; values: Record<string, string | number | boolean | null> };
export type Rows = Record<string, DataRow[]>;
export type Form = { config: EntryForm; fields: Record<string, Record<string, Field>> };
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

// A values-only first sheet. Refuse formulas, shifted headings and unsupported types.
export async function readEntries(file: File, labels: string[]) {
  const read = await openPackage(file);
  const shared = [...(await read('xl/sharedStrings.xml', true)).querySelectorAll('si')].map(
    (n) => n.textContent ?? '',
  );
  const doc = await read('xl/worksheets/sheet1.xml');
  if (doc.querySelector('f,mergeCells')) throw Error('FORMULA');
  const matrix: string[][] = [];
  for (const row of doc.querySelectorAll('sheetData > row')) {
    const line = Array<string>(labels.length).fill('');
    if (matrix.length >= 301) throw Error('LIMIT');
    for (const cell of row.querySelectorAll('c')) {
      const ref = cell.getAttribute('r')?.match(/^([A-Z]{1,3})[1-9][0-9]*$/);
      if (!ref) throw Error('ADDRESS');
      const i = [...ref[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
      const kind = cell.getAttribute('t') ?? 'n',
        v = cell.querySelector('v')?.textContent ?? '';
      if (i >= labels.length || !['s', 'str', 'inlineStr', 'n', 'b', 'd'].includes(kind))
        throw Error('FIELD');
      const value =
        kind === 's'
          ? shared[Number(v)]
          : kind === 'inlineStr'
            ? (cell.querySelector('is')?.textContent ?? '')
            : kind === 'b'
              ? String(v === '1')
              : v;
      if (value === undefined || value.length > 4096) throw Error('VALUE');
      line[i] = value;
    }
    matrix.push(line);
  }
  if (matrix.length < 2 || labels.some((name, i) => matrix[0][i] !== name)) throw Error('HEADERS');
  return matrix.slice(1);
}
