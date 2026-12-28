/**
 * Unit tests for userService
 *
 * Pure utility functions (hasPermission, hasRole, hasAnyPermission, hasAllPermissions)
 * are tested directly.
 *
 * fetchUserInfo / getUserInfo use native fetch + session + process.env; we mock
 * both getTokenFromRequest and global fetch to exercise the network paths.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getTokenMock } = vi.hoisted(() => ({
  getTokenMock: vi.fn(),
}));

vi.mock('~/shared/services/session', () => ({
  getTokenFromRequest: getTokenMock,
}));

import {
  fetchUserInfo,
  getUserInfo,
  hasPermission,
  hasRole,
  hasAnyPermission,
  hasAllPermissions,
} from '../userService';
import { ErrorCodes } from '~/shared/services/http-client/types';

import { RouterContextProvider } from 'react-router';
import type { UserPermissions } from '~/utils/type';

const FAKE_REQUEST = new Request('http://localhost/');
const TOKEN = 'test-jwt';
const permission = (code: string, name: string) => ({ id: 1, code, name, type: 'action' });
const role = (code: string, name: string) => ({ id: 1, code, name, type: 'role' });

// ── hasPermission ─────────────────────────────────────────────────────────────

describe('hasPermission', () => {
  it.each(['codes', 'legacy'])('honors an explicitly granted wildcard in %s snapshots', (format) => {
    const perms: UserPermissions = {
      roles: [],
      permissions: format === 'legacy' ? [permission('*', 'All permissions')] : [],
      permissionCodes: format === 'codes' ? ['*'] : undefined,
    };
    expect(hasPermission(perms, 'model.tenant_member.suspend')).toBe(true);
  });

  it('does not infer a wildcard grant from a role name', () => {
    const perms: UserPermissions = {
      roles: [role('tenant_admin', 'Administrator')], permissions: [], permissionCodes: [],
    };
    expect(hasPermission(perms, 'model.tenant_member.suspend')).toBe(false);
  });

  it('returns false when permissions is undefined', () => {
    expect(hasPermission(undefined, 'some.code')).toBe(false);
  });

  it('returns true when permissionCodes array contains the code', () => {
    const perms: UserPermissions = {
      roles: [],
      permissions: [],
      permissionCodes: ['order.view', 'order.edit'],
    };
    expect(hasPermission(perms, 'order.view')).toBe(true);
  });

  it('returns true when permissions array has matching code', () => {
    const perms: UserPermissions = {
      roles: [],
      permissions: [permission('order.delete', 'Delete Order')],
    };
    expect(hasPermission(perms, 'order.delete')).toBe(true);
  });

  it('returns false when code is not in either list', () => {
    const perms: UserPermissions = {
      roles: [],
      permissions: [permission('order.view', 'View Order')],
      permissionCodes: ['order.view'],
    };
    expect(hasPermission(perms, 'order.admin')).toBe(false);
  });

  it('returns false when both lists are empty', () => {
    const perms: UserPermissions = { roles: [], permissions: [] };
    expect(hasPermission(perms, 'some.code')).toBe(false);
  });
});

// ── hasRole ───────────────────────────────────────────────────────────────────

describe('hasRole', () => {
  it('returns false when permissions is undefined', () => {
    expect(hasRole(undefined, 'admin')).toBe(false);
  });

  it('returns true when roles contains matching code', () => {
    const perms: UserPermissions = {
      roles: [role('admin', 'Admin')],
      permissions: [],
    };
    expect(hasRole(perms, 'admin')).toBe(true);
  });

  it('returns false when role code does not match', () => {
    const perms: UserPermissions = {
      roles: [role('viewer', 'Viewer')],
      permissions: [],
    };
    expect(hasRole(perms, 'admin')).toBe(false);
  });
});

// ── hasAnyPermission ──────────────────────────────────────────────────────────

describe('hasAnyPermission', () => {
  const perms: UserPermissions = {
    roles: [],
    permissions: [permission('order.view', 'View Order')],
    permissionCodes: ['report.export'],
  };

  it('returns true when at least one permission matches', () => {
    expect(hasAnyPermission(perms, ['admin.all', 'order.view'])).toBe(true);
  });

  it('returns false when none match', () => {
    expect(hasAnyPermission(perms, ['admin.all', 'order.edit'])).toBe(false);
  });

  it('returns false for empty permission code list', () => {
    expect(hasAnyPermission(perms, [])).toBe(false);
  });
});

// ── hasAllPermissions ─────────────────────────────────────────────────────────

describe('hasAllPermissions', () => {
  const perms: UserPermissions = {
    roles: [],
    permissions: [permission('order.view', 'View')],
    permissionCodes: ['order.edit'],
  };

  it('returns true when all permissions match', () => {
    expect(hasAllPermissions(perms, ['order.view', 'order.edit'])).toBe(true);
  });

  it('returns false when any permission is missing', () => {
    expect(hasAllPermissions(perms, ['order.view', 'order.delete'])).toBe(false);
  });

  it('returns true for empty list (vacuously true)', () => {
    expect(hasAllPermissions(perms, [])).toBe(true);
  });
});

// ── fetchUserInfo ─────────────────────────────────────────────────────────────

describe('fetchUserInfo', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  const originalBffInternalUrl = process.env.BFF_INTERNAL_URL;

  beforeEach(() => {
    getTokenMock.mockReset();
    fetchSpy = vi.spyOn(global, 'fetch');
  });

  afterEach(() => {
    if (originalBffInternalUrl === undefined) {
      delete process.env.BFF_INTERNAL_URL;
    } else {
      process.env.BFF_INTERNAL_URL = originalBffInternalUrl;
    }
    fetchSpy.mockRestore();
  });

  it.each(['/home', '/p/orders', '/p/orders/new'])('requires server confirmation of the exact translation bundle on %s', async path => {
    getTokenMock.mockResolvedValue(TOKEN);
    const request = new Request('http://localhost' + path, { headers: { cookie: 'locale=tag-' + path.split('/').at(-1) } });
    const respond = (pid: string, messageTag: string, messages?: object) => {
      const shell = { navigation: { identity: { user: { pid } }, menus: [] }, messages };
      fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data: path === '/home' ? { shell, messageTag, dashboard: {} } : { ...shell, messageTag } }));
      return fetchUserInfo(request, true);
    };
    vi.stubGlobal('window', undefined);
    try {
      const first = await respond('a', 'v1', { title: 'A' });
      const hit = await respond('a', 'v1');
      expect(hit?.initial?.messages).toBe(first?.initial?.messages);
      expect(String(fetchSpy.mock.calls[1][0])).toContain('messageTag=v1');
      expect((await respond('b', 'v2'))?.initial?.messages).toBeUndefined();
      expect((await respond('b', 'v2', { title: 'B' }))?.initial?.messages).toEqual({ title: 'B' });
      expect((await respond('a', 'v1'))?.initial?.messages).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shares one home read per router request without copying identity into widgets', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    const request = new Request('http://localhost/home');
    const context = new RouterContextProvider();
    const shell = { navigation: { identity: { user: { pid: 'caller', jwt: TOKEN } }, menus: [] } };
    const dashboard = { widgets: [] };
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data: { shell, dashboard, preview: [] } }));
    const [a, b] = await Promise.all([getUserInfo(request, context, true), getUserInfo(request.clone(), context)]);
    expect(a.initial?.home).toEqual({ dashboard, widgets: { preview: [] } });
    expect(a.initial).toBe(b.initial);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/api/menu/session/landing');
  });

  it.each(['/home', '/home?mobileLogin=1'])('initializes role navigation without requesting a protected dashboard on %s', async path => {
    getTokenMock.mockResolvedValue(TOKEN);
    const menus = [{ path: '/inventory/pda-tasks', landingRole: 'operator' }];
    const shell = { navigation: { identity: { user: { pid: 'worker' },
      permissions: { roles: [{ code: 'operator' }], permissionCodes: ['work.read'] } }, menus } };
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data: { shell, dashboard: null } }));
    const result = await fetchUserInfo(new Request('http://localhost' + path), true);
    expect(result?.menus).toEqual(menus);
    expect(result?.initial?.home).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(new URL(String(fetchSpy.mock.calls[0][0])).pathname).toBe('/api/menu/session/landing');
  });

  it('shares a private page initialization only within its loader context', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    const request = new Request('http://localhost/p/orders', { headers: { cookie: 'locale=en-US' } });
    const context = new RouterContextProvider();
    const data = {
      navigation: { identity: { user: { pid: 'caller', jwt: TOKEN } }, menus: [] },
      messages: { title: 'Orders' }, spaces: [], pendingCount: 0, pagePath: '/p/orders', allowed: false,
    };
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data }));
    const [one, two] = await Promise.all([
      getUserInfo(request, context, true), getUserInfo(request.clone(), context),
    ]);
    expect(one.initial).toEqual({
      spaces: [], messages: data.messages, pendingCount: 0, access: { pagePath: '/p/orders', allowed: false },
    });
    expect(two).toEqual(one);
    expect(one.user).not.toHaveProperty('jwt');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchSpy.mock.calls[0][0]));
    expect(url.pathname).toBe('/api/menu/session/initial');
    expect(url.searchParams.get('locale')).toBe('en-US');
    expect(url.searchParams.get('pagePath')).toBe('/p/orders');
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data: { ...data, pagePath: '/p/other' } }));
    const other = await getUserInfo(request, new RouterContextProvider(), true);
    expect(other.initial?.access).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('uses legacy navigation only when the page endpoint is absent', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    const request = new Request('http://localhost/p/orders');
    fetchSpy.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data: {
      identity: { user: { pid: 'legacy' } }, menus: [],
    } }));
    expect(await fetchUserInfo(request, true)).toMatchObject({ user: { pid: 'legacy' }, menus: [] });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '403' }, { status: 403 }));
    await expect(fetchUserInfo(request, true)).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it.each([403, 404])('home HTTP %i can only seed the separate shell', async (status) => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValueOnce(Response.json({}, { status }));
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data: {
      navigation: { identity: { user: { pid: 'caller' } }, menus: [] },
    } }));
    const info = await fetchUserInfo(new Request('http://localhost/home'), true);
    expect(info?.initial?.home).toBeUndefined();
    expect(info?.user.pid).toBe('caller');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[1][0])).toContain('/api/menu/session/initial');
  });

  it('does not retry an expired home session', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValueOnce(Response.json({}, { status: 401 }));
    expect(await fetchUserInfo(new Request('http://localhost/home'), true)).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('shares the current navigation with cloned loaders and strips the token', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    const context = new RouterContextProvider();
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data: {
      identity: { user: { pid: 'caller', jwt: TOKEN } }, menus: [], agentInstalled: false, entitlementsDisabled: true,
    } }));
    const [one, two] = await Promise.all([
      getUserInfo(FAKE_REQUEST, context, true),
      getUserInfo(FAKE_REQUEST.clone(), context),
    ]);
    expect(one).toMatchObject({ user: { pid: 'caller' }, menus: [], agentInstalled: false, entitlementsDisabled: true });
    expect(one.user).not.toHaveProperty('jwt');
    expect(two).toEqual(one);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/api/menu/session');
  });

  it('falls back to identity only on an unsupported navigation endpoint', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    fetchSpy.mockResolvedValueOnce(Response.json({ code: '0', data: { user: { pid: 'caller' } } }));
    expect(await fetchUserInfo(FAKE_REQUEST, true)).toMatchObject({ user: { pid: 'caller' } });
    expect(String(fetchSpy.mock.calls[1][0])).toContain('/api/auth/me');
  });

  it.each([403, 503])('never bypasses a failed navigation read (%s)', async (status) => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValueOnce(Response.json({ code: 'denied' }, { status }));
    await expect(fetchUserInfo(FAKE_REQUEST, true)).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('returns null when no token is available', async () => {
    getTokenMock.mockResolvedValue(null);

    const result = await fetchUserInfo(FAKE_REQUEST);

    expect(result).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('calls /api/auth/me with Bearer token and returns user info', async () => {
    getTokenMock.mockResolvedValue(TOKEN);

    const userData = {
      user: { id: 42, name: 'Alice', jwt: 'must-not-reach-browser' },
      permissions: { roles: [], permissions: [] },
      preferences: null,
    };

    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({ code: '0', data: userData }),
    } as any);

    const result = await fetchUserInfo(FAKE_REQUEST);

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/me'),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${TOKEN}` }),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(result!.user).toEqual({ id: 42, name: 'Alice' });
    expect(result!.permissions).toEqual({ roles: [], permissions: [] });
    expect(result!.preferences).toBeNull();
  });

  it('returns null when the backend authoritatively rejects the session', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      json: async () => ({ code: '401', message: 'Unauthorized', data: null }),
    } as any);

    const result = await fetchUserInfo(FAKE_REQUEST);

    expect(result).toBeNull();
  });

  it('returns null when result code is not 0', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({ code: '401', data: null }),
    } as any);

    const result = await fetchUserInfo(FAKE_REQUEST);

    expect(result).toBeNull();
  });

  it('does not treat an authoritative 403 permission denial as an expired session', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      json: async () => ({ code: '403', message: 'Forbidden', data: null }),
    } as any);

    await expect(fetchUserInfo(FAKE_REQUEST)).rejects.toMatchObject({
      name: 'UserInfoUnavailableError',
      code: '403',
    });
  });

  it('keeps transport failures distinct from invalid sessions', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockRejectedValue(new Error('Network error'));

    await expect(fetchUserInfo(FAKE_REQUEST)).rejects.toMatchObject({
      name: 'UserInfoUnavailableError',
      code: ErrorCodes.NETWORK_ERROR,
    });
  });

  it('keeps backend 5xx failures distinct from invalid sessions', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      json: async () => ({ code: '503', message: 'Service Unavailable', data: null }),
    } as any);

    await expect(fetchUserInfo(FAKE_REQUEST)).rejects.toMatchObject({
      name: 'UserInfoUnavailableError',
      code: '503',
    });
  });

  it('defaults permissions to empty arrays when not provided', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: '0',
        data: { user: { id: 1 }, permissions: undefined, preferences: undefined },
      }),
    } as any);

    const result = await fetchUserInfo(FAKE_REQUEST);

    expect(result!.permissions).toEqual({ roles: [], permissions: [] });
    expect(result!.preferences).toBeNull();
  });

  it('uses the SSR BFF URL instead of the Spring Boot fallback', async () => {
    process.env.BFF_INTERNAL_URL = 'http://127.0.0.1:6190';
    getTokenMock.mockResolvedValue(TOKEN);

    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: '0',
        data: {
          user: { id: 42, name: 'Alice' },
          permissions: { roles: [], permissions: [] },
          preferences: null,
        },
      }),
    } as any);

    await fetchUserInfo(FAKE_REQUEST);

    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:6190/api/auth/me',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${TOKEN}` }),
      }),
    );
  });
});

// ── getUserInfo ───────────────────────────────────────────────────────────────

describe('getUserInfo', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    getTokenMock.mockReset();
    fetchSpy = vi.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('returns nulls when no token', async () => {
    getTokenMock.mockResolvedValue(null);

    const result = await getUserInfo(new Request('http://localhost/home'));

    expect(result).toEqual({ user: null, permissions: null, preferences: null });
  });

  it('returns full info on success', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    const userData = {
      user: { id: 42, name: 'Alice' },
      permissions: { roles: [{ code: 'admin', name: 'Admin' }], permissions: [] },
      preferences: { theme: 'dark' },
    };
    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({ code: '0', data: userData }),
    } as any);

    const result = await getUserInfo(new Request('http://localhost/home'));

    expect(result.user).toEqual(userData.user);
    expect(result.permissions?.roles).toHaveLength(1);
    expect(result.preferences).toEqual({ theme: 'dark' });
  });
});

describe('request scoped user info', () => {
  afterEach(() => vi.restoreAllMocks());
  it('deduplicates concurrent parent/child loaders but never reuses another request identity', async () => {
    getTokenMock.mockResolvedValue(TOKEN);
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        code: '0',
        data: { user: { id: 42 }, permissions: { roles: [], permissions: [] } },
      }),
    } as any);
    const request = new Request('http://localhost/home');
    const loaderContext = new RouterContextProvider();
    const [parent, child] = await Promise.all([
      getUserInfo(request, loaderContext),
      getUserInfo(request.clone(), loaderContext),
    ]);
    expect(parent.user).toEqual(child.user);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await getUserInfo(new Request('http://localhost/home'), new RouterContextProvider());
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
