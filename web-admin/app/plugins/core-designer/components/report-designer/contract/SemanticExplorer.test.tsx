import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { request } from '../services/reportDesignerService';
import { RunExplorers, SemanticExplorers, fixedScope } from './SemanticExplorer';
import { post, type Recipe } from './catalog';
import type { Filter } from './report';

vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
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

it('uses the run only and clears displayed data when a live query is denied', async () => {
  vi.mocked(request)
    .mockResolvedValueOnce([{ id: 'sales', label: 'Revenue' }])
    .mockResolvedValueOnce({
      labels: { area: 'Region' },
      available: ['area'],
      total: '98',
      groups: [],
    })
    .mockRejectedValueOnce(new Error('Access denied'));
  render(<RunExplorers runId="abc" />);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Explore live metrics'));
  fireEvent.click(await screen.findByText(/Explore metric · Revenue/));
  expect(await screen.findByText(/Scope total 98/)).toBeTruthy();
  expect(screen.queryByTestId('semantic-definition')).toBeNull();
  fireEvent.click(screen.getByText('Group by · Region'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText(/98/)).toBeNull();
  expect(request).toHaveBeenLastCalledWith('/api/report-runs/abc/metrics/drill', {
    method: 'POST',
    body: JSON.stringify({ measure: 'sales', filters: {}, dimension: 'area' }),
  });
  expect(post).not.toHaveBeenCalled();
});

it('removes stale calculated totals and explains unmatched source members', async () => {
  vi.mocked(request)
    .mockResolvedValueOnce([{ id: 'ratio', label: 'Index' }])
    .mockResolvedValueOnce({
      labels: { region: 'Area' },
      available: ['region'],
      total: '42',
      groups: [],
    })
    .mockRejectedValueOnce(new Error('DRILL_ALIGNMENT'));
  render(<RunExplorers runId="derived" />);
  fireEvent.click(screen.getByText('Explore live metrics'));
  fireEvent.click(await screen.findByText(/Explore metric · Index/));
  expect(await screen.findByText(/Scope total 42/)).toBeVisible();
  fireEvent.click(screen.getByText('Group by · Area'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Group members differ');
  expect(screen.queryByTestId('semantic-total')).toBeNull();
});
