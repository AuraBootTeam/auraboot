import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReviewPanel } from '../contract/ReviewPanel';

const api = vi.hoisted(() => vi.fn());
vi.mock('../services/reportDesignerService', () => ({ request: api }));
vi.mock('../contract/grid/GridSetup', () => ({
  buttonClass: '',
  inputClass: '',
  useLabel: () => (_: string, en: string) => en,
}));
afterEach(() => {
  cleanup();
  api.mockReset();
});

it.each([
  { mine: true, canReview: true, allowed: ['Cancel request'] },
  { mine: true, canReview: false, allowed: ['Cancel request'] },
  { mine: false, canReview: false, allowed: [] },
  { mine: false, canReview: undefined, allowed: [] },
  { mine: false, canReview: true, allowed: ['Approve and publish', 'Reject change'] },
])(
  'limits pending actions for owner=$mine and reviewer=$canReview',
  async ({ mine, canReview, allowed }) => {
    api.mockResolvedValue({
      reviews: [
        { id: 'test', mine, expected: 0, state: 'PENDING', revision: 1, note: 'Month end' },
      ],
      canReview,
      changes: [
        { kind: 'ADD', path: '/datasets/0' },
        { kind: 'CHANGE', path: '/datasets/1/name' },
      ],
      sources: [],
      subscriptions: 0,
    });
    render(
      <ReviewPanel
        blocked={false}
        pid="sales"
        revision={1}
        entries={[]}
        role="team"
        lock={vi.fn()}
        refresh={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('review').querySelector('summary')!);
    await screen.findByText(/Pending target.*Month end/);
    expect(screen.getByTestId('change-sections')).toHaveTextContent('Datasets · 2');
    expect(screen.getByText('Changed /datasets/1/name')).not.toBeVisible();
    fireEvent.click(screen.getByText(/Show sources and change paths/));
    expect(screen.getByText('Changed /datasets/1/name')).toBeVisible();
    for (const action of ['Cancel request', 'Approve and publish', 'Reject change']) {
      const button = screen.queryByRole('button', { name: action });
      expect(!!button).toBe(new Set<string>(allowed).has(action));
    }
  },
);
