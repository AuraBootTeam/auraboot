import { createCookieSessionStorage, redirect } from 'react-router';

import {
  IMPERSONATION_KEY,
  JWT_TOKEN_KEY,
  OPERATOR_JWT_TOKEN_KEY,
  OPERATOR_REMEMBER_KEY,
  OPERATOR_TOKEN_EXPIRY_KEY,
  REMEMBER_KEY,
  TOKEN_EXPIRY_KEY,
  REFRESH_TOKEN_KEY,
} from '~/constants/AuthConstant';
import { post } from '~/shared/services/http-client';
import { internalRequest } from '~/shared/services/http-client/internal-api';
import { ResultHelper } from '~/utils/type';

const processEnv = typeof process !== 'undefined' ? process.env : undefined;
// React Router signs with the first key. The second key is only for a rolling
// deployment in which both generations must accept the same cookies.
function sessionSigningKeys(env: Record<string, string | undefined> | undefined): string[] {
  const primary = env?.SESSION_SECRET;
  const secondary = env?.SESSION_SECRET_SECONDARY;
  if (!primary?.trim()) {
    if (env?.NODE_ENV === 'production' || primary !== undefined || secondary !== undefined) {
      throw new Error('SESSION_SECRET must be set for production or explicit session configuration');
    }
    return ['dev-only-secret-do-not-use-in-production'];
  }
  if (secondary === undefined) return [primary];
  if (!secondary.trim() || secondary === primary) {
    throw new Error('SESSION_SECRET_SECONDARY must be nonempty and distinct from SESSION_SECRET');
  }
  return [primary, secondary];
}

/**
 * Resolves the `Secure` attribute for the `__session` cookie.
 *
 * Browsers refuse to store `Secure` cookies on plain-HTTP origins, so
 * HTTP-only CI/internal deployments must set `SESSION_COOKIE_SECURE=false`.
 * When the variable is absent the production-safe default applies
 * (`Secure` in production, absent otherwise). Any value other than
 * `true`/`false` fails fast instead of silently falling back.
 */
export function resolveSessionCookieSecure(
  env: Record<string, string | undefined> | undefined,
): boolean {
  const override = env?.SESSION_COOKIE_SECURE;
  if (override !== undefined && override !== '') {
    if (override === 'true') return true;
    if (override === 'false') return false;
    throw new Error(`SESSION_COOKIE_SECURE must be "true" or "false", got "${override}"`);
  }
  return (env?.NODE_ENV ?? 'development') === 'production';
}

/**
 * Deployment preflight for the session cookie configuration.
 *
 * Compares the effective `Secure` decision against the declared public origin
 * (`PUBLIC_URL`) and throws at startup when the browser would silently drop
 * the session cookie:
 * - HTTPS public origin requires `Secure` cookies;
 * - plain-HTTP public origin (other than localhost) rejects `Secure` cookies.
 */
export function assertSessionCookieDeployment(
  env: Record<string, string | undefined> | undefined,
): void {
  const publicUrl = env?.PUBLIC_URL;
  if (!publicUrl) return;

  let origin: URL;
  try {
    origin = new URL(publicUrl);
  } catch {
    throw new Error(`PUBLIC_URL is not a valid URL: "${publicUrl}"`);
  }

  const secure = resolveSessionCookieSecure(env);
  const hostname = origin.hostname;
  const isLoopbackHost =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';

  if (origin.protocol === 'https:' && !secure) {
    throw new Error(
      `PUBLIC_URL "${publicUrl}" is HTTPS but the __session cookie is not Secure. ` +
        'Remove SESSION_COOKIE_SECURE=false or set SESSION_COOKIE_SECURE=true.',
    );
  }

  if (origin.protocol === 'http:' && !isLoopbackHost && secure) {
    throw new Error(
      `PUBLIC_URL "${publicUrl}" is plain HTTP, so browsers will reject the Secure __session cookie. ` +
        'Set SESSION_COOKIE_SECURE=false for HTTP CI/internal deployments, or serve PUBLIC_URL via HTTPS.',
    );
  }
}

assertSessionCookieDeployment(processEnv);

export const sessionStorage = createCookieSessionStorage({
  cookie: {
    name: '__session',
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    secrets: sessionSigningKeys(processEnv),
    secure: resolveSessionCookieSecure(processEnv),
  },
});

/** Renew once the access token has at most this much time left. */
const RENEW_BEFORE_MS = 24 * 60 * 60 * 1000;

/**
 * Reads the `exp` claim from a JWT payload without verifying the signature.
 * Server-side only: used to persist the token deadline next to the token so the
 * loader can decide when to renew. The backend just issued/verified this token,
 * so reading the expiry from the payload is safe here.
 */
export function readJwtExp(token: string): number | null {
  try {
    const payloadPart = token.split('.')[1];
    if (!payloadPart) return null;
    const base64 = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as {
      exp?: number;
    };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null;
  } catch {
    return null;
  }
}

// 修改为存储JWT token的函数
export async function createUserSession({
  request,
  token,
  // refreshToken,
  remember,
  redirectTo,
}: {
  request: Request;
  token: string;
  // refreshToken?: string;
  remember: boolean;
  redirectTo: string;
}) {
  return redirect(redirectTo, {
    headers: { 'Set-Cookie': await commitUserSession(request, token, remember) },
  });
}

export async function commitUserSession(request: Request, token: string, remember: boolean) {
  const session = await getSessionFromRequest(request);
  clearImpersonationSession(session);
  session.set(JWT_TOKEN_KEY, token);
  const exp = readJwtExp(token);
  if (exp == null) throw new Error('Authentication response has no token expiry');
  session.set(TOKEN_EXPIRY_KEY, String(exp));
  session.set(REMEMBER_KEY, remember ? '1' : '0');
  return sessionStorage.commitSession(session, {
    maxAge: remember ? Math.max(0, exp - Math.floor(Date.now() / 1000)) : undefined,
  });
}

export interface ImpersonationSessionInfo {
  sessionPid: string;
  targetUserPid: string;
  targetMemberPid: string;
  targetDisplayName: string;
  operatorDisplayName: string;
  expiresAt: string;
  clientType: string;
}

type MutableSession = Awaited<ReturnType<typeof getSessionFromRequest>>;

function clearImpersonationSession(session: MutableSession): void {
  session.unset(IMPERSONATION_KEY);
  session.unset(OPERATOR_JWT_TOKEN_KEY);
  session.unset(OPERATOR_TOKEN_EXPIRY_KEY);
  session.unset(OPERATOR_REMEMBER_KEY);
}

export async function getImpersonationFromRequest(
  request: Request,
): Promise<ImpersonationSessionInfo | null> {
  const session = await getSessionFromRequest(request);
  const value = session.get(IMPERSONATION_KEY);
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<ImpersonationSessionInfo>;
  if (
    typeof candidate.sessionPid !== 'string' ||
    typeof candidate.targetUserPid !== 'string' ||
    typeof candidate.targetMemberPid !== 'string' ||
    typeof candidate.targetDisplayName !== 'string' ||
    typeof candidate.operatorDisplayName !== 'string' ||
    typeof candidate.expiresAt !== 'string' ||
    typeof candidate.clientType !== 'string'
  ) {
    return null;
  }
  return candidate as ImpersonationSessionInfo;
}

export async function commitImpersonationSession(
  request: Request,
  token: string,
  impersonation: ImpersonationSessionInfo,
): Promise<string> {
  const session = await getSessionFromRequest(request);
  if (session.get(IMPERSONATION_KEY)) {
    throw new Error('Nested impersonation is not allowed');
  }
  const operatorToken = session.get(JWT_TOKEN_KEY);
  if (typeof operatorToken !== 'string' || !operatorToken) {
    throw new Error('Operator session is missing');
  }
  const operatorExpiry = session.get(TOKEN_EXPIRY_KEY) ?? readJwtExp(operatorToken);
  if (operatorExpiry == null) {
    throw new Error('Operator session has no token expiry');
  }
  const impersonationExpiry = readJwtExp(token);
  if (impersonationExpiry == null) {
    throw new Error('Impersonation response has no token expiry');
  }

  session.set(OPERATOR_JWT_TOKEN_KEY, operatorToken);
  session.set(OPERATOR_TOKEN_EXPIRY_KEY, String(operatorExpiry));
  session.set(OPERATOR_REMEMBER_KEY, session.get(REMEMBER_KEY) === '1' ? '1' : '0');
  session.set(IMPERSONATION_KEY, impersonation);
  session.set(JWT_TOKEN_KEY, token);
  session.set(TOKEN_EXPIRY_KEY, String(impersonationExpiry));
  session.set(REMEMBER_KEY, '0');

  const operatorRemember = session.get(OPERATOR_REMEMBER_KEY) === '1';
  return sessionStorage.commitSession(session, {
    maxAge: operatorRemember
      ? Math.max(0, Number(operatorExpiry) - Math.floor(Date.now() / 1000))
      : undefined,
  });
}

export async function restoreOperatorSession(request: Request): Promise<string> {
  const session = await getSessionFromRequest(request);
  const operatorToken = session.get(OPERATOR_JWT_TOKEN_KEY);
  const operatorExpiry = session.get(OPERATOR_TOKEN_EXPIRY_KEY);
  const operatorRemember = session.get(OPERATOR_REMEMBER_KEY) === '1';
  if (typeof operatorToken !== 'string' || !operatorToken || operatorExpiry == null) {
    throw new Error('Operator session cannot be restored');
  }

  session.set(JWT_TOKEN_KEY, operatorToken);
  session.set(TOKEN_EXPIRY_KEY, String(operatorExpiry));
  session.set(REMEMBER_KEY, operatorRemember ? '1' : '0');
  clearImpersonationSession(session);
  return sessionStorage.commitSession(session, {
    maxAge: operatorRemember
      ? Math.max(0, Number(operatorExpiry) - Math.floor(Date.now() / 1000))
      : undefined,
  });
}

export interface SessionRenewalResult {
  retry?: boolean;
  renewed: boolean;
  setCookie?: string;
}

/**
 * Whether a session is close enough to its token deadline that a renewal should
 * be attempted. Pure and unit-tested; the default threshold is 24 hours.
 */
export function shouldAttemptRenewal(
  expiryEpochSeconds: number | null,
  nowMs: number,
  thresholdMs: number,
): boolean {
  if (expiryEpochSeconds == null || !Number.isFinite(expiryEpochSeconds)) return false;
  const expiryMs = expiryEpochSeconds * 1000;
  return expiryMs > nowMs && expiryMs - nowMs <= thresholdMs;
}

/**
 * Best-effort sliding-session renewal, called from the root loader after the
 * authenticated user resolves. When the token is inside the renewal window it
 * asks the backend for a fresh token and returns a Set-Cookie header for the
 * updated httpOnly session cookie. The previous token remains valid until its
 * natural expiry, so a dropped Set-Cookie on a redirect cannot strand the user.
 *
 * Any failure is deliberately non-fatal: the current token remains valid until
 * its real deadline and the normal 401 → login redirect takes over then.
 */
export async function maybeRenewSession(request: Request): Promise<SessionRenewalResult> {
  const session = await getSessionFromRequest(request);
  const token = session.get(JWT_TOKEN_KEY) as string | undefined;
  if (!token) return { renewed: false };

  const expiryRaw = session.get(TOKEN_EXPIRY_KEY);
  const expiry = expiryRaw == null ? readJwtExp(token) : Number(expiryRaw);
  if (!shouldAttemptRenewal(expiry, Date.now(), RENEW_BEFORE_MS)) {
    return { renewed: false };
  }

  const result = await post<{ jwt?: string }>(
    '/api/auth/renew',
    {},
    { token, timeout: 10_000, signal: request.signal },
    request,
  );
  const renewedJwt = result.data?.jwt;
  if (!ResultHelper.isSuccess(result) || !renewedJwt) {
    console.warn('[session] token renewal skipped:', result.code, result.message);
    return { renewed: false, retry: true };
  }

  const renewedExp = readJwtExp(renewedJwt);
  session.set(JWT_TOKEN_KEY, renewedJwt);
  if (renewedExp != null) {
    session.set(TOKEN_EXPIRY_KEY, String(renewedExp));
  }
  const remember = session.get(REMEMBER_KEY) === '1';
  const setCookie = await sessionStorage.commitSession(session, {
    maxAge:
      remember && renewedExp != null
        ? Math.max(0, renewedExp - Math.floor(Date.now() / 1000))
        : undefined,
  });
  return { renewed: true, setCookie };
}

/** Renew once the access token has at most this much time left. */
export async function logout(request: Request) {
  const session = await getSessionFromRequest(request);
  const token = session.get(JWT_TOKEN_KEY);

  if (token) {
    const backendUrl =
      typeof process !== 'undefined' ? process.env.SPRING_BOOT_URL || 'http://127.0.0.1:6443' : '';
    if (backendUrl) {
      try {
        // Bound the revocation call: a dead/hung backend must not stall the
        // redirect — local session clearing below is what actually logs out.
        const revoked = await internalRequest('delete', '/api/user/sessions/current', {
          request,
          options: { token, timeout: 3_000, apiConfig: { baseUrl: backendUrl } },
        });
        if (!ResultHelper.isSuccess(revoked)) {
          console.warn('Backend logout revocation did not succeed:', revoked.code);
        }
      } catch (error) {
        console.warn('Failed to revoke backend session during logout', error);
      }
    }
  }

  // 清除所有token相关信息
  session.unset(JWT_TOKEN_KEY);
  session.unset(REFRESH_TOKEN_KEY);
  session.unset(TOKEN_EXPIRY_KEY);
  session.unset(REMEMBER_KEY);
  clearImpersonationSession(session);

  return redirect('/login', {
    headers: {
      'Set-Cookie': await sessionStorage.destroySession(session),
    },
  });
}

// 从session中获取JWT token - 改为导出函数  run in server side
// Share only the immutable token read. Mutable sessions, impersonation and
// renewal must retain independent snapshots even within a single request.
const requestTokens = new WeakMap<Request, { cookie: string | null; token: Promise<string | null> }>();

export async function getTokenFromRequest(request: Request): Promise<string | null> {
  const cookie = request.headers.get('Cookie');
  const cached = requestTokens.get(request);
  if (cached && cached.cookie === cookie) return cached.token;
  const token = getSessionFromRequest(request).then((session) => session.get(JWT_TOKEN_KEY) || null);
  requestTokens.set(request, { cookie, token });
  try {
    return await token;
  } catch (error) {
    if (requestTokens.get(request)?.token === token) requestTokens.delete(request);
    throw error;
  }
}

/**
 * Require authentication — redirects to /login if no token present.
 * Use in loader/action functions that require an authenticated user.
 */
export async function requireAuth(request: Request): Promise<string> {
  const token = await getTokenFromRequest(request);
  if (!token) {
    const url = new URL(request.url);
    throw redirect(`/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`);
  }
  return token;
}

export async function getSessionFromRequest(request: Request) {
  const cookie = request.headers.get('Cookie');
  return sessionStorage.getSession(cookie);
}
