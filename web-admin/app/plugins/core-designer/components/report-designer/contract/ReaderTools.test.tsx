import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import { businessRange, ReadingMode, SourceStatus } from './ReaderTools';
import type { Plan } from './grid/PaperPanel';
vi.mock('./grid/GridSetup', () => ({
  useLabel: () => (_: string, en: string) => en,
  buttonClass: '',
}));
describe('Business reading', () => {
  it('uses calendar boundaries with leap days and year changes', () => {
    expect(businessRange('last', new Date(2024, 2, 31))).toEqual({
      start: '2024-02-01',
      end: '2024-02-29',
    });
    expect(businessRange('last', new Date(2026, 0, 1))).toEqual({
      start: '2025-12-01',
      end: '2025-12-31',
    });
    expect(businessRange('quarter', new Date(2026, 11, 31))).toEqual({
      start: '2026-10-01',
      end: '2026-12-31',
    });
    expect(businessRange('year', new Date(2024, 1, 29))).toEqual({
      start: '2024-01-01',
      end: '2024-12-31',
    });
  });
  it('keeps print values without exposing unformatted cells', () => {
    const text = '−1,234,567,890,123,456.78';
    const plan = {
      pages: [{ lines: [{ boxes: [{ ink: { text }, raw: 'private-source' }] }] }],
    } as unknown as Plan;
    function Reader({ run }: { run: string }) {
      const [manual, pick] = useState<boolean>();
      return (
        <ReadingMode key={run} plan={plan} manual={manual} pick={pick}>
          <span>Paper</span>
        </ReadingMode>
      );
    }
    const view = render(<Reader run="first" />);
    fireEvent.click(screen.getByText('Readable details'));
    view.rerender(<Reader run="filtered" />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(view.container.textContent).not.toContain('private-source');
    fireEvent.click(screen.getByText('Paper layout'));
    expect(screen.getByText('Paper')).toBeTruthy();
  });
  it('distinguishes stale certification from publication time', () => {
    const view = render(
      <SourceStatus
        value={{ sourceTrust: 'STALE', publishedAt: '2026-01-01', dataAsOf: '2025-12-01' }}
      />,
    );
    expect(view.container.textContent).toContain('Certified · Stale');
    expect(view.container.textContent).toContain('Data through');
    view.rerender(<SourceStatus value={{ publishedAt: '2026-01-01' }} />);
    expect(view.container.textContent).not.toContain('Data through');
    expect(view.container.textContent).toContain('Unverified source');
  });
});
