import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ReadingAnalysis, difference, visibleItems } from './ReadingAnalysis';
import type { Plan } from './grid/PaperPanel';
vi.mock('./grid/GridSetup', () => ({
  useLabel: () => (_: string, en: string) => en,
  buttonClass: '',
  inputClass: '',
}));
const result = (raw: string) => ({
  page: 1,
  plan: { pages: [{ lines: [{ boxes: [{ x: 2, ink: { text: raw }, raw }] }] }] } as unknown as Plan,
  job: {
    revision: 1,
    runId: raw,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 5000).toISOString(),
  },
});
it('subtracts exact amounts and never interprets formatted labels as numbers', () => {
  expect(difference('9007199254740993.01', '9007199254740993.99')).toBe('-0.98');
  expect(difference('0', '-5')).toBe('5');
  for (const value of ['', '1e4', '30%', '1,200', '2026-01'])
    expect(difference(value, '0')).toBeUndefined();
});
it('retains the physical column of sparse output', () => {
  expect(visibleItems(result('20').plan)).toEqual([
    { ref: 'C1', context: '20', value: '20', text: '20' },
  ]);
});
it('keeps reference filters through a new run, then drops expired data', () => {
  vi.useFakeTimers();
  try {
    const { rerender } = render(<ReadingAnalysis shown={result('75')} conditions="West" />);
    fireEvent.click(screen.getByText('Pin page to compare'));
    fireEvent.click(screen.getByText('75'));
    rerender(<ReadingAnalysis conditions="East" />);
    expect(screen.getByText(/West/)).toBeVisible();
    expect(screen.queryByText(/East/)).toBeNull();
    act(() => vi.advanceTimersByTime(3000));
    rerender(<ReadingAnalysis shown={result('90')} conditions="East" />);
    expect(screen.getByText('75').closest('button')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByText('90'));
    expect(screen.getByRole('status')).toHaveTextContent('15');
    act(() => vi.advanceTimersByTime(2001));
    expect(screen.queryByText(/West/)).toBeNull();
    expect(screen.getByText('90')).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});
it('never binds current conditions to a historical preview', () => {
  render(<ReadingAnalysis shown={{ ...result('12'), historical: true }} conditions="East" />);
  expect(screen.queryByText('Pin page to compare')).toBeNull();
});
