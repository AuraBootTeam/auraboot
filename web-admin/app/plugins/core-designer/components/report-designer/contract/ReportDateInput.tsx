import type { ComponentProps } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import './report-controls.css';

// The browser chooses the native editor locale independently of the app.
// Format ISO parts directly so a business date never shifts across time zones.
export function ReportDateInput(props: ComponentProps<'input'>) {
  const { locale } = useI18n();
  const { type, value, className } = props;
  if (!locale.startsWith('zh') || (type !== 'date' && type !== 'month'))
    return <input {...props} />;
  const [year, month, day] = String(value ?? '').split('-');
  const label =
    type === 'month'
      ? month
        ? year + '年' + month + '月'
        : '年 / 月'
      : day
        ? year + '年' + month + '月' + day + '日'
        : '年 / 月 / 日';
  return (
    <span className={'report-local-date' + (className?.includes('w-full') ? ' w-full' : '')}>
      <input {...props} lang="zh-CN" />
      <span aria-hidden="true" data-testid="report-date-label">
        {label}
      </span>
    </span>
  );
}
