// @vitest-environment node
import { renderToString } from 'react-dom/server';
import { RouterContextProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { initialPathDecision } from '~/shared/services/pageInitialization';
import Create, { loader } from '../p.$pageKey.new';
import Edit from '../p.$pageKey.edit';

const routeData = vi.hoisted(() => vi.fn());
vi.mock('react-router', async (load) => ({
  ...await load<typeof import('react-router')>(),
  useLoaderData: routeData,
}));
vi.mock('~/shared/services/session', () => ({
  requireAuth: vi.fn(async () => 'session'),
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

describe('standalone form initialization', () => {
  it.each([true, false])('respects the create route access decision %s', async allowed => {
    const context = new RouterContextProvider();
    context.set(initialPathDecision, Promise.resolve({ pagePath: '/p/orders', allowed }));
    const request = new Request('http://localhost/p/orders/new?dv.name=example');
    routeData.mockReturnValue(await loader({
      request, context, params: { pageKey: 'orders' }, url: new URL(request.url), pattern: '/p/:pageKey/new',
    }));
    const html = renderToString(<Create />);
    if (allowed) {
      expect(html.match(/page-initial/g)).toHaveLength(1);
      expect(html).toContain('/api/dynamic/orders_form/page-initial"');
      expect(html).toContain('use-credentials');
    } else {
      expect(html).not.toContain('page-initial');
    }
  });

  it('never includes record identifiers or speculates on invalid or anonymous edit requests', () => {
    routeData.mockReturnValue({ tableName: 'orders', recordPid: 'private-id', authenticated: true });
    expect(renderToString(<Edit />)).toContain('/api/dynamic/orders_form/page-initial"');
    routeData.mockReturnValue({ tableName: 'orders', authenticated: false });
    expect(renderToString(<Edit />)).not.toContain('page-initial');
    routeData.mockReturnValue({ tableName: '../orders', authenticated: true });
    expect(renderToString(<Edit />)).not.toContain('page-initial');
  });
});
