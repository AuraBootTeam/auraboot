import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import type { BlockReport } from './report';
import { reuse } from './TeamSections';
import { replacements } from './FormulaReplace';
function sample(): BlockReport {
  return JSON.parse(
    readFileSync('../platform/src/test/resources/report/v2.1/orderList.block.json', 'utf8'),
  );
}
it('stages literal matches in formula text only, without regex expansion or binding changes', () => {
  const entries = [
    { id: 'A1', text: 'A1+A1' },
    { id: 'A1_B', text: 'cost' },
  ];
  expect(replacements(entries, 'A1', '$2')).toEqual([{ ...entries[0], after: '$2+$2' }]);
  expect(replacements(entries, '', 'x')).toEqual([]);
  expect(entries[0].text).toBe('A1+A1');
});
it('copies a range with fresh identifiers and rejects a partial range', () => {
  const doc = sample();
  const size = doc.layout.blocks.length;
  const next = reuse(doc, sample(), 1, 1, '', '') as BlockReport;
  expect(next.layout.blocks).toHaveLength(size + 1);
  expect(next.layout.blocks[size].id).not.toBe(doc.layout.blocks[0].id);
  expect(() => reuse(doc, sample(), 1, size + 1, '', '')).toThrow('SECTION');
  expect(doc.layout.blocks).toHaveLength(size);
});
it('requires a real source and target style', () => {
  const doc = sample();
  expect(() => reuse(doc, sample(), 1, 1, 'missing', 'x')).toThrow('STYLE');
});
