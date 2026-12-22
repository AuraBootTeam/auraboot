import type { Values } from './panel/engine';
export type Contract = {
  binding: string;
  fields: { id: string; label?: string; kind: string; multiple: boolean; required: boolean }[];
};
export function routeValues(contract: Contract, source: string): Values {
  if (!source || source.length > 32768) throw Error('REPORT_INPUT');
  const raw = JSON.parse(source);
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw Error('REPORT_INPUT');
  const result: Values = Object.create(null);
  for (const f of contract.fields) {
    if (!Object.hasOwn(raw, f.id)) {
      if (f.required) throw Error('REPORT_REQUIRED');
      continue;
    }
    const x = raw[f.id];
    const text = (v: unknown) => typeof v === 'string' && v.trim() !== '' && v.length <= 512;
    const date = (v: unknown) =>
      typeof v === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().startsWith(v);
    const ok = f.multiple
      ? Array.isArray(x) && x.length > 0 && x.length <= 100 && x.every(text)
      : f.kind === 'dateRange'
        ? date(x?.start) && date(x?.end) && x.start <= x.end && Object.keys(x).length === 2
        : f.kind === 'date'
          ? date(x)
          : f.kind === 'number'
            ? text(x) && /^-?\d+(\.\d+)?$/.test(x)
            : text(x);
    if (!ok) throw Error('REPORT_VALUE');
    result[f.id] = x;
  }
  if (Object.keys(raw).length !== Object.keys(result).length) throw Error('REPORT_FIELD');
  return result;
}
