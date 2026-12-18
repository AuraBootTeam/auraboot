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
  if (!Number.isFinite(date.getTime()) || iso(date) !== day) throw Error('PERIOD');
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
    return periodRange(spec.anchor, spec.unit, spec.firstMonth, spec.offset ?? 0);
  } catch {
    return;
  }
}
export function periodName(spec: ReportPeriod, start: string) {
  if (!start || !spec.unit.startsWith('fiscal')) return '';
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
