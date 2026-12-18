import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReviewImpact, type Impact } from '../contract/ReviewImpact';

vi.mock('../contract/grid/GridSetup', () => ({
  buttonClass: '',
  inputClass: '',
  useLabel: () => (_: string, en: string) => en,
}));
afterEach(cleanup);

it('filters direct and transitive references without changing live totals', () => {
  const impact: Impact = {
    truncated: true,
    pages: 11,
    subscriptions: 9,
    jobs: 5,
    entries: 4,
    edges: [
      {
        source: 'root',
        target: 'a',
        upstream: 'Orders',
        downstream: 'Balance',
        stage: 'draft',
        kind: 'child',
        direct: true,
      },
      {
        source: 'root',
        target: 'a',
        upstream: 'Orders',
        downstream: 'Balance',
        stage: 'published',
        kind: 'child',
        direct: true,
      },
      {
        source: 'a',
        target: 'b',
        upstream: 'Balance',
        downstream: 'North',
        stage: 'published',
        kind: 'jump',
        direct: false,
      },
    ],
  };
  render(<ReviewImpact impact={impact} />);
  fireEvent.click(screen.getByText(/Downstream impact/));
  expect(screen.getByRole('status')).toHaveTextContent('200');
  expect(screen.getAllByRole('link')).toHaveLength(3);
  fireEvent.change(screen.getByLabelText('Reference stage'), { target: { value: 'published' } });
  expect(screen.getAllByRole('link')).toHaveLength(2);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: ' NORTH ' } });
  expect(screen.getByRole('link')).toHaveAttribute('href', '/report-designer/b');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.queryAllByRole('link')).toHaveLength(0);
  expect(screen.getByText('11')).toBeVisible();
  expect(screen.getByText('No matching references')).toBeVisible();
});
