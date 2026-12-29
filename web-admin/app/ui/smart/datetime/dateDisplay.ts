/** Keep native date inputs and submitted values ISO, including across time zones. */
export function dateDisplay(value: string, format?: string): string {
  if (!format || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const [year, month, day] = value.split('-');
  switch (format) {
    case 'yyyy-MM-dd': return value;
    case 'yyyy/MM/dd': return [year, month, day].join('/');
    case 'MM/dd/yyyy': return [month, day, year].join('/');
    case 'dd MMM yyyy': {
      if (!Number.isFinite(Date.parse(value))) return '';
      const shortMonth = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' })
        .format(new Date(value));
      return [day, shortMonth, year].join(' ');
    }
    default: return '';
  }
}
