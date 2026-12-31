// Calendar candidates only. Actual dispatch also checks dependencies and data rules.
export function calendarPreview(
  now: Date,
  zone: string,
  time: string,
  weekdays: boolean,
  skip: string[],
  extra: string[],
) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !zone) return;
  const valid = (s: string) =>
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().startsWith(s);
  if (
    skip.length > 366 ||
    extra.length > 366 ||
    !skip.every(valid) ||
    !extra.every(valid) ||
    extra.some((d) => skip.includes(d))
  )
    return;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const get = (key: string) => parts.find((p) => p.type === key)?.value;
    const day = new Date([get('year'), get('month'), get('day')].join('-'));
    const out: string[] = [];
    for (let i = 0; i < 366 && out.length < 3; i++, day.setUTCDate(day.getUTCDate() + 1)) {
      const d = day.toISOString().slice(0, 10);
      if (!i && time <= get('hour') + ':' + get('minute')) continue;
      if (
        !skip.includes(d) &&
        (!weekdays || ![0, 6].includes(day.getUTCDay()) || extra.includes(d))
      )
        out.push(d);
    }
    return out;
  } catch {
    return;
  }
}
