/**
 * usePageRuntime Hook
 *
 * Creates a runtime environment from an already-loaded schema.
 * Used by PageContent components that receive schema from DynamicPageRenderer
 * (which handles schema loading separately).
 *
 * This is the "post-schema-load" part of useDynamicPageSetup:
 * - Expression context creation
 * - DataSourceManager initialization
 * - SchemaRuntime initialization
 * - i18n and navigation utilities
 */

import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useI18n } from '~/contexts/I18nContext';
import { useAuth } from '~/contexts/AuthContext';
import { useDataSync } from '~/framework/meta/hooks/useDataSync';
import { usePageDataSources } from '~/framework/meta/hooks/usePageDataSources';
import { useSchemaRuntime } from '~/framework/meta/hooks/useSchemaRuntime';
import { createExpressionContext } from '~/framework/meta/runtime/expression/context';
import { fetchResult } from '~/shared/services/http-client';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import type { DataSourceManager } from '~/framework/meta/runtime/data-pipeline/DataSourceManager';
import type { UnifiedSchema } from '~/framework/meta/schemas/types';
import { useContributionRegistry } from '~/framework/extensions/use-contribution';

export interface UsePageRuntimeOptions {
  /** Page-owned loader, separate from user-editable expression context. */
  loadData?: (params?: any) => Promise<void>;
  /** New records only subscribe once a matching source can be reloaded. */
  waitForSyncSource?: boolean;
  /** Auth token */
  token?: string;
  /** Additional expression context (e.g., filters, form data) */
  additionalContext?: Record<string, any>;
  /** Toast bridge for runtime actions */
  showToast?: (message: string, level?: 'success' | 'error' | 'info' | 'warning') => void;
  /** Disable SchemaRuntime (some pages may not need it) */
  disableRuntime?: boolean;
  /**
   * DataSource ids to keep unregistered (never fetched). Detail pages pass the
   * ids referenced only by permission-hidden tabs so inaccessible surfaces do
   * not fire their queries; backend RBAC answers are unchanged for direct use.
   */
  excludeDataSourceIds?: Set<string>;
}

export interface UsePageRuntimeResult {
  runtime: SchemaRuntime | null;
  dataSourceManager: DataSourceManager;
  t: (key: string) => string;
  locale: string;
  navigate: ReturnType<typeof useNavigate>;
}

export function decodeRouteContextFromSearch(search: string): Record<string, any> | null {
  const raw = new URLSearchParams(search).get('routeContext');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function buildRouteContextState(routeContext: Record<string, any>): Record<string, any> {
  const restoredState =
    routeContext.state &&
    typeof routeContext.state === 'object' &&
    !Array.isArray(routeContext.state)
      ? routeContext.state
      : {};
  return {
    ...restoredState,
    routeContext,
    routeContextSource: routeContext.source,
    routeContextDeviceCode: routeContext.deviceCode,
    routeContextAssetCode: routeContext.assetCode,
  };
}

/**
 * Create runtime environment from an already-loaded schema.
 *
 * @param schema - The loaded UnifiedSchema (null is handled gracefully)
 * @param options - Optional runtime configuration
 */
export function usePageRuntime(
  schema: UnifiedSchema | null,
  options?: UsePageRuntimeOptions,
): UsePageRuntimeResult {
  const { additionalContext = {}, disableRuntime = false, showToast, excludeDataSourceIds } =
    options || {};

  const navigate = useNavigate();
  const location = useLocation();
  const { t, locale } = useI18n();
  const contributionRegistry = useContributionRegistry();

  const routeContext = useMemo(
    () => decodeRouteContextFromSearch(location.search),
    [location.search],
  );

  const effectiveAdditionalContext = useMemo(() => {
    if (!routeContext) return additionalContext;
    return {
      ...additionalContext,
      state: {
        ...((additionalContext.state as Record<string, any> | undefined) || {}),
        ...buildRouteContextState(routeContext),
      },
      $page: {
        ...((additionalContext as any).$page || {}),
        routeContext,
      },
    };
  }, [additionalContext, routeContext]);

  // Build $page metadata from schema
  const pageMetadata = useMemo(
    () => ({
      kind: (schema as any)?.kind,
      modelCode: (schema as any)?.modelCode,
      pageKey: (schema as any)?.pageKey,
    }),
    [schema],
  );

  // Build expression context
  const { user: sessionUser, permissions: sessionPermissions } = useAuth();
  const runtimeUser = useMemo(
    () => ({
      id: sessionUser?.id ?? 'current-user',
      name: sessionUser?.name ?? 'Current User',
      email: sessionUser?.email ?? 'user@example.com',
      // Real role codes are intentionally not mirrored here: expression hasRole
      // checks must consult the session, not this display-shaped user object.
      roles: [] as string[],
      permissions: (sessionPermissions?.permissionCodes ?? []) as string[],
    }),
    [sessionUser, sessionPermissions],
  );
  const expressionContext = useMemo(() => {
    return createExpressionContext({
      locale,
      global: {
        locale,
        theme: 'light',
        user: runtimeUser,
        tenant: undefined,
        t,
      },
      t,
      fetchResult,
      ...effectiveAdditionalContext,
      $page: {
        ...pageMetadata,
        ...((effectiveAdditionalContext as any).$page || {}),
      },
    });
  }, [locale, t, pageMetadata, effectiveAdditionalContext, runtimeUser]);

  // Initialize DataSourceManager
  const { manager: dataSourceManager } = usePageDataSources({
    context: expressionContext,
    schema,
    excludeDataSourceIds,
  });

  // Initialize SchemaRuntime (conditional)
  const runtime = useSchemaRuntime(
    disableRuntime || !schema || !dataSourceManager
      ? { schema: null, dataSourceManager: dataSourceManager as any, navigate, locale, t }
      : {
          schema,
          dataSourceManager,
          navigate,
          showToast,
          locale,
          t,
          disableAutoFetch: false,
          skipDataSourceRegistration: true,
          initialContext: effectiveAdditionalContext,
          user: runtimeUser,
          loadData: options?.loadData,
          requestKeyIdentity: {
            tenantId: sessionUser?.tenantId,
            userId: sessionUser?.id,
            pageKey: (schema as any)?.pageKey,
            recordPid: (additionalContext as any).$page?.recordPid,
          },
        },
  );
  let contributedRuntime: SchemaRuntime | null = runtime;
  for (const hook of contributionRegistry.listPageRuntimeHooks('after-create')) {
    contributedRuntime =
      (hook.run({
        runtime: contributedRuntime,
        schema,
        additionalContext: effectiveAdditionalContext,
        dataSourceManager,
      }) as SchemaRuntime | null | undefined) ?? contributedRuntime;
  }

  // Real-time data sync: subscribe to model changes via SSE
  const modelCodes = useMemo(() => {
    const codes = new Set<string>();
    if (schema?.modelCode) codes.add(schema.modelCode);
    // Extract from sub-table blocks
    if (schema?.blocks) {
      for (const block of schema.blocks) {
        if ((block as any).childModel) codes.add((block as any).childModel);
        if ((block as any).modelCode) codes.add((block as any).modelCode);
      }
    }
    return codes;
  }, [schema]);

  useDataSync(dataSourceManager, modelCodes, options?.waitForSyncSource);

  return {
    runtime: disableRuntime ? null : contributedRuntime,
    dataSourceManager,
    t,
    locale,
    navigate,
  };
}
