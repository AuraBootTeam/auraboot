import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SemanticExplorers, fixedScope } from './SemanticExplorer';
import { post, type Recipe } from './catalog';
import type { Filter } from './report';

vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
vi.mock('./catalog', () => ({ post: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const fixed: Filter = {
  field: 'country',
  operator: 'eq',
  missing: 'reject',
  value: { kind: 'literal', value: 'FR' },
};
function recipe(filters: Filter[]) {
  return {
    document: {
      datasets: [
        {
          id: 'orders',
          source: { kind: 'semantic', modelCode: 'sales', version: '1' },
          fields: [],
          filters,
        },
      ],
      measures: [
        {
          id: 'm',
          kind: 'metric',
          metricCode: 'amount',
          dataset: 'orders',
          version: '2',
          label: 'Revenue',
        },
      ],
    },
  } as unknown as Recipe;
}

it('rejects filters that cannot be preserved exactly', () => {
  expect(fixedScope([fixed])).toEqual({ country: 'FR' });
  expect(fixedScope([fixed, fixed])).toBeNull();
  expect(fixedScope([{ ...fixed, operator: 'ne' }])).toBeNull();
  expect(fixedScope([{ ...fixed, value: { kind: 'param', param: 'p' } }])).toBeNull();
  render(<SemanticExplorers recipe={recipe([{ ...fixed, operator: 'in' }])} />);
  fireEvent.click(screen.getByText(/Explore metric/));
  expect(post).not.toHaveBeenCalled();
});

it('clears stale results on denial and preserves the pinned source scope', async () => {
  vi.mocked(post)
    .mockResolvedValueOnce({
      modelRef: 'orders',
      components: [],
      available: ['region'],
      total: '98',
      groups: [],
    })
    .mockRejectedValueOnce(new Error('Access denied'));
  render(<SemanticExplorers recipe={recipe([fixed])} />);
  fireEvent.click(screen.getByText(/Explore metric/));
  fireEvent.click(await screen.findByText(/Group by/));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText(/98/)).toBeNull();
  expect(post).toHaveBeenLastCalledWith('/semantic/drill', {
    model: 'sales',
    version: '1',
    metric: 'amount',
    metricVersion: '2',
    filters: { country: 'FR' },
    dimension: 'region',
  });
});
