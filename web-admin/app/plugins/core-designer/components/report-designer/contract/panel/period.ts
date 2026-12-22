import type { PeriodUnit, ReportPeriod } from '../report';
type Interval = { start: string; end: string };
function iso(d: Date) {
  return d.toISOString().slice(0, 10);
}
export function periodRange(day: string, unit: PeriodUnit, startMonth = 1, shift = 0): Interval {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(day) ||
    !Number.isInteger(startMonth) ||
    startMonth < 1 ||
    startMonth > 12
  )
    throw Error('PERIOD');
  const date = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || iso(date) !== day || date.getUTCFullYear() < 1)
    throw Error('PERIOD');
  if (unit === 'fiscal445') {
    const { year, index } = retail(date, startMonth);
    const start = boundary(year, startMonth, index + shift),
      end = boundary(year, startMonth, index + shift + 1);
    end.setUTCDate(end.getUTCDate() - 1);
    if (start.getUTCFullYear() < 1 || end.getUTCFullYear() > 9999) throw Error('PERIOD');
    return { start: iso(start), end: iso(end) };
  }
  if (unit === 'day') {
    date.setUTCDate(date.getUTCDate() + shift);
    if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) throw Error('PERIOD');
    return { start: iso(date), end: iso(date) };
  }
  const size =
    unit === 'year' || unit === 'fiscalYear'
      ? 12
      : unit === 'quarter' || unit === 'fiscalQuarter'
        ? 3
        : 1;
  const offset = unit.startsWith('fiscal') ? startMonth - 1 : 0;
  const start = new Date(date);
  start.setUTCDate(1);
  const month = date.getUTCMonth();
  start.setUTCMonth(month - ((month + 12 - offset) % size) + shift * size);
  const end = new Date(start);
  end.setUTCMonth(start.getUTCMonth() + size, 0);
  if (start.getUTCFullYear() < 1 || end.getUTCFullYear() > 9999) throw Error('PERIOD');
  return { start: iso(start), end: iso(end) };
}

export function periodDefault(spec: ReportPeriod) {
  if (!spec.anchor) return;
  try {
    const anchor = periodRange(spec.anchor, 'day', spec.firstMonth).start;
    const day =
      spec.formula === undefined ? anchor : evaluateDate(spec.formula, anchor, spec.firstMonth);
    return periodRange(day, spec.unit, spec.firstMonth, spec.offset ?? 0);
  } catch {
    return;
  }
}
export function periodName(spec: ReportPeriod, start: string) {
  if (!start || !spec.unit.startsWith('fiscal')) return '';
  if (spec.unit === 'fiscal445') {
    const { year, index } = retail(new Date(start + 'T00:00:00Z'), spec.firstMonth);
    return 'FY' + year + ' P' + (index + 1);
  }
  const month = Number(start.slice(5, 7)),
    index = (month - spec.firstMonth + 12) % 12;
  const year = Number(start.slice(0, 4)) - (month < spec.firstMonth ? 1 : 0);
  return (
    'FY' +
    year +
    (spec.unit === 'fiscalYear'
      ? ''
      : spec.unit === 'fiscalQuarter'
        ? ' Q' + (Math.floor(index / 3) + 1)
        : ' P' + (index + 1))
  );
}

// Restricted date expressions. Use UTC calendar operations, never the browser clock.
function evaluateDate(expression: string, anchor: string, firstMonth: number) {
  let pos = 0;
  function check(ok: boolean) {
    if (!ok) throw Error('PERIOD_FORMULA');
  }
  function skip() {
    while (expression[pos] === ' ') pos++;
  }
  function date(depth: number): string {
    check(depth <= 8);
    skip();
    if (expression.startsWith('ANCHOR', pos)) {
      pos += 6;
      return anchor;
    }
    const call = /^(EDATE|EOMONTH|ADDDAYS|FYSTART|FYEND) *\(/.exec(expression.slice(pos));
    if (!call) throw Error('PERIOD_FORMULA');
    pos += call[0].length;
    const name = call[1],
      day = date(depth + 1);
    skip();
    if (name === 'FYSTART' || name === 'FYEND') {
      check(expression[pos++] === ')');
      const d = new Date(day + 'T00:00:00Z');
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() - ((d.getUTCMonth() + 13 - firstMonth) % 12));
      if (name === 'FYEND') d.setUTCMonth(d.getUTCMonth() + 12, 0);
      check(d.getUTCFullYear() >= 1 && d.getUTCFullYear() <= 9999);
      return iso(d);
    }
    const arg = /^, *(-?[0-9]{1,4}) *\)/.exec(expression.slice(pos));
    if (!arg) throw Error('PERIOD_FORMULA');
    pos += arg[0].length;
    const shift = Number(arg[1]);
    if (name === 'ADDDAYS') return periodRange(day, 'day', 1, shift).start;
    const end = periodRange(day, 'month', 1, shift).end;
    return name === 'EOMONTH' ? end : end.slice(0, 8) + [end.slice(8), day.slice(8)].sort()[0];
  }
  check(expression.length <= 256);
  const result = date(0);
  skip();
  check(pos === expression.length);
  return result;
}

// Monday on or before the fiscal month start. P12 absorbs the 53rd week.
function boundary(year: number, month: number, index: number) {
  const d = new Date(0),
    i = ((index % 12) + 12) % 12;
  d.setUTCFullYear(year + Math.floor(index / 12), month - 1, 1);
  d.setUTCDate(1 - ((d.getUTCDay() + 6) % 7) + 7 * (13 * Math.floor(i / 3) + 4 * (i % 3)));
  return d;
}
function retail(d: Date, month: number) {
  let year = d.getUTCFullYear(),
    index = 0;
  if (d < boundary(year, month, 0)) year--;
  else if (d >= boundary(year + 1, month, 0)) year++;
  while (index < 11 && d >= boundary(year, month, index + 1)) index++;
  return { year, index };
}
