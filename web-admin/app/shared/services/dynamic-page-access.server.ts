import { redirectDocument } from 'react-router';
import { fetchResult } from '~/shared/services/http-client';

export async function resolveDynamicPageAccessError(
  request: Request,
  token: string | null,
  pageKey: string,
  menuPath = `/p/${pageKey}`,
  verifySession = false,
): Promise<string | null> {
  if (!token) return null;

  const menuResult = await fetchResult<unknown>(
    '/api/menu/by-path',
    {
      method: 'get',
      params: { path: menuPath },
      token,
      timeout: 5_000,
    },
    request,
  );

  if (String(menuResult.code) === '403' || menuResult.httpStatus === 403) {
    return menuResult.message || menuResult.desc || 'Access denied';
  }

  // A child-only navigation has no separate root identity check. On an
  // expired session or an indeterminate response run the full document guards.
  const status = menuResult.httpStatus;
  const resolved = status && status >= 400
    ? status === 404
    : String(menuResult.code) === '404' || (String(menuResult.code) === '0' && menuResult.success !== false);
  if (verifySession && !resolved) {
    const url = new URL(request.url);
    throw redirectDocument(url.pathname + url.search);
  }

  // Dynamic pages do not have to be mounted as menus. Only an explicit 403
  // blocks the route; success(null), 404, and transient lookup errors retain
  // compatibility with the model-driven fallback renderer.
  return null;
}
