import Decimal from 'decimal.js';

type Row = Record<string, unknown>;
type Measure = { fieldCode: string; label: string; fieldType: string };

// Conservative fallback for models with units in the business label. Never infer from a key.
export function measureUnit({ label, fieldType }: Measure) {
  if (!/^(integer|decimal|number|int|long|double|float)$/i.test(fieldType)) return;
  if (
    /平均|累计|单次|单位|余额|剩余|每|上限|下限|最大|最小|中位|\b(?:avg|average|per|unit|remaining|balance|median|min|max|cumulative)\b/i.test(
      label,
    )
  )
    return;
  if (/(?:工时|时长)[（(]小时[）)]$|\b(?:duration|effort) \(hours\)$/i.test(label)) return 'h';
  if (/(?:金额|费用)[（(]元[）)]$|\b(?:amount|cost) \(CNY\)$/i.test(label)) return 'CNY';
}

export function recordTotals(fields: Measure[], rows: Row[], locale: string) {
  if (!rows.length) return [];
  return fields
    .flatMap((field) => {
      const unit = measureUnit(field);
      if (!unit) return [];
      let sum = new Decimal(0);
      for (const row of rows) {
        const value = row[field.fieldCode];
        if (
          (typeof value !== 'number' && typeof value !== 'string') ||
          !/^-?\d+(?:\.\d+)?$/.test(String(value)) ||
          String(value).length > 16
        )
          return [];
        sum = sum.plus(value);
      }
      if (sum.sd() > 15 || sum.dp() > 8) return [];
      const value = sum.toNumber().toLocaleString(locale, {
        minimumFractionDigits: unit === 'CNY' ? 2 : 0,
        maximumFractionDigits: 8,
      });
      return [
        {
          key: field.fieldCode,
          label: field.label.replace(/\s*[（(][^()（）]+[）)]$/, ''),
          text: unit === 'CNY' ? '¥' + value : value + (locale.startsWith('zh') ? ' 小时' : ' h'),
        },
      ];
    })
    .slice(0, 3);
}

type Page = { records: Row[]; total?: number; hasNext: boolean };
export async function loadRelatedPages(
  read: (n: number) => Promise<Page>,
  parent: string,
  pid: string,
  aggregate: boolean,
) {
  const first = await read(1);
  if (aggregate && (first.total == null || first.total > 500)) return { first };
  const rows = [...first.records];
  let page = first;
  for (let n = 2; aggregate && page.hasNext && n <= 10; n++) {
    page = await read(n);
    if (!page.records.length || page.total !== first.total) return { first };
    rows.push(...page.records);
  }
  const complete =
    aggregate &&
    page.hasNext === false &&
    rows.length === first.total &&
    rows.every((r) => r[parent] === pid && typeof r.pid === 'string' && r.pid.length > 0) &&
    new Set(rows.map((r) => r.pid)).size === rows.length;
  return { first, rows: complete ? rows : undefined };
}
