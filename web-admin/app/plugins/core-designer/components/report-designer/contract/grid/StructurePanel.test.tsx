import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CalendarFrames } from './StructurePanel';

vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
afterEach(cleanup);

it('restores saved month counts and produces independent calendar operations', () => {
  const apply = vi.fn();
  render(<CalendarFrames operation={{ op: 'movingAverage', months: 12 }} apply={apply} />);
  const width = screen.getByLabelText('Rolling months') as HTMLSelectElement;
  expect(width.value).toBe('12');
  expect(width.options).toHaveLength(36);
  fireEvent.change(screen.getByLabelText('Fiscal start month'), { target: { value: '10' } });
  fireEvent.click(screen.getByText('Year to date'));
  fireEvent.click(screen.getByText('Moving average'));
  expect(apply.mock.calls).toEqual([
    [{ op: 'yearToDate', startMonth: 10 }],
    [{ op: 'movingAverage', months: 12 }],
  ]);
});

it('restores fiscal boundaries and defaults to a three-month moving average', () => {
  const apply = vi.fn();
  render(<CalendarFrames operation={{ op: 'yearToDate', startMonth: 12 }} apply={apply} />);
  fireEvent.click(screen.getByText('Year to date'));
  fireEvent.click(screen.getByText('Moving average'));
  expect(apply.mock.calls).toEqual([
    [{ op: 'yearToDate', startMonth: 12 }],
    [{ op: 'movingAverage', months: 3 }],
  ]);
});
