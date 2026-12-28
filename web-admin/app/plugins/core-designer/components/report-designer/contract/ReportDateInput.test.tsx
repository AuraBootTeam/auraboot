import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReportDateInput } from './ReportDateInput';

const language = vi.hoisted(() => ({ locale: 'zh-CN' }));
vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => language }));
afterEach(() => {
  cleanup();
  language.locale = 'zh-CN';
});

it('localizes a business date without converting its timezone or changing the native ISO value', () => {
  const change = vi.fn();
  render(
    <ReportDateInput
      type="date"
      aria-label="业务日期"
      value="2024-02-29"
      min="0001-01-01"
      onChange={(e) => change(e.target.value)}
    />,
  );
  const input = screen.getByLabelText('业务日期') as HTMLInputElement;
  expect(input.value).toBe('2024-02-29');
  expect(input.min).toBe('0001-01-01');
  expect(screen.getByText('2024年02月29日').getAttribute('aria-hidden')).toBe('true');
  fireEvent.change(input, { target: { value: '2024-03-01' } });
  expect(change).toHaveBeenCalledWith('2024-03-01');
});

it('tracks empty and disabled months and leaves the native control for other locales', () => {
  const { rerender } = render(<ReportDateInput type="month" value="" disabled />);
  expect(screen.getByTestId('report-date-label').textContent).toBe('年 / 月');
  rerender(<ReportDateInput aria-label="月份" type="month" value="0001-02" disabled />);
  expect(screen.getByTestId('report-date-label').textContent).toBe('0001年02月');
  expect((screen.getByLabelText('月份') as HTMLInputElement).disabled).toBe(true);
  language.locale = 'en-US';
  rerender(<ReportDateInput aria-label="Month" type="month" value="2024-02" disabled />);
  expect(screen.queryByTestId('report-date-label')).toBeNull();
  expect((screen.getByLabelText('Month') as HTMLInputElement).value).toBe('2024-02');
});

it('keeps annual numeric entry independent of month formatting', () => {
  render(<ReportDateInput type="number" defaultValue="2029" />);
  expect(screen.queryByTestId('report-date-label')).toBeNull();
  expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('2029');
});
