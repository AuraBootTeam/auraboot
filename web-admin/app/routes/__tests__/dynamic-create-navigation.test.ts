import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { IMPERSONATION_KEY, JWT_TOKEN_KEY } from '~/constants/AuthConstant';
import { initialPathDecision, initializationParams } from '~/shared/services/pageInitialization';
import { revalidateRootShell } from '~/shared/services/listRevalidation';
import { loader } from '../p.$pageKey.new';

const { getSessionFromRequest, requireAuth, fetchResult } = vi.hoisted(() => ({
  getSessionFromRequest: vi.fn(), requireAuth: vi.fn(), fetchResult: vi.fn(),
}));
vi.mock('~/shared/services/session', () => ({ getSessionFromRequest, requireAuth }));
vi.mock('~/shared/services/http-client', () => ({ fetchResult }));
vi.mock('~/framework/meta/rendering/pages/DynamicPageRenderer', () => ({ DynamicPageRenderer: () => null }));
vi.mock('~/framework/meta/rendering/pages/DynamicPageUnavailable', () => ({ DynamicPageUnavailable: () => null }));

const url = new URL('https://example.test/p/orders/new');
const args = {
  currentUrl: new URL('https://example.test/p/orders?keyword=part&pageNum=3&pageSize=100'),
  nextUrl: url, currentParams: { pageKey: 'orders' }, nextParams: { pageKey: 'orders' },
  defaultShouldRevalidate: true,
};

beforeEach(() => {
  vi.resetAllMocks();
  getSessionFromRequest.mockResolvedValue(new Map([[JWT_TOKEN_KEY, 'jwt']]));
  requireAuth.mockResolvedValue('jwt');
  fetchResult.mockResolvedValue({ code: '0', data: null });
});

it('only reuses the root for plain same-model list-to-create navigation', () => {
  expect(revalidateRootShell(args)).toBe(false);
  expect(revalidateRootShell({ ...args, currentUrl: new URL('/p/orders', url) })).toBe(false);
  for (const extra of [
    { currentUrl: new URL('/p/orders?tenant=other', url) },
    { nextUrl: new URL('/p/orders/new?copy=1', url) },
    { nextUrl: new URL('/p/other/new', url) },
    { nextUrl: new URL('https://other.test/p/orders/new') },
    { currentUrl: url }, { formMethod: 'POST' as const }, { actionResult: null }, { actionStatus: 201 },
  ]) expect(revalidateRootShell({ ...args, ...extra })).toBe(true);
});

function load(context = new RouterContextProvider()) {
  return loader({ context, params: { pageKey: 'orders' }, request: new Request(url), url, pattern: '/p/:pageKey/new' });
}

it('uses only the matching request-scoped parent menu decision, including denial', async () => {
  expect(initializationParams(new Request(url))?.pagePath).toBe('/p/orders');
  expect(initializationParams(new Request(new URL('/p/c/orders/new', url)))).toBeNull();
  const context = new RouterContextProvider();
  context.set(initialPathDecision, Promise.resolve({ pagePath: '/p/orders', allowed: false }));
  expect((await load(context)).accessError).toBe('Access denied');
  expect(fetchResult).not.toHaveBeenCalled();
  context.set(initialPathDecision, Promise.resolve({ pagePath: '/p/other', allowed: true }));
  await load(context);
  expect(fetchResult).toHaveBeenCalledTimes(1);
});

it('checks parent access on every client navigation and honors revocation', async () => {
  expect((await load()).accessError).toBeNull();
  fetchResult.mockResolvedValue({ code: '403', message: 'Revoked' });
  expect((await load()).accessError).toBe('Revoked');
  expect(fetchResult).toHaveBeenCalledTimes(2);
  expect(fetchResult).toHaveBeenCalledWith('/api/menu/by-path',
    expect.objectContaining({ token: 'jwt', params: { path: '/p/orders' } }), expect.any(Request));
});

it('returns to document guards for missing sessions, impersonation and failed authentication', async () => {
  for (const values of [new Map(), new Map([[JWT_TOKEN_KEY, 'token'], [IMPERSONATION_KEY, 'active']])]) {
    getSessionFromRequest.mockResolvedValueOnce(values);
    await expect(load()).rejects.toMatchObject({ status: 302 });
  }
  expect(fetchResult).not.toHaveBeenCalled();
  for (const result of [{ code: '401' }, { code: '503' }, { httpStatus: 401, code: '0' }]) {
    fetchResult.mockResolvedValueOnce(result);
    await expect(load()).rejects.toMatchObject({ status: 302 });
  }
});
