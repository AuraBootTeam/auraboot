/**
 * useSchemaLoader Hook
 * 用于加载和管理 Schema
 *
 * 使用统一的 API 端点：/api/pages/key/{pageKey}
 * - Model 相关页面：pageKey 格式为 "{modelCode}_{kind}"，如 "device_list"
 * - Model 无关页面：pageKey 为自定义标识，如 "dashboard_main"
 */

import { useState, useEffect, useCallback } from 'react';
import type { components } from '~/generated/internal-api/schema';
import { internalRequest } from '~/shared/services/http-client/internal-api';

export type InitialPage = components['schemas']['PageListInitialization'];
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import type { UnifiedSchema } from '~/framework/meta/schemas/types';
import {
  canonicalizePageSchemaDto,
  type PageSchemaDTO,
} from '~/framework/meta/utils/canonicalizePageDsl';

/**
 * In-memory schema cache with LRU eviction.
 * Avoids redundant API calls when navigating between pages and back.
 * Cache is per-session only (cleared on page refresh).
 */
const SCHEMA_CACHE_MAX = 50;
const SCHEMA_CACHE_TTL_MS = 5 * 60 * 1000;
const schemaCache = new Map<string, { schema: UnifiedSchema; timestamp: number }>();

function shouldUseSchemaCache(): boolean {
  return process.env.NODE_ENV === 'production';
}

function runtimeCacheKey(pageSchema: PageSchemaDTO): string {
  if (pageSchema.runtime?.cacheKey) {
    return pageSchema.runtime.cacheKey;
  }
  const sourceVersion = pageSchema.rowVersion ?? pageSchema.version ?? 'unknown';
  return `legacy-page-schema:${pageSchema.pid || pageSchema.pageKey}:${sourceVersion}`;
}

function getCachedSchema(cacheKey: string): UnifiedSchema | null {
  if (!shouldUseSchemaCache()) return null;

  const entry = schemaCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > SCHEMA_CACHE_TTL_MS) {
    schemaCache.delete(cacheKey);
    return null;
  }
  // Move to end (LRU)
  schemaCache.delete(cacheKey);
  schemaCache.set(cacheKey, entry);
  return entry.schema;
}

function setCachedSchema(cacheKey: string, schema: UnifiedSchema): void {
  if (!shouldUseSchemaCache()) return;

  // Evict oldest if at capacity
  if (schemaCache.size >= SCHEMA_CACHE_MAX) {
    const oldest = schemaCache.keys().next().value;
    if (oldest) schemaCache.delete(oldest);
  }
  schemaCache.set(cacheKey, { schema, timestamp: Date.now() });
}

function isTransientFetchError(error: Error): boolean {
  const message = error.message.toLowerCase();
  return (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    message.includes('network error: failed to fetch')
  );
}

export interface UseSchemaLoaderOptions {
  pageScope?: string;
  /** Stable, optional preparation of renderer code before publishing an authorized page. */
  prepareInitial?: (schema: UnifiedSchema, initial: InitialPage, signal?: AbortSignal) => Promise<void>;
  /**
   * 页面唯一标识
   * 可以直接传入 pageKey（如 "device_list", "dashboard_main"）
   * 或者传入 tableName，由 hook 自动拼接为 "{tableName}_{type}"
   */
  tableName?: string;
  pageKey?: string;
  type?: 'list' | 'form' | 'detail' | 'kanban';
  token?: string;
  /**
   * The page may legitimately have no DSL schema.
   *
   * The platform admin pages (/meta/models, /meta/fields) render through ListPageContent and
   * *may* be overridden by a DSL page, but ship without one. Loading it unconditionally meant
   * every visit fired a request for a pageKey that does not exist, got a 404, and logged
   * "Failed to load schema: Page not found: meta_models_admin" to the console — on a page that
   * was working perfectly. A console error on a healthy page is not free: it trains readers to
   * ignore console errors, and it makes every golden spec that asserts "zero console errors"
   * either fail or carry an allow-list.
   *
   * With `optional`, a missing schema resolves to `null` (the caller's fallback) instead of an
   * error. Anything else — 500, malformed DSL, network — still errors, as it should.
   */
  optional?: boolean;
}

export interface UseSchemaLoaderResult {
  initialPage?: InitialPage;
  schema: UnifiedSchema | null;
  loading: boolean;
  error: Error | null;
  reload: () => Promise<void>;
}

/**
 * Schema Loader Hook
 *
 * 使用方式：
 * 1. 直接传入 pageKey：useSchemaLoader({ pageKey: 'dashboard_main' })
 * 2. 传入 tableName + type：useSchemaLoader({ tableName: 'device', type: 'list' })
 *    将自动生成 pageKey = 'device_list'
 */
export function useSchemaLoader(options: UseSchemaLoaderOptions): UseSchemaLoaderResult {
  const [loadedPage, setLoadedPage] = useState<{
    scope: string;
    key: string;
    token?: string;
    data?: InitialPage;
  }>();
  const [schema, setSchema] = useState<UnifiedSchema | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  // Compute pageKey from options
  const computePageKey = useCallback((): string => {
    if (options.pageKey) {
      return options.pageKey;
    }
    if (options.tableName && options.type) {
      return `${options.tableName}_${options.type}`;
    }
    throw new Error('Either pageKey or (tableName + type) must be provided');
  }, [options.pageKey, options.tableName, options.type]);

  const { type, token, pageScope, optional, prepareInitial } = options;
  const loadSchema = useCallback(async (isStale: () => boolean = () => false, signal?: AbortSignal) => {
    try {
      setError(null);

      const pageKey = computePageKey();

      // Sentinel used by useDslForm to signal "consumer is not ready yet"
      // (enabled=false or empty pageKey). Clear any lingering state from a
      // previous fetch and stay idle instead of hitting /api/pages/key with
      // the sentinel — which would 404 and leave the error sticky across
      // the subsequent valid pageKey transition.
      if (pageKey === '__disabled__') {
        setSchema(null);
        setLoading(false);
        return;
      }

      // Runtime correctness requires revalidating the active release pointer on every
      // navigation. The immutable payload itself is cached by the server-owned release key.
      setLoading(true);

      let initial: InitialPage | undefined;
      let pageSchemaDTO: PageSchemaDTO | undefined;
      if (pageScope) {
        const result = await internalRequest('get', '/api/dynamic/{pageKey}/page-initial', {
          ...(type !== 'form' && typeof window !== 'undefined' && window.innerWidth >= 1024 && !window.location.search
            ? { query: { firstPage: true } }
            : {}),
          path: { pageKey },
          options: { token, signal },
        });
        if (isStale()) return;
        if (ResultHelper.isSuccess(result) && result.data?.page?.pageKey === pageKey) {
          initial = result.data;
          pageSchemaDTO = result.data.page as PageSchemaDTO;
        } else if (result.httpStatus === 401 || result.httpStatus === 403) {
          throw new Error(result.message || 'Page access denied');
        }
      }
      if (!pageSchemaDTO) {
        const result = await fetchResult<PageSchemaDTO>(`/api/pages/key/${pageKey}`, {
          method: 'get',
          token,
          signal,
        });
        if (isStale()) return;
        if (!ResultHelper.isSuccess(result)) {
          const message = result.message || 'Failed to load schema';
          if (optional && /page not found/i.test(message)) {
            setSchema(null);
            setLoading(false);
            return;
          }
          throw new Error(message);
        }
        if (!result.data) throw new Error(`No schema found for pageKey: ${pageKey}`);
        pageSchemaDTO = result.data;
      }

      const cacheKey = runtimeCacheKey(pageSchemaDTO);
      const cached = pageScope ? null : getCachedSchema(cacheKey);
      const merged = cached ?? canonicalizePageSchemaDto(pageSchemaDTO);

      // Dev-mode DSL validation
      if (process.env.NODE_ENV === 'development') {
        import('~/framework/meta/validation/DslValidator')
          .then(({ validateStructure }) => {
            const messages = validateStructure(merged);
            if (messages.length > 0) {
              console.warn(`[useSchemaLoader] DSL validation warnings for "${pageKey}":`, messages);
            }
          })
          .catch(() => {
            // Validation module not available — skip silently
          });
      }

      if (initial && prepareInitial) {
        await prepareInitial(merged, initial, signal);
        if (isStale()) return;
      }

      // Store in cache
      if (!cached && !pageScope) {
        setCachedSchema(cacheKey, merged);
      }
      setLoadedPage(
        pageScope
          ? {
              scope: pageScope,
              token,
              key: pageKey,
              data: initial,
            }
          : undefined,
      );
      setSchema(merged);
    } catch (err) {
      if (isStale()) {
        return;
      }
      const error = err instanceof Error ? err : new Error('Unknown error');
      setError(error);
      if (!isTransientFetchError(error)) {
        console.error('Failed to load schema:', error);
      }
    } finally {
      if (isStale()) {
        return;
      }
      setLoading(false);
    }
  }, [computePageKey, type, token, pageScope, optional, prepareInitial]);

  useEffect(() => {
    let cancelled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    loadSchema(() => cancelled, controller?.signal);
    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [loadSchema]);

  const current =
    !options.pageScope ||
    (loadedPage?.scope === options.pageScope &&
      loadedPage.token === options.token &&
      loadedPage.key === computePageKey());
  return {
    initialPage: current && options.pageScope ? loadedPage?.data : undefined,
    schema: current ? schema : null,
    loading: loading || (!current && !error && computePageKey() !== '__disabled__'),
    error,
    reload: loadSchema,
  };
}
