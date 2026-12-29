/**
 * 用户信息服务
 *
 * 设计原则（企业级安全）：
 * 1. ❌ 不在前端解析JWT（安全风险）
 * 2. ✅ 所有用户信息从后端API获取（零信任原则）
 * 3. ✅ Token只用于身份验证，不用于获取信息
 * 4. ✅ 权限信息实时从API获取（避免过期）
 */

import { initializationParams, type PageInitialization } from './pageInitialization';
import type { MenuItem } from './menu';
import { createContext, type RouterContextProvider } from 'react-router';
import { ErrorCodes } from '~/shared/services/http-client/types';
import { ResultHelper, type User, type UserPermissions, type Preferences } from '~/utils/type';
import { getTokenFromRequest } from '~/shared/services/session';
import { fetchResult } from '~/shared/services/http-client';
import { SSR_LOADER_FETCH_TIMEOUT_MS } from '~/utils/fetchTimeout';

// A locale is only a candidate for validation. The authenticated server must
// confirm its exact bundle tag on every page request, including tenant switches.
type MessageBundle = { tag: string; messages: Record<string, string> };
const bundles = new Map<string, MessageBundle>();

function validatedMessages(locale: string, raw: unknown, tag?: string, prior?: MessageBundle) {
  if (raw == null && tag && prior?.tag === tag) return prior.messages;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const messages = raw as Record<string, string>;
  if (tag && typeof window === 'undefined' && Object.values(messages).every(v => typeof v === 'string')) {
    bundles.delete(locale);
    if (bundles.size >= 8) bundles.delete(bundles.keys().next().value!);
    bundles.set(locale, { tag, messages: Object.freeze(messages) });
  }
  return messages;
}

export class UserInfoUnavailableError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'UserInfoUnavailableError';
    this.code = code;
  }
}

function withoutBrowserJwt(user: User): User {
  const { jwt: _jwt, ...safeUser } = user;
  return safeUser as User;
}

/**
 * 从后端API获取用户完整信息（包括权限）
 *
 * 安全原则：
 * - 不在前端解析JWT
 * - 所有信息从后端权威来源获取
 * - Token只用于身份验证
 */
export async function fetchUserInfo(request: Request, includeMenus = false): Promise<{
  initial?: PageInitialization;
  menus?: MenuItem[];
  agentInstalled?: boolean;
  entitlementsDisabled?: boolean;
  user: User;
  permissions: UserPermissions;
  preferences: Preferences | null;
} | null> {
  const token = await getTokenFromRequest(request);

  if (!token) {
    return null;
  }

  try {
    type Identity = { user: User; permissions?: UserPermissions; preferences?: Preferences | null };
    type Navigation = {
      identity: Identity;
      menus: MenuItem[];
      agentInstalled?: boolean;
      entitlementsDisabled?: boolean;
    };
    const options = { token, timeout: SSR_LOADER_FETCH_TIMEOUT_MS, signal: request.signal };
    const endpoint = includeMenus ? '/api/menu/session' : '/api/auth/me';
    const params = includeMenus ? initializationParams(request) : null;
    type Bundle = Omit<PageInitialization, 'access'> & {
      navigation: Navigation;
      messageTag?: string;
      pagePath?: string;
      allowed?: boolean;
    };
    let initial: PageInitialization | undefined;
    const readNavigation = async () => {
      if (params) {
        const url = new URL(request.url);
        const prior = bundles.get(params.locale);
        const query = prior ? { ...params, messageTag: prior.tag } : params;
        const home = url.pathname === '/home' && url.searchParams.get('workspace') !== 'analysis'
          ? await fetchResult<{ shell: Bundle; messageTag?: string } & NonNullable<PageInitialization['home']>['widgets']
              & { dashboard?: NonNullable<PageInitialization['home']>['dashboard'] | null }>(
              '/api/menu/session/landing',
              { ...options, params: query }, request,
            )
          : null;
        // Older deployments may only provide the navigation endpoint.
        // Dashboard access is still checked independently in the route loader.
        const response = !home || home.httpStatus === 404 || home.httpStatus === 403
          ? await fetchResult<Bundle>('/api/menu/session/initial', { ...options, params: query }, request)
          : { ...home, data: home.data?.shell };
        if (response.httpStatus !== 404) {
          const data = response.data;
          if (ResultHelper.isSuccess(response) && data?.navigation) {
            const seed = home && ResultHelper.isSuccess(home) ? home.data : undefined;
            initial = {
              ...(seed?.dashboard && seed.shell === data ? { home: {
                dashboard: seed.dashboard,
                widgets: { engagements: seed.engagements, statistics: seed.statistics, preview: seed.preview },
              } } : {}),
              bootstrapStatus: typeof data.bootstrapStatus?.initialized === 'boolean' ? data.bootstrapStatus : undefined,
              accessPolicy: data.accessPolicy?.deploymentMode ? data.accessPolicy : undefined,
              spaces: Array.isArray(data.spaces) ? data.spaces : undefined,
              messages: validatedMessages(params.locale, data.messages, data.messageTag ?? seed?.messageTag, prior),
              pendingCount: typeof data.pendingCount === 'number' && Number.isSafeInteger(data.pendingCount)
                && data.pendingCount >= 0 ? data.pendingCount : undefined,
              access: data.pagePath && data.pagePath === params.pagePath && typeof data.allowed === 'boolean'
                ? { pagePath: data.pagePath, allowed: data.allowed } : undefined,
            };
          }
          return { ...response, data: data?.navigation };
        }
      }
      return fetchResult<Identity | Navigation>(endpoint, options, request);
    };
    const result = await readNavigation();
    // Rolling deployment: only a missing endpoint can use the old two reads.
    // Never retry denied, expired, malformed or unavailable responses as legacy.
    if (includeMenus && result.httpStatus === 404) return fetchUserInfo(request);
    if (!ResultHelper.isSuccess(result) || !result.data) {
      if (result.httpStatus === 401 || result.code === ErrorCodes.UNAUTHORIZED) return null;
      throw new UserInfoUnavailableError(
        result.code,
        result.message || result.desc || 'Unable to resolve the authenticated user',
      );
    }

    const navigation = 'identity' in result.data ? result.data : undefined;
    const identity = 'identity' in result.data ? result.data.identity : result.data;
    if (!identity?.user || (includeMenus && !Array.isArray(navigation?.menus))) {
      throw new UserInfoUnavailableError(ErrorCodes.NETWORK_ERROR, 'Invalid session response');
    }
    return {
      ...(initial ? { initial } : {}),
      user: withoutBrowserJwt(identity.user),
      permissions: identity.permissions || { roles: [], permissions: [] },
      preferences: identity.preferences || null,
      ...(includeMenus && navigation ? { menus: navigation.menus } : {}),
      ...(typeof navigation?.agentInstalled === 'boolean' ? { agentInstalled: navigation.agentInstalled } : {}),
      ...(navigation?.entitlementsDisabled === true ? { entitlementsDisabled: true } : {}),
    };
  } catch (error) {
    if (error instanceof UserInfoUnavailableError) {
      throw error;
    }
    console.error('Error fetching user info:', error);
    throw new UserInfoUnavailableError(
      ErrorCodes.NETWORK_ERROR,
      error instanceof Error ? error.message : 'Unable to resolve the authenticated user',
    );
  }
}

/**
 * 获取用户信息
 *
 * 策略：
 * - 始终从后端API获取（安全第一）
 * - 不解析JWT（零信任原则）
 */
const userInfoLoaderContext = createContext<ReturnType<typeof fetchUserInfo> | null>(null);

export async function getUserInfo(
  request: Request,
  loaderContext?: Readonly<RouterContextProvider>,
  includeMenus = false,
): Promise<{
  initial?: PageInitialization;
  menus?: MenuItem[];
  agentInstalled?: boolean;
  entitlementsDisabled?: boolean;
  user: User | null;
  permissions: UserPermissions | null;
  preferences: Preferences | null;
}> {
  // React Router may clone Request objects for parent/child loaders. Its per-request
  // RouterContext is the stable identity; it is never shared between HTTP requests.
  let pending = loaderContext?.get(userInfoLoaderContext);
  if (!pending) {
    pending = fetchUserInfo(request, includeMenus).catch((error) => {
      loaderContext?.set(userInfoLoaderContext, null);
      throw error;
    });
    loaderContext?.set(userInfoLoaderContext, pending);
  }
  const fullInfo = await pending;

  if (!fullInfo) {
    return { user: null, permissions: null, preferences: null };
  }

  return {
    ...(fullInfo.initial ? { initial: fullInfo.initial } : {}),
    user: fullInfo.user,
    permissions: fullInfo.permissions,
    preferences: fullInfo.preferences,
    ...(fullInfo.menus ? { menus: fullInfo.menus } : {}),
    ...(fullInfo.agentInstalled !== undefined ? { agentInstalled: fullInfo.agentInstalled } : {}),
    ...(fullInfo.entitlementsDisabled ? { entitlementsDisabled: true } : {}),
  };
}

/**
 * 检查用户是否有指定权限
 */
export function hasPermission(
  permissions: UserPermissions | undefined,
  permissionCode: string,
): boolean {
  if (!permissions) {
    return false;
  }

  if (permissions.permissionCodes?.includes('*') || permissions.permissionCodes?.includes(permissionCode)) {
    return true;
  }

  return permissions.permissions?.some((p) => p.code === '*' || p.code === permissionCode) ?? false;
}

/**
 * 检查用户是否有指定角色
 */
export function hasRole(permissions: UserPermissions | undefined, roleCode: string): boolean {
  if (!permissions) {
    return false;
  }

  return permissions.roles.some((r) => r.code === roleCode);
}

/**
 * 检查用户是否有任一权限
 */
export function hasAnyPermission(
  permissions: UserPermissions | undefined,
  permissionCodes: string[],
): boolean {
  return permissionCodes.some((code) => hasPermission(permissions, code));
}

/**
 * 检查用户是否有所有权限
 */
export function hasAllPermissions(
  permissions: UserPermissions | undefined,
  permissionCodes: string[],
): boolean {
  return permissionCodes.every((code) => hasPermission(permissions, code));
}
