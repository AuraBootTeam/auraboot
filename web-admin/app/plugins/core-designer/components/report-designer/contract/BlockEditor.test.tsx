import { useReportHistory } from './history';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BlockEditor } from './BlockEditor';
import { blank } from './grid/commands';
import { newBlockReport } from './blockCommands';
import type { BlockReport } from './report';
vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
afterEach(cleanup);
function openDesigner() {
  let current = newBlockReport(
    blank('Quarter', {
      id: 'orders',
      source: { kind: 'model', modelCode: 'orders' },
      fields: [
        { id: 'region', label: 'Region', type: 'string', nullable: false },
        { id: 'sales', label: 'Sales', type: 'decimal', nullable: false },
        { id: 'budget', label: 'Budget', type: 'decimal', nullable: false },
      ],
      grain: ['region'],
      filters: [],
      orderBy: [],
    }),
  );
  function Host() {
    const [doc, setDoc] = useState<BlockReport>(current);
    const journal = useReportHistory((d) => {
      if (d.layout.kind !== 'block') throw Error('Unexpected layout');
      current = d as BlockReport;
      setDoc(current);
    });
    return <BlockEditor doc={doc} journal={journal} />;
  }
  render(<Host />);
  return () => current.layout.blocks.at(-1);
}
it('keeps chart series identities and restores the dual axis setup after undoing a pie switch', () => {
  const last = openDesigner();
  fireEvent.click(screen.getByTestId('add-chart'));
  const id = last()?.id;
  fireEvent.click(screen.getByLabelText('Budget'));
  fireEvent.change(screen.getByLabelText('Series markBudget'), { target: { value: 'line' } });
  fireEvent.click(screen.getAllByLabelText('Right axis')[1]);
  expect(last()).toMatchObject({ id, series: [{ mark: 'bar' }, { mark: 'line', axis: 'right' }] });
  fireEvent.change(screen.getByLabelText('Shape'), { target: { value: 'pie' } });
  expect(last()).toMatchObject({ id, series: [{ mark: 'slice', axis: 'left' }] });
  fireEvent.click(screen.getByText('Undo'));
  expect(last()).toMatchObject({ id, series: [{ mark: 'bar' }, { mark: 'line', axis: 'right' }] });
});
it('keeps group paging rules across duplicate, delete and undo', () => {
  const last = openDesigner();
  fireEvent.click(screen.getByTestId('add-groupedTable'));
  fireEvent.click(screen.getByLabelText('Break after group'));
  fireEvent.click(screen.getByLabelText('Show subtotal'));
  const first = last();
  fireEvent.click(screen.getByText('Copy'));
  const copy = last();
  expect(copy?.id).not.toBe(first?.id);
  expect(copy).toMatchObject({ groups: [{ field: 'region', subtotal: false, breakAfter: true }] });
  fireEvent.click(screen.getByText('Delete'));
  expect(last()).toEqual(first);
  fireEvent.click(screen.getByText('Undo'));
  expect(last()).toEqual(copy);
});
it('tracks selection by identity across outline navigation and keyboard moves', () => {
  openDesigner();
  fireEvent.click(screen.getByTestId('add-chart'));
  const chart = screen.getByTestId('canvas-chart');
  const outline = () => Array.from(document.querySelectorAll('.design-outline'));
  expect(outline().at(-1)).toHaveAttribute('aria-current', 'true');
  fireEvent.click(outline()[0]);
  expect(screen.getByTestId('canvas-richText')).toHaveFocus();
  expect(chart).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(chart);
  fireEvent.keyDown(chart, { key: 'ArrowUp', altKey: true });
  expect(outline()[1]).toHaveAttribute('aria-current', 'true');
  expect(chart).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByText('Undo'));
  expect(outline().at(-1)).toHaveAttribute('aria-current', 'true');
});
