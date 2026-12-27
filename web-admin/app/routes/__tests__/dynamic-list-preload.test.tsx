// @vitest-environment node
import { renderToString } from 'react-dom/server';
import { RouterContextProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { initialPathDecision } from '~/shared/services/pageInitialization';
import { getTokenFromRequest } from '~/shared/services/session';
import DynamicTableList, { loader } from '../p.$pageKey';

const routeData = vi.hoisted(() => vi.fn());
vi.mock('react-router', async (load) => ({
  ...await load<typeof import('react-router')>(),
  useLoaderData: routeData,
}));
vi.mock('~/shared/services/session', () => ({
  getTokenFromRequest: vi.fn(async () => 'session'),
}));
vi.mock('~/shared/services/dynamic-page-access.server', () => ({
  resolveDynamicPageAccessError: vi.fn(async () => null),
}));
vi.mock('~/framework/meta/rendering/pages/DynamicPageRenderer', () => ({
  DynamicPageRenderer: () => null,
}));
vi.mock('~/framework/meta/rendering/pages/DynamicPageUnavailable', () => ({
  DynamicPageUnavailable: () => null,
}));

async function renderList(key = 'orders', search = '', allowed = true) {
  const context = new RouterContextProvider();
  const pagePath = '/p/' + key;
  context.set(initialPathDecision, Promise.resolve({ pagePath, allowed }));
  const request = new Request('http://localhost' + pagePath + search);
  routeData.mockReturnValue(await loader({
    request,
    url: new URL(request.url),
    pattern: '/p/:pageKey',
    params: { pageKey: key },
    context,
  }));
  return renderToString(<DynamicTableList />);
}

describe('initial list document', () => {
  it('hints the exact credentialed desktop request once', async () => {
    const html = await renderList();
    expect(html.match(/page-initial/g)).toHaveLength(1);
    expect(html).toContain('/api/dynamic/orders_list/page-initial?firstPage=true');
    expect(html).toContain('use-credentials');
    expect(html).toContain('(min-width: 1024px)');
  });

  it('does not speculate on denied, anonymous, filtered or non-standard requests', async () => {
    expect(await renderList('orders', '', false)).not.toContain('page-initial');
    vi.mocked(getTokenFromRequest).mockResolvedValueOnce(null);
    expect(await renderList()).not.toContain('page-initial');
    expect(await renderList('orders', '?page=2')).not.toContain('page-initial');
    expect(await renderList('custom-view')).not.toContain('page-initial');
  });
});
