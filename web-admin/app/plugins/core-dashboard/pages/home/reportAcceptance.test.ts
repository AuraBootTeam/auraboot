import { expect, it } from 'vitest';
import { reconcile } from './ReportDrafts';
import { verifyExport } from '~/plugins/core-designer/components/report-designer/contract/grid/RuntimePanel';

const row = (id: string, n: string | null) => ({ key: [id], values: { amount: n } });
const ledger = (...rows: ReturnType<typeof row>[]) => ({ rows, totals: { amount: '100' } });
it('isolates a missing and an added key even when totals balance', () => {
  const a = row('A', '45'),
    b = row('B', '55');
  expect(reconcile(ledger(a, b), ledger(b, row('C', '45'))).map((r) => r.reason)).toEqual([
    'removed',
    'order',
    'added',
  ]);
  expect(reconcile(ledger(a, b), ledger(b, a)).map((r) => r.reason)).toEqual(['order', 'order']);
});
it('preserves exact amounts and refuses ambiguous identity', () => {
  const a = row('A', null);
  expect(reconcile(ledger(a, a), ledger(a)).every((x) => x.reason === 'duplicate')).toBe(true);
  expect(
    reconcile(
      ledger(a, row('B', '9007199254740993')),
      ledger(row('A', '0'), row('B', '9007199254740992')),
    ).map((x) => x.fields),
  ).toEqual([['amount'], ['amount']]);
});
it('checks the delivered bytes before saving', async () => {
  const sha = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  expect(await verifyExport(new TextEncoder().encode('abc').buffer, sha)).toBe(true);
  expect(await verifyExport(new TextEncoder().encode('abd').buffer, sha)).toBe(false);
});
