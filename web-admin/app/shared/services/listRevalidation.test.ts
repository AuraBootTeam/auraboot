import { expect, it } from 'vitest';
import { revalidateListShell } from './listRevalidation';

type Args = Parameters<typeof revalidateListShell>[0];

function revalidate(path: string, extra: Partial<Args> = {}) {
  const currentUrl = new URL('https://example.test/p/orders?view=mine');
  return revalidateListShell({
    currentUrl,
    nextUrl: new URL(path, currentUrl),
    currentParams: { pageKey: 'orders' },
    nextParams: { pageKey: 'orders' },
    defaultShouldRevalidate: true,
    ...extra,
  });
}

it.each(['keyword=test', 'pageNum=2', 'pageSize=100&pageNum=1'])(
  'only skips shell loaders for list-local updates: %s',
  query => expect(revalidate('?view=mine&' + query)).toBe(false),
);

it.each([
  '?view=mine', '?view=other&keyword=test', '?view=mine&tenant=a',
  '/p/products?view=mine&keyword=test', '?view=mine&filter_status=1',
])('preserves refresh, scope and navigation changes: %s', path => {
  expect(revalidate(path)).toBe(true);
});

it('respects submissions, router overrides and non-list surfaces', () => {
  const path = '?view=mine&keyword=test';
  expect(revalidate(path, { formMethod: 'POST' })).toBe(true);
  expect(revalidate(path, { actionStatus: 200 })).toBe(true);
  expect(revalidate('?view=other', { defaultShouldRevalidate: false })).toBe(false);
  const currentUrl = new URL('https://example.test/p/orders/new?view=mine');
  expect(revalidate(path, { currentUrl })).toBe(true);
});
