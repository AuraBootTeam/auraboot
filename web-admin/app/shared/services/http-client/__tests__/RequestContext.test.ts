import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserContext, createServerContext, getTimezoneFromRequest } from '../RequestContext';
import { buildRequest } from '../URLBuilder';

describe('browser request context', () => {
  afterEach(() => vi.restoreAllMocks());

  it('never reads the JWT from browser storage', () => {
    window.sessionStorage.setItem('jwtToken', 'session-token');
    window.localStorage.setItem('jwtToken', 'local-token');
    const sessionGet = vi.spyOn(Storage.prototype, 'getItem');

    const context = createBrowserContext();

    expect(context.token).toBeUndefined();
    expect(sessionGet).not.toHaveBeenCalledWith('jwtToken');
  });
});

describe('SSR request timezone', () => {
  it('uses the effective timezone cookie for rendering and outbound requests', async () => {
    const request = new Request('https://example.test/orders', {
      headers: { Cookie: 'a=1; effective-timezone=America%2FLos_Angeles' },
    });

    expect(getTimezoneFromRequest(request)).toBe('America/Los_Angeles');
    const context = await createServerContext(request);
    const outbound = buildRequest('/api/orders', { method: 'get' }, context);
    expect(new Headers(outbound.init.headers).get('X-Timezone')).toBe('America/Los_Angeles');
  });

  it.each(['invalid%2Fzone', '%E0%A4'])('ignores an invalid timezone cookie %s', (value) => {
    const request = new Request('https://example.test/orders', {
      headers: { Cookie: `effective-timezone=${value}` },
    });
    expect(getTimezoneFromRequest(request)).toBeUndefined();
  });
});
