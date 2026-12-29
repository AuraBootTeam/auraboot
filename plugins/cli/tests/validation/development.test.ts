import { afterEach, expect, it, vi } from 'vitest';
import { probeDevelopment } from '../../src/doctor/development.js';
import { resolveTenantContext } from '../../src/mcp/tenant-pin.js';
import { catalog } from '../../src/dsl/contracts.js';

const tenant = '395925021001912321';
const token = (claim: string) => 'a.' + Buffer.from('{"tenantId":' + claim + '}').toString('base64url') + '.b';
afterEach(() => vi.unstubAllGlobals());

it('preserves full tenant precision or refuses the session on older engines', () => {
  const id = resolveTenantContext(token(tenant));
  if (Number(process.versions.node.split('.')[0]) >= 22 || id.kind === 'ok') {
    expect(id).toMatchObject({ kind: 'ok', ctx: { tenantId: tenant } });
  } else expect(id.kind).toBe('error');
});

it('requires the expected tenant, compatible registry and actual import grant', async () => {
  const grants = ['plugin.plugin.manage'];
  const registry = { version: catalog().version.registry, enums: { BlockType: ['table'] } };
  const base = 'http://localhost';
  const jwt = token(JSON.stringify(tenant));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error');
    const path = new URL(url).pathname;
    if (!path.startsWith('/api/auth') && !path.includes('registry')) expect(init.headers).toEqual({});
    return Response.json(path.includes('registry') ? registry : path.endsWith('/me') ?
      { data: { user: { tenantId: tenant }, permissions: { permissionCodes: grants } } } :
      { status: 'UP', build: { version: '1' } });
  }));
  expect((await probeDevelopment(base, jwt, tenant)).ok).toBe(true);
  expect((await probeDevelopment(base, jwt, tenant + '0')).ok).toBe(false);
  expect((await probeDevelopment(base, null, tenant)).ok).toBe(false);
  grants.pop();
  expect((await probeDevelopment(base, jwt, tenant)).ok).toBe(false);
  grants.push('plugin.plugin.manage');
  Object.assign(registry, { version: 'unsupported' });
  expect((await probeDevelopment(base, jwt, tenant)).ok).toBe(false);
});

it('never replaces a revoked MCP identity with ambient credentials', async () => {
  const { ApiClient } = await import('../../src/client/api-client.js');
  const auth = await import('../../src/client/auth.js');
  const login = vi.spyOn(auth, 'autoLogin').mockResolvedValue('other-identity');
  const fetch = vi.fn(async () => new Response('Session expired', { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  try {
    const client = new ApiClient({ token: 'revoked', interactive: false });
    expect(await client.get('/api/auth/me')).toMatchObject({ ok: false, status: 401 });
    expect(login).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { login.mockRestore(); }
});
