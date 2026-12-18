import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReadTimings } from './ReadTimings';
vi.mock('./GridSetup', () => ({ useLabel: () => (_: string, en: string) => en }));
afterEach(cleanup);

it('ranks readings without changing calculation order or disclosing source ids', () => {
  const reads = [
    { sheet: 'North', dataset: 'private_source', scanned: 0, history: false, elapsedMicros: 112 },
    { sheet: 'South', dataset: 'private_source', scanned: 12, history: true, elapsedMicros: 15432 },
  ];
  const { container } = render(<ReadTimings datasets={[{ id: 'private_source' }]} reads={reads} />);
  const rows = container.querySelectorAll('tbody tr');
  expect(rows[0].textContent).toContain('SouthDataset 1History1215.432 ms');
  expect(rows[1].textContent).toContain('NorthDataset 1Current00.112 ms');
  expect(reads[0].sheet).toBe('North');
  expect(container.textContent).not.toContain('private_source');
});

it('omits the panel for calculations with no reads', () => {
  render(<ReadTimings datasets={[]} reads={[]} />);
  expect(screen.queryByTestId('trial-reads')).toBeNull();
});
