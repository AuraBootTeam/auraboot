import type { PeriodUnit } from './report';
import { periodRange, periodName } from './panel/period';

export type BusinessPeriod = {
  unit: PeriodUnit;
  firstMonth: number;
  zone: string;
  anchor: string;
  today?: boolean;
};

export function businessDay(zone: string, instant = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  return ['year', 'month', 'day'].map((key) => parts.find((x) => x.type === key)?.value).join('-');
}

export function resolvePeriod(selection?: BusinessPeriod) {
  if (!selection?.anchor) return;
  try {
    const { anchor, unit, firstMonth, zone } = selection;
    if (
      ![
        'day',
        'month',
        'quarter',
        'year',
        'fiscalQuarter',
        'fiscalYear',
        'fiscalMonth',
        'fiscal445',
      ].includes(unit)
    )
      return;
    if (!zone || typeof zone !== 'string') return;
    businessDay(zone);
    const range = periodRange(anchor, unit, firstMonth);
    return { ...range, name: periodName({ unit, firstMonth }, range.start), zone };
  } catch {
    return;
  }
}
