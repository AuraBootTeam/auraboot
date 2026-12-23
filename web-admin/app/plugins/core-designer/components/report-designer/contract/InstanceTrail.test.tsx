import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Graph } from './lineage';
import { InstanceTrail } from './InstanceTrail';

vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
afterEach(cleanup);
const graph: Graph = {
  detailed: true,
  nodes: [
    { kind: 'CELL', target: 'choice', label: '1!A1', inputs: [1, 2] },
    { kind: 'CELL', target: 'x', label: '2!A1' },
    { kind: 'CELL', target: 'y', label: '2!B1' },
  ],
  instances: {
    truncated: true,
    instances: [
      {
        target: 'choice',
        row: 1,
        column: 1,
        container: -1,
        positions: ['1/0/0'],
        reads: [2],
        conditions: [0],
      },
      { target: 'choice', row: 2, column: 1, container: -1, positions: ['2/0/0'], reads: [3] },
      { target: 'x', row: 1, column: 1, container: -1 },
      { target: 'y', row: 2, column: 1, container: -1 },
    ],
  },
};
it('uses physical positions and keeps static alternatives separate from executed reads', () => {
  render(<InstanceTrail graph={graph} current={0} position="2/0/0" />);
  expect(screen.getByTestId('instance-possible').textContent).toContain('2!A1 · 2!B1');
  expect(screen.getByTestId('instance-reads').textContent).not.toContain('2!A1');
  fireEvent.click(screen.getByRole('button', { name: /2!B1/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '0' } });
  expect(screen.getByTestId('instance-reads').textContent).toContain('2!A1');
  expect(screen.getByTestId('instance-conditions').querySelector('button')?.disabled).toBe(true);
});
it('never substitutes the first instance for an unrecorded physical position', () => {
  render(<InstanceTrail graph={graph} current={0} position="9/0/0" />);
  expect(screen.getByRole('status').textContent).toContain('incomplete');
  expect(screen.queryByTestId('instance-reads')).toBeNull();
});

it('distinguishes a matrix null hit, fallback and empty calendar frame', () => {
  const sealed = structuredClone(graph);
  sealed.instances!.instances![0].ranges = [
    'matrix/A2:B2/4/2',
    'hit/A2:B2/4/2/3/2/null',
    'miss/D2/4/1',
    'window/lag/2026-01/-/-/null',
  ];
  render(<InstanceTrail graph={sealed} current={0} />);
  const labels = screen.getByTestId('instance-ranges');
  expect(labels.textContent).toContain('Matrix hit A2:B2 [3, 2] · Null');
  expect(labels.textContent).toContain('No match, fallback used');
  expect(labels.textContent).toContain('Outside window');
});
