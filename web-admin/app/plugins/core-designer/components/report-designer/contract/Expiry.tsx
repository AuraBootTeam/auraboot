import { useLabel } from './grid/GridSetup';

export function remaining(value: string, now = Date.now()) {
  const ms = Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(ms, 0) : 0;
}
export function expiryText(value: string, locale?: string, timeZone?: string) {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone,
    timeZoneName: 'longOffset',
  }).format(new Date(value));
}
export function Expiry({ value }: { value: string }) {
  const t = useLabel();
  if (!Number.isFinite(Date.parse(value))) return null;
  return (
    <time
      className="text-sm break-words text-slate-600"
      data-testid="result-expiry"
      dateTime={value}
    >
      {t('有效期至', 'Expires')} {expiryText(value, t('zh-CN', 'en-US'))}
    </time>
  );
}
