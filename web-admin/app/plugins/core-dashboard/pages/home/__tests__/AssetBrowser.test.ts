import { expect, it } from 'vitest';
import { fieldGroups } from '../CatalogFields';
import { partitionAssets } from '../AnalysisHighlights';
import type { Asset } from '../analysisCatalog';

const report: Asset = { kind: 'report', pid: 'a', title: 'Sales', href: '/sales', favorite: true };
const board: Asset = {
  kind: 'dashboard',
  code: 'a',
  title: 'Sales',
  href: '/board',
  seen: '2026-03-07',
};
it('keeps cross-kind identities distinct, with a single link per asset including recents', () => {
  const newer = { ...report, seen: '2026-03-08' };
  expect(partitionAssets([board, newer, board], true)).toEqual({ picks: [newer, board], rest: [] });
  expect(partitionAssets([board, newer, board], false)).toEqual({
    picks: [],
    rest: [board, newer],
  });
  expect(partitionAssets([report], true).picks).toEqual([report]);
});
it('preserves overflow assets without repeating highlighted ones', () => {
  const rows = [0, 1, 2, 3, 4].map((i) => ({ ...report, pid: String(i) }));
  const { picks, rest } = partitionAssets(rows, true);
  expect(picks).toHaveLength(3);
  expect([...picks, ...rest]).toEqual(rows);
});
it('keeps numeric grain keys in dimensions and exposes only available projection fields', () => {
  const key = { id: 'sku', label: 'SKU', nullable: false, type: 'integer' as const };
  const price = { ...key, id: 'price', label: 'Price', type: 'decimal' as const };
  const date = { ...key, id: 'date', label: 'Date', type: 'date' as const };
  expect(fieldGroups({ grain: ['sku'], fields: [key, date, price] })).toEqual([
    [price],
    [key, date],
  ]);
  expect(fieldGroups({ grain: [], fields: [] })).toEqual([[], []]);
});
