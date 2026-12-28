/**
 * Request Context Layer
 *
 * Provides unified request context abstraction for SSR and CSR environments.
 * Keeps JWT resolution server-side. Browser requests authenticate with the
 * httpOnly session cookie and never read a token into JavaScript.
 */

import { JWT_TOKEN_KEY } from '~/constants/AuthConstant';
import type { RequestContext } from './types';

/**
 * Create request context for SSR environment
 *
 * Extracts authentication token from React Router session cookie.
 * This function runs on the server side (Node.js) during SSR.
 *
 * @param request React Router Request object from loader/action
 * @returns RequestContext with token from session
 *
 * @example
 * // In a React Router loader
 * export async function loader({ request }: LoaderFunctionArgs) {
 *   const context = await createServerContext(request);
 *   // Use context.token for authenticated requests
 * }
 */
export async function createServerContext(request: Request): Promise<RequestContext> {
  const token = await getTokenFromSession(request);

  return {
    isServer: true,
    token,
    request,
    timezone: getTimezoneFromRequest(request),
  };
}

/**
 * Create request context for CSR environment
 *
 * Browser requests intentionally carry no JavaScript-readable token. The
 * browser attaches the same-origin httpOnly session cookie automatically.
 *
 * @returns RequestContext without a JavaScript-readable token
 *
 * @example
 * // In a React component
 * const context = createBrowserContext();
 * // Use context.token for authenticated requests
 */
export function createBrowserContext(): RequestContext {
  const timezone = getEffectiveTimezone();

  return {
    isServer: false,
    token: undefined,
    timezone,
  };
}

/**
 * Auto-detect environment and create appropriate context
 *
 * Determines whether code is running in SSR or CSR environment
 * and creates the corresponding context.
 *
 * Decision logic:
 * - If Request object is provided → SSR mode (use session)
 * - If no Request object → CSR mode (use the httpOnly cookie)
 *
 * @param request Optional React Router Request object
 * @returns RequestContext for current environment
 *
 * @example
 * // Automatic detection
 * const context = await createRequestContext(request); // SSR if request provided
 * const context = await createRequestContext();        // CSR if no request
 */
export async function createRequestContext(request?: Request): Promise<RequestContext> {
  if (request) {
    // SSR mode: Request object provided
    return createServerContext(request);
  } else {
    // CSR mode: No request object, running in browser
    return createBrowserContext();
  }
}

/**
 * Get token from React Router session (SSR)
 *
 * Extracts JWT token from session cookie using React Router's
 * cookie session storage.
 *
 * @param request React Router Request object
 * @returns Token string or undefined if not found
 */
async function getTokenFromSession(request: Request): Promise<string | undefined> {
  try {
    const { sessionStorage } = await import('~/shared/services/session');
    const cookie = request.headers.get('Cookie');
    const session = await sessionStorage.getSession(cookie);
    const token = session.get(JWT_TOKEN_KEY);
    // Normalize null to undefined
    return token || undefined;
  } catch (error) {
    return undefined;
  }
}

/**
 * Get effective timezone from localStorage.
 * Written by TimezoneContext after cascade resolution (user > tenant > browser).
 */
function getEffectiveTimezone(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage.getItem('effective-timezone') ?? undefined;
  } catch {
    return undefined;
  }
}

/** The same validated preference is used by SSR rendering and outbound requests. */
export function getTimezoneFromRequest(request: Request): string | undefined {
  return getTimezoneFromCookie(request.headers.get('Cookie') ?? '');
}

export function getTimezoneFromCookie(cookie: string): string | undefined {
  const match = cookie.match(/(?:^|;\s*)effective-timezone=([^;]+)/);
  if (!match?.[1]) return undefined;
  try {
    const timezone = decodeURIComponent(match[1]);
    Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return timezone;
  } catch {
    return undefined;
  }
}
