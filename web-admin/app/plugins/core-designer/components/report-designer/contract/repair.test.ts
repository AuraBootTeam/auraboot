import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parentRepair } from './repair';
import type { CellGridReport } from './report';
test('a unique compatible parent gives a non-mutating patch, ambiguity stays manual', () => {
  const doc: CellGridReport = JSON.parse(
    readFileSync('../platform/src/test/resources/report/v2.1/budget.cellgrid.json', 'utf8'),
  );
  const cell = doc.layout.cells.find((c) => c.id === 'person')!;
  cell.scope.left = { mode: 'explicit', cell: 'person' };
  expect(parentRepair(doc, 'person', 'LEFT_PARENT')).toMatchObject({
    from: 'person',
    to: 'region',
  });
  expect(cell.scope.left.cell).toBe('person');
  expect(parentRepair(doc, 'person', 'SCHEMA')).toBeUndefined();
  doc.layout.cells.push({ ...doc.layout.cells.find((c) => c.id === 'region')!, id: 'extra' });
  expect(parentRepair(doc, 'person', 'LEFT_PARENT')).toBeUndefined();
});
