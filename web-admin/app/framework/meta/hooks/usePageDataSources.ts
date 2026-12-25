/**
 * usePageDataSources Hook
 * 页面级数据源管理，用于批量注册和管理多个数据源
 *
 * 使用场景：
 * - 列表页（管理筛选器、表格等多个数据源）
 * - 表单页（管理多个下拉框、级联选择等数据源）
 * - 详情页（管理多个关联数据源）
 *
 * 变更记录:
 * - 2025-12-03: 增加自动合并字段引用的 dataSources (修复 P0-2)
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { subscribeNamedQueryChanges } from '~/shared/services/namedQueryChanges';
import { DataSourceManager } from '~/framework/meta/runtime/data-pipeline/DataSourceManager';
import type { DataSourceConfig, UnifiedSchema } from '~/framework/meta/schemas/types';
import type { ExpressionContext } from '~/framework/meta/runtime/expression/context';
import { mergeDataSources } from '~/framework/meta/utils/extractDataSourcesFromSchema';

export interface DataSourceState {
  data: any;
  loading: boolean;
  error: Error | null;
  lastFetch: number | null;
}

export interface UsePageDataSourcesOptions {
  context: ExpressionContext;

  /**
   * 数据源配置 (两种方式二选一):
   * 1. 直接传入 dataSources 对象 (旧方式)
   * 2. 传入 schema，自动提取和合并字段引用的 dataSources (推荐)
   */
  dataSources?: Record<string, DataSourceConfig>;

  /**
   * 完整的 Schema 对象 (推荐方式)
   * 如果提供，会自动从字段中提取 dataSource 引用并合并到 schema.dataSources
   */
  schema?: UnifiedSchema | null;

  /**
   * DataSource ids to keep unregistered (never fetched). Used by detail pages
   * for ids referenced only by permission-hidden tabs; ids referenced by
   * nothing at all must not be listed here (page code may consume them).
   */
  excludeDataSourceIds?: Set<string>;
}

export interface UsePageDataSourcesResult {
  manager: DataSourceManager;
  getData: (id: string) => any;
  getState: (id: string) => DataSourceState | undefined;
  fetch: (id: string, params?: Record<string, any>) => Promise<any>;
  reload: (id: string | string[]) => Promise<void>;
  subscribe: (id: string, callback: (state: DataSourceState) => void) => () => void;
}

function createContextSignature(context: ExpressionContext): string {
  try {
    return JSON.stringify({
      locale: context.locale,
      form: context.form,
      record: (context as any).record,
      row: context.row,
      state: context.state,
      args: context.args,
      $page: (context as any).$page,
    });
  } catch {
    return String(Date.now());
  }
}

/**
 * Page-level DataSource Manager Hook
 *
 * @example
 * ```tsx
 * // 方式 1: 直接传入 dataSources (旧方式)
 * const { manager } = usePageDataSources({
 *   context: expressionContext,
 *   dataSources: {
 *     ds_types: { endpoint: '/api/types', adaptor: 'optionList' },
 *     ds_statuses: { endpoint: '/api/statuses', adaptor: 'optionList' },
 *   }
 * });
 *
 * // 方式 2: 传入 schema，自动提取 (推荐)
 * const { manager } = usePageDataSources({
 *   context: expressionContext,
 *   schema: schema, // 自动提取字段中引用的 dataSources
 * });
 * ```
 */
export function usePageDataSources(options: UsePageDataSourcesOptions): UsePageDataSourcesResult {
  const managerRef = useRef<DataSourceManager | null>(null);
  const [, forceUpdate] = useState({});
  const dataSourcesStringRef = useRef<string>('');
  const contextSignatureRef = useRef<string | null>(null);
  const dataSourceUnsubscribersRef = useRef<Array<() => void>>([]);

  // 初始化 DataSourceManager
  if (!managerRef.current) {
    managerRef.current = new DataSourceManager(options.context);
  }

  const manager = managerRef.current;
  manager.updateContext(options.context);
  if (options.context && !(options.context as any).__dataSourceManager) {
    (options.context as any).__dataSourceManager = manager;
  }
  const contextSignature = useMemo(
    () => createContextSignature(options.context),
    [options.context],
  );

  /**
   * 自动合并 dataSources
   *
   * 优先级:
   * 1. 如果提供了 schema，使用 mergeDataSources 自动提取和合并
   * 2. 否则使用直接传入的 dataSources
   */
  const mergedDataSources = useMemo(() => {
    const base = options.schema
      ? // 方式 2: 自动提取和合并 (推荐)
        mergeDataSources(options.schema)
      : options.dataSources;
    if (!base) return {};
    const exclude = options.excludeDataSourceIds;
    if (!exclude || exclude.size === 0) return base;
    const filtered: Record<string, DataSourceConfig> = {};
    let removed = false;
    for (const [id, config] of Object.entries(base)) {
      if (exclude.has(id)) {
        removed = true;
        continue;
      }
      filtered[id] = config;
    }
    // Return the original identity when nothing was excluded so consumers can
    // rely on reference equality to skip re-registration.
    return removed ? filtered : base;
  }, [options.schema, options.dataSources, options.excludeDataSourceIds]);

  // 当 dataSources 变化时,重新注册所有数据源
  // 使用 JSON.stringify 进行深度比较，避免对象引用变化导致重复注册
  useEffect(() => {
    if (!mergedDataSources || Object.keys(mergedDataSources).length === 0 || !manager) {
      return;
    }

    const dataSourcesString = JSON.stringify(mergedDataSources);
    const managerMatchesDataSources = Object.entries(mergedDataSources).every(([id, config]) => {
      const current = manager.getConfig(id);
      if (!current) return false;
      const expectedAutoFetch = config.pagination ? false : config.autoFetch ?? true;
      return current.autoFetch === expectedAutoFetch;
    });

    // 如果数据源内容没有变化，直接返回
    if (dataSourcesString === dataSourcesStringRef.current && managerMatchesDataSources) {
      return;
    }

    // 记录新的数据源字符串
    dataSourcesStringRef.current = dataSourcesString;

    // 清除旧的数据源
    dataSourceUnsubscribersRef.current.forEach((unsubscribe) => unsubscribe());
    dataSourceUnsubscribersRef.current = [];
    manager.clear();

    // 注册新的数据源
    Object.entries(mergedDataSources).forEach(([id, config]) => {
      manager.register(id, config);
      dataSourceUnsubscribersRef.current.push(
        manager.subscribe(id, () => {
          forceUpdate({});
        }),
      );
    });
    forceUpdate({});
  }, [mergedDataSources, manager]);

  useEffect(() => {
    const queries = Object.entries(mergedDataSources).filter(
      ([, config]) => config.type === 'namedQuery' && config.queryCode,
    );
    if (!queries.length) return;
    return subscribeNamedQueryChanges((codes) => {
      const ids = queries.filter(([, config]) => codes.has(config.queryCode!)).map(([id]) => id);
      if (ids.length) void manager.reload(ids).catch(() => undefined);
    });
  }, [manager, mergedDataSources]);

  useEffect(() => {
    if (!manager || !mergedDataSources || Object.keys(mergedDataSources).length === 0) {
      contextSignatureRef.current = contextSignature;
      return;
    }

    if (contextSignatureRef.current === null) {
      contextSignatureRef.current = contextSignature;
      return;
    }

    if (contextSignatureRef.current === contextSignature) {
      return;
    }

    contextSignatureRef.current = contextSignature;

    const reloadIds = Object.entries(mergedDataSources)
      .filter(([, config]) => !config.pagination && config.autoFetch !== false)
      .map(([id]) => id);

    if (reloadIds.length > 0) {
      void Promise.all(
        reloadIds.map((id) => manager.fetch(id, undefined, { contextRefresh: true })),
      );
    }
  }, [contextSignature, manager, mergedDataSources]);

  // 清理
  useEffect(() => {
    return () => {
      dataSourceUnsubscribersRef.current.forEach((unsubscribe) => unsubscribe());
      dataSourceUnsubscribersRef.current = [];
      dataSourcesStringRef.current = '';
      contextSignatureRef.current = null;
      manager.clear();
    };
  }, [manager]);

  const getData = useCallback(
    (id: string) => {
      return manager.getData(id);
    },
    [manager],
  );

  const getState = useCallback(
    (id: string) => {
      return manager.getState(id);
    },
    [manager],
  );

  const fetch = useCallback(
    async (id: string, params?: Record<string, any>) => {
      return await manager.fetch(id, params);
    },
    [manager],
  );

  const reload = useCallback(
    async (id: string | string[]) => {
      await manager.reload(id);
      forceUpdate({});
    },
    [manager],
  );

  const subscribe = useCallback(
    (id: string, callback: (state: DataSourceState) => void) => {
      return manager.subscribe(id, callback);
    },
    [manager],
  );

  return {
    manager,
    getData,
    getState,
    fetch,
    reload,
    subscribe,
  };
}
