import { columnName } from './coordinates';
import Decimal from 'decimal.js';
import type { EntryForm, EntryTable, Field } from '../report';
import { openPackage } from './xlsxPackage';

export type DataRow = { key: string; values: Record<string, string | number | boolean | null> };
export type Rows = Record<string, DataRow[]>;
type Labels = Partial<Record<'zh-CN' | 'en-US', string>>;
type Translator = (cn: string, en: string) => string;
type EntryField = Field & {
  labels?: Labels;
  options?: { code: string; label?: string; labels?: Labels }[];
};
export type Form = {
  sheets?: import('./EntryCanvas').EntrySheet[];
  config: EntryForm;
  fields: Record<string, Record<string, EntryField>>;
};
const Exact = Decimal.clone({ precision: 80 });
export const fresh = (t: EntryTable): DataRow => ({
  key: crypto.randomUUID(),
  values: Object.fromEntries(t.columns.map((c) => [c.field, c.initial ?? ''])),
});
export function entryFlag(value: unknown) {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (['true', 'yes', '是', '1'].includes(raw)) return 'true';
  if (['false', 'no', '否', '0'].includes(raw)) return 'false';
  return raw === '' ? '' : String(value);
}
export function fieldLabel(f: EntryField, t: Translator) {
  return t(
    /[一-鿿]/.test(f.label) ? f.label : f.labels?.['zh-CN'] || f.label,
    f.labels?.['en-US'] || f.label,
  );
}

export function entryCode(field: EntryField, raw: string) {
  if (!field.options || !raw.trim()) return raw;
  const text = raw.trim();
  if (field.options.some((o) => o.code === text)) return text;
  const matches = field.options.filter((o) =>
    [o.label, ...Object.values(o.labels ?? {})].some((label) => label?.trim() === text),
  );
  return matches.length === 1 ? matches[0].code : raw;
}

export function entryLabel(value: unknown, field: EntryField, t: Translator) {
  if (field.options && value != null && value !== '') {
    const item = field.options.find((o) => o.code === String(value));
    if (!item) return t('无效选项', 'Invalid choice');
    const fallback = item.label || t('未命名选项', 'Unnamed option');
    return t(item.labels?.['zh-CN'] || fallback, item.labels?.['en-US'] || fallback);
  }
  if (field.type !== 'boolean') return String(value ?? '');
  const flag = entryFlag(value);
  return flag === 'true' ? t('是', 'Yes') : flag === 'false' ? t('否', 'No') : flag;
}

export function moveEntry(rows: DataRow[], index: number, delta: -1 | 1) {
  const to = index + delta;
  if (!rows[index] || !rows[to]) return rows;
  const copy = rows.slice();
  [copy[index], copy[to]] = [copy[to], copy[index]];
  return copy;
}

export function evaluate(form: Form, rows: Rows) {
  const next = structuredClone(rows);
  const aggregates = new Map<object, string | number | null>();
  const master = next[form.config.tables[0].dataset]?.[0]?.values;
  for (const t of form.config.tables)
    for (const [index, { values }] of (next[t.dataset] ?? []).entries()) {
      for (const c of t.columns) {
        if (t.link?.detail === c.field) values[c.field] = master?.[t.link.master] ?? '';
        if (c.region) {
          const { dataset, field, mode } = c.region;
          const source = next[dataset] ?? [];
          if (mode === 'sum' || mode === 'count') {
            if (!aggregates.has(c)) {
              const present = source
                .map((r) => r.values[field])
                .filter((v) => String(v ?? '').trim() !== '');
              try {
                if (mode === 'count') aggregates.set(c, present.length);
                else {
                  const sum = present.reduce<Decimal>(
                    (acc, v) => acc.plus(String(v)),
                    new Exact(0),
                  );
                  aggregates.set(c, sum.isFinite() && Math.abs(sum.e) < 80 ? sum.toFixed() : null);
                }
              } catch {
                aggregates.set(c, null);
              }
            }
            values[c.field] = aggregates.get(c) ?? null;
          } else values[c.field] = source[mode === 'row' ? index : 0]?.values[field] ?? null;
        }
        const field = form.fields[t.dataset]?.[c.field];
        if (field?.options && typeof values[c.field] === 'string')
          values[c.field] = entryCode(field, String(values[c.field]));
        if (field?.type === 'boolean') values[c.field] = entryFlag(values[c.field]);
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
      if (!c.region && !c.formula && c.field !== t.link?.detail) row.values[c.field] = v;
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
      if (c.region || c.formula || c.field === table.link?.detail) return true;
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
  alternatives: string[][] = [],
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
      if (
        mismatch >= 0 &&
        !alternatives.some(
          (headers) =>
            headers.length === line.length && headers.every((label, i) => line[i] === label),
        )
      )
        throw new EntryImportError('HEADER', sheet, columnName(mismatch) + '1', labels[mismatch]);
    }
    matrix.push(line);
  }
  if (matrix.length < 2) throw new EntryImportError('EMPTY', sheet, matrix.length ? 'A2' : 'A1');
  return matrix.slice(1);
}

export async function readEntries(
  file: File,
  labels: string[],
  capacity = 300,
  alternatives: string[][] = [],
) {
  const read = await openPackage(file);
  const first = (await read('xl/workbook.xml')).querySelector('sheets > sheet');
  if (!first) throw Error('PACKAGE');
  return readSheet(read, first, labels, capacity, alternatives);
}
async function readSheet(
  read: Awaited<ReturnType<typeof openPackage>>,
  first: Element,
  labels: string[],
  capacity: number,
  alternatives: string[][] = [],
) {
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
    alternatives,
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

export function templateParts(form: Form, t?: Translator) {
  return form.config.tables.map((table, index) => {
    const sheet = index + 1 + '-' + table.title.replace(/[\\/?*:\[\]']/g, '_').slice(0, 26);
    const labels = table.columns.map((c) => {
      const field = form.fields[table.dataset][c.field];
      return t ? fieldLabel(field, t) : field.label;
    });
    const headers = labels.map((name, i) =>
      labels.indexOf(name) === labels.lastIndexOf(name) ? name : i + 1 + ' · ' + name,
    );
    return { sheet, headers, table };
  });
}

export function alternateHeaders(form: Form, index: number) {
  return [
    templateParts(form)[index].headers,
    templateParts(form, (cn) => cn)[index].headers,
    templateParts(form, (_, en) => en)[index].headers,
  ];
}

export async function downloadTemplate(form: Form, t?: Translator) {
  const x = await import('xlsx');
  const book = x.utils.book_new();
  for (const { sheet, headers } of templateParts(form, t)) {
    const page = x.utils.aoa_to_sheet([headers]);
    page['!cols'] = headers.map((h) => ({ wch: Math.max(26, h.length * 2 + 4) }));
    x.utils.book_append_sheet(book, page, sheet);
  }
  x.writeFile(book, 'entry.xlsx');
}

// Stage the complete workbook on a separate copy. Never commit a successful prefix.
export async function stageWorkbook(file: File, form: Form, rows: Rows, persisted: boolean) {
  const read = await openPackage(file);
  const pages = [...(await read('xl/workbook.xml')).querySelectorAll('sheets > sheet')];
  const parts = templateParts(form);
  const next = structuredClone(rows);
  const changes = [];
  if (pages.length !== parts.length) throw Error('SHEETS');
  for (const [ti, { sheet, table, headers }] of parts.entries()) {
    const matches = pages.filter((p) => p.getAttribute('name') === sheet);
    if (matches.length !== 1) throw new EntryImportError('HEADER', sheet, 'A1', sheet);
    const { start, capacity } = importSpace(table, next, persisted);
    const matrix = await readSheet(read, matches[0], headers, capacity, alternateHeaders(form, ti));
    const list = next[table.dataset];
    next[table.dataset] = paste(table, list, matrix, start, 0);
    changes.push({ sheet, start, count: matrix.length, replace: start < list.length });
  }
  return { changes, next: evaluate(form, next) };
}

export function entryIssues(form: Form, rows: Rows) {
  const issues: {
    ti: number;
    i: number;
    j: number;
    reason:
      | 'rowKey'
      | 'empty'
      | 'required'
      | 'type'
      | 'range'
      | 'duplicate'
      | 'choice'
      | 'size'
      | 'formula';
  }[] = [];
  form.config.tables.forEach((table, ti) => {
    const list = rows[table.dataset] ?? [];
    if (!list.length) issues.push({ ti, i: 0, j: -1, reason: 'empty' });
    const seen = new Set<string>();
    const keys = new Set<string>();
    list.forEach(({ key, values }, i) => {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(key) || keys.has(key))
        issues.push({ ti, i, j: -1, reason: 'rowKey' });
      keys.add(key);
      table.columns.forEach((c, j) => {
        const add = (reason: (typeof issues)[number]['reason']) => {
          issues.push({ ti, i, j, reason });
        };
        if (c.region?.mode === 'row' && list.length !== rows[c.region.dataset]?.length)
          return add('size');
        const raw = String(values[c.field] ?? '');
        if (!raw.trim()) {
          if (
            c.formula?.op === 'divide' &&
            Number(values[c.formula.right]) === 0 &&
            String(values[c.formula.right] ?? '').trim()
          )
            return add('formula');
          if (c.required || table.unique === c.field || table.link?.detail === c.field)
            return add('required');
          return;
        }
        const type = form.fields[table.dataset][c.field].type;
        let key = raw;
        if (raw.length > 4096) return add('type');
        if (type === 'boolean' && !['true', 'false'].includes(raw)) return add('type');
        if (
          type === 'date' &&
          (!/^\d{4}-\d\d-\d\d$/.test(raw) ||
            !Number.isFinite(Date.parse(raw)) ||
            new Date(raw).toISOString().slice(0, 10) !== raw)
        )
          return add('type');
        if (c.choices && !c.choices.includes(raw)) return add('choice');
        if (type === 'integer' || type === 'decimal') {
          try {
            if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return add('type');
            const n = new Exact(raw);
            if (
              !n.isFinite() ||
              Math.abs(n.e) > 76 ||
              n.dp() > 18 ||
              n.sd() > 38 ||
              (type === 'integer' &&
                (!n.isInteger() || n.lt('-9223372036854775808') || n.gt('9223372036854775807')))
            )
              return add('type');
            if (
              (c.minimum !== undefined && n.lt(c.minimum)) ||
              (c.maximum !== undefined && n.gt(c.maximum))
            )
              return add('range');
            key = n.toString();
          } catch {
            return add('type');
          }
        }
        if (table.unique === c.field) {
          if (seen.has(key)) return add('duplicate');
          seen.add(key);
        }
      });
    });
  });
  return issues;
}

// Only replace identical, failing inputs within one imported column. Re-evaluate all links.
export function correctImport(
  form: Form,
  proposal: Awaited<ReturnType<typeof stageWorkbook>>,
  issue: ReturnType<typeof entryIssues>[number],
  replacement: string,
  all: boolean,
) {
  const { ti, i, j } = issue,
    table = form.config.tables[ti],
    column = table.columns[j],
    change = proposal.changes[ti];
  if (
    !column ||
    column.region ||
    column.formula ||
    column.field === table.link?.detail ||
    i < change.start ||
    i >= change.start + change.count
  )
    return proposal;
  const next = structuredClone(proposal.next),
    list = next[table.dataset];
  const raw = list[i].values[column.field];
  for (const item of entryIssues(form, next)) {
    if (
      item.ti !== ti ||
      item.j !== j ||
      item.reason !== issue.reason ||
      (!all && item.i !== i) ||
      item.i < change.start ||
      item.i >= change.start + change.count
    )
      continue;
    if (list[item.i].values[column.field] === raw) list[item.i].values[column.field] = replacement;
  }
  return { ...proposal, next: evaluate(form, next) };
}
