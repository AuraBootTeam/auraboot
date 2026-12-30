import {
  buildPaginationRequestParams,
  validatePaginationRequest,
} from '../../schemas/paginationRequest';
/**
 * DataSource Manager - 数据源管理器
 * 支持 API、字典、静态数据源，以及依赖追踪和自动刷新
 */

import { completedCommandArray, completedCommandOptions } from './completed-command-array';
import { completedCommandObject } from './completed-command-object';
import { internalRequest } from '~/shared/services/http-client/internal-api';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import type { DataSourceConfig } from '~/framework/meta/schemas/types';
import type { ExpressionContext } from '~/framework/meta/runtime/expression/context';
import { bind, evaluate, expressionEvaluator } from '~/framework/meta/runtime/expression/evaluator';
import type { ScopedStateManager } from '~/framework/meta/runtime/state/scoped-state';

/**
 * 数据源状态
 */
interface DataSourceStatus {
  loading: boolean;
  error: boolean;
  /** Allow dependent blocks to hide prior sensitive results without exposing transport errors. */
  accessDenied?: true;
}

export interface DataSourceState {
  data: any;
  loading: boolean;
  error: Error | null;
  lastFetch: number | null;
  /** Effective requested page for opt-in mapped sources, including explicit refreshes. */
  requestedPage?: { pageNum: number; pageSize: number };
}

const DYNAMIC_LIST_CONTROL_PARAMS = new Set([
  'page',
  'pageNum',
  'current',
  'size',
  'pageSize',
  'sort',
  'sortField',
  'sortOrder',
  'orderBy',
  'keyword',
  'search',
  'filters',
]);

function normalizeApiParams(endpoint: string, params: Record<string, any>): Record<string, any> {
  if (!isDynamicListEndpoint(endpoint)) {
    return params;
  }

  const passthrough: Record<string, any> = {};
  const filters = existingFilters(params.filters);

  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') {
      return;
    }
    if (key === 'filters') {
      return;
    }
    if (DYNAMIC_LIST_CONTROL_PARAMS.has(key)) {
      passthrough[key] = value;
      return;
    }
    if (isLikelyDynamicFieldParam(key)) {
      filters.push({ fieldName: key, operator: 'EQ', value });
      return;
    }
    passthrough[key] = value;
  });

  if (filters.length > 0) {
    passthrough.filters = JSON.stringify(filters);
  }
  return passthrough;
}

function isDynamicListEndpoint(endpoint: string): boolean {
  return /\/api\/dynamic\/[^/]+\/list(?:$|\?)/.test(endpoint);
}

function isLikelyDynamicFieldParam(key: string): boolean {
  return key === 'pid' || key === 'id' || key.includes('_');
}

function existingFilters(
  value: unknown,
): Array<{ fieldName: string; operator: string; value: unknown }> {
  if (!value) {
    return [];
  }
  const removeBlankFilters = (
    filters: Array<{ fieldName: string; operator: string; value: unknown }>,
  ) =>
    filters.filter((filter) => {
      // Unary predicates do not have a right-hand operand.
      if (filter?.operator === 'IS_NULL' || filter?.operator === 'IS_NOT_NULL') return true;
      const filterValue = filter?.value;
      return !(
        filterValue === undefined ||
        filterValue === null ||
        filterValue === '' ||
        (Array.isArray(filterValue) && filterValue.length === 0)
      );
    });
  if (Array.isArray(value)) {
    return removeBlankFilters([...value] as Array<{
      fieldName: string;
      operator: string;
      value: unknown;
    }>);
  }
  if (typeof value !== 'string') {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? removeBlankFilters(parsed) : [];
  } catch {
    return [];
  }
}

const RESULT_ENVELOPE_KEYS = new Set(['code', 'desc', 'message', 'success', 'data', 'context']);

function unwrapApiResult(result: any): any {
  if (ResultHelper.isSuccess(result)) {
    return result.data;
  }

  if (result && typeof result === 'object') {
    const rawKeys = Object.keys(result).filter((key) => !RESULT_ENVELOPE_KEYS.has(key));
    const hasNoEnvelopeCode =
      result.code === undefined || result.code === null || result.code === '';
    if (hasNoEnvelopeCode && result.data == null && rawKeys.length > 0) {
      return rawKeys.reduce<Record<string, any>>((raw, key) => {
        raw[key] = result[key];
        return raw;
      }, {});
    }
  }

  const error = new Error(
    ResultHelper.getErrorDetail(result || {}) ??
      (result?.desc || result?.message || 'API request failed'),
  ) as Error & {
    status?: number;
    statusCode?: number;
    code?: string | number;
  };
  const numericStatus = Number(
    result?.httpStatus ?? result?.status ?? result?.statusCode ?? result?.code,
  );
  if (Number.isFinite(numericStatus) && numericStatus >= 100 && numericStatus <= 599) {
    error.status = numericStatus;
    error.statusCode = numericStatus;
  }
  if (result?.code !== undefined && result?.code !== null) {
    error.code = result.code;
  }
  throw error;
}

type DataSourceFetchPolicy = DataSourceConfig & {
  minFetchIntervalMs?: number;
  rateLimitBackoffMs?: number;
};

const reloadReads = Symbol('reloadReads');
type DataSourceFetchOptions = {
  [reloadReads]?: Map<string, Promise<unknown>>;
  force?: boolean;
  contextRefresh?: boolean;
  preservePage?: boolean;
};

function readNonNegativeNumber(value: unknown, fallback: number): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
}

function stableStringify(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

/**
 * 数据源管理器
 */
export class DataSourceManager {
  private dataSources = new Map<string, DataSourceConfig>();
  private dataSourceStates = new Map<string, DataSourceState>();
  private subscriptions = new Map<string, Set<(state: DataSourceState) => void>>();
  private contextSubscribers = new Set<() => void>();
  private baseContext: ExpressionContext;
  private contextGetter?: () => ExpressionContext;
  private stateManager?: ScopedStateManager;
  private scopeId?: string;
  private dependencySubscriptions = new Map<string, () => void>();
  /** Request version counter per data source for dedup — stale responses are discarded */
  private fetchVersions = new Map<string, number>();
  private projectionKeys = new Map<string, string>();
  // A batch belongs to this page and one synchronous mounting wave only.
  private dictionaryBatch?: { codes: Set<string>; result: Promise<Map<string, unknown>> };
  private queuedListReads = new Map<string, Promise<void>>();
  private batchReads = new Map<string, Promise<unknown>>();
  private inFlightFetches = new Map<string, Promise<any>>();
  private lastFetchStartedAt = new Map<string, number>();
  private rateLimitBackoffUntil = new Map<string, number>();
  private apiReadScopes = new Map<string, string>();
  /** DataSource ID → modelCode mapping for real-time data sync */
  private dataSourceModelCodes = new Map<string, string>();
  private modelListeners = new Set<(model: string) => void>();

  constructor(context: ExpressionContext) {
    this.baseContext = context;
    (this.baseContext as any).__dataSourceManager = this;
  }

  updateContext(context: ExpressionContext): void {
    this.baseContext = context;
    (this.baseContext as any).__dataSourceManager = this;
  }

  private readRows(data: any): any[] {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.records)) return data.records;
    if (Array.isArray(data?.list)) return data.list;
    if (Array.isArray(data?.items)) return data.items;
    return data ? [data] : [];
  }

  private buildDataSourceContext(context?: ExpressionContext): {
    data: Record<string, any>;
    dataSource: Record<string, any>;
    dataSources: Record<string, any>;
    dataSourceStatus: Record<string, DataSourceStatus>;
  } {
    const data: Record<string, any> = {};
    const raw: Record<string, any> = {};
    const status: Record<string, DataSourceStatus> = {};

    this.dataSourceStates.forEach((state, id) => {
      raw[id] = state.error ? null : state.data;
      const error = state.error as (Error & {
        status?: number;
        statusCode?: number;
        response?: { status?: number };
      }) | null;
      const code = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
      status[id] = { loading: state.loading, error: Boolean(error) };
      if (code === 401 || code === 403) status[id].accessDenied = true;
      data[id] = this.readRows(raw[id])[0];
    });

    if (context) {
      const candidate = {
        ...context,
        data: { ...(context as any).data, ...data },
        dataSource: { ...(context as any).dataSource, ...raw },
        dataSources: { ...(context as any).dataSources, ...raw },
      } as ExpressionContext;
      // Mask a changed read scope immediately, even before its dependency fetch starts.
      // Repeat only while invalidating, so dependents cannot retain an upstream record.
      let changed: boolean;
      do {
        changed = false;
        this.dataSources.forEach((config, id) => {
          if (config.type !== 'api' || !this.apiReadScopes.has(id) || raw[id] == null) return;
          const request = this.buildApiRequest(config, undefined, candidate);
          if (this.apiReadScopes.get(id) !== this.buildApiReadScope(config, request)) {
            raw[id] = null;
            data[id] = undefined;
            (candidate as any).data[id] = undefined;
            (candidate as any).dataSource[id] = null;
            (candidate as any).dataSources[id] = null;
            changed = true;
          }
        });
      } while (changed);
    }
    return { data, dataSource: raw, dataSources: raw, dataSourceStatus: status };
  }

  /** Share scoped source aliases with page bindings and command inputs. */
  getBindingContext(context: ExpressionContext): ExpressionContext {
    return this.withDataSourceContext(context);
  }

  private withDataSourceContext(context: ExpressionContext): ExpressionContext {
    const dataSourceContext = this.buildDataSourceContext(context);

    const ctx = {
      ...context,
      dataSourceStatus: dataSourceContext.dataSourceStatus,
      data: {
        ...((context as any).data || {}),
        ...dataSourceContext.data,
      },
      dataSource: {
        ...((context as any).dataSource || {}),
        ...dataSourceContext.dataSource,
      },
      dataSources: {
        ...((context as any).dataSources || {}),
        ...dataSourceContext.dataSources,
      },
    } as ExpressionContext;
    (ctx as any).__dataSourceManager = this;
    return ctx;
  }

  /**
   * 绑定 ScopedStateManager,用于依赖追踪和上下文刷新
   */
  bindStateManager(stateManager: ScopedStateManager, scopeId: string) {
    const scopeChanged = Boolean(this.stateManager && !this.isBoundTo(stateManager, scopeId));
    if (scopeChanged) {
      this.dataSourceStates.forEach((state, id) => {
        this.fetchVersions.set(id, (this.fetchVersions.get(id) ?? 0) + 1);
        this.dataSourceStates.set(id, { ...state, data: null, error: null, loading: false });
      });
      this.apiReadScopes.clear();
      this.projectionKeys.clear();
      this.dictionaryBatch = undefined;
      this.batchReads.clear();
      this.queuedListReads.clear();
      this.inFlightFetches.clear();
      this.lastFetchStartedAt.clear();
    }
    this.stateManager = stateManager;
    this.scopeId = scopeId;
    this.contextGetter = () => {
      const scopedContext = stateManager.getContext(scopeId);
      const ctx = {
        ...this.baseContext,
        ...scopedContext,
        state: {
          ...((this.baseContext as any).state || {}),
          ...(scopedContext.state || {}),
        },
        form: {
          ...((this.baseContext as any).form || {}),
          ...(scopedContext.form || {}),
        },
        record: Object.hasOwn(scopedContext, 'record')
          ? (scopedContext as any).record
          : (this.baseContext as any).record,
        row: scopedContext.row ?? (this.baseContext as any).row,
        $page: {
          ...((this.baseContext as any).$page || {}),
          ...((scopedContext as any).$page || {}),
        },
      } as ExpressionContext;
      return this.getBindingContext(ctx);
    };

    this.dataSources.forEach((config, id) => {
      if (!config.dependOn || config.dependOn.length === 0) return;
      this.cleanupDependency(id);
      this.registerDependencies(id, config);
    });
    // Rebinding invalidates requests owned by the previous scope. Page hooks
    // can retain registration across a runtime reconnect, so start the new
    // owner's declared reads after its context and dependencies are bound.
    if (scopeChanged) {
      this.dataSources.forEach((config, id) => {
        if (config.autoFetch || Boolean(config.dependOn?.length))
          this.scheduleAutoFetch(id, config);
      });
    }
  }

  private scheduleAutoFetch(id: string, config: DataSourceConfig): void {
    // Mount effects can register, dispose and reconnect before this turn ends.
    // Read only from the surviving registration and its final bound context;
    // simultaneous requests then share the existing in-flight read.
    queueMicrotask(() => {
      if (this.dataSources.get(id) === config) void this.fetch(id);
    });
  }

  isBoundTo(stateManager: ScopedStateManager, scopeId: string): boolean {
    return this.stateManager === stateManager && this.scopeId === scopeId;
  }

  /** The same named-source aliases used by fetch parameters, scoped to their runtime owner. */
  getRuntimeContext(
    context: ExpressionContext,
    stateManager: ScopedStateManager,
    scopeId: string,
  ): ExpressionContext {
    if (!this.isBoundTo(stateManager, scopeId))
      throw new Error('Data source context belongs to another runtime scope');
    return this.withDataSourceContext(context);
  }

  subscribeContext(listener: () => void): () => void {
    this.contextSubscribers.add(listener);
    return () => {
      this.contextSubscribers.delete(listener);
    };
  }

  private getContext(): ExpressionContext {
    return this.contextGetter ? this.contextGetter() : this.getBindingContext(this.baseContext);
  }

  /**
   * 注册数据源
   */
  register(id: string, config: DataSourceConfig): void {
    if (config.paginationRequest !== undefined) {
      validatePaginationRequest(config.paginationRequest);
      if (config.type && config.type !== 'api')
        throw new Error('paginationRequest requires an API source');
    }
    if ((!config.type || config.type === 'api') && config.body !== undefined)
      throw new Error('Data source body is unsupported; use explicit params');
    this.cleanupDependency(id);
    this.projectionKeys.delete(id);
    this.apiReadScopes.delete(id);

    // 智能提取参数: 如果 config 中没有 params,从 ID 中提取
    // 例如: ds_storeTypes → { datasourceId: 'ds_storeTypes' }
    let defaultParams: Record<string, any> = {};
    if (config.type !== 'namedQuery' && !config.params && !config.body) {
      defaultParams = { datasourceId: id };
    }

    // 智能判断是否应该 autoFetch
    // 如果是分页数据源（pagination: true），强制禁用 autoFetch
    // 因为分页数据必须由组件控制加载（需要传入 page, size 参数）
    let shouldAutoFetch = true; // 默认自动加载
    if (config.pagination) {
      // 分页数据源强制不自动加载，无论 DSL 中如何配置
      shouldAutoFetch = false;
    } else if (config.autoFetch !== undefined) {
      // 非分页数据源，尊重配置
      shouldAutoFetch = config.autoFetch;
    }

    // Apply defaults and handle dict-to-API conversion
    const configWithDefaults: DataSourceConfig = {
      type: 'api',
      method: 'get',
      adaptor: 'optionList',
      valueField: 'value',
      labelField: 'name',
      endpoint: '/api/datasource/list',
      ...config, // 先展开用户配置
      params: config.params || defaultParams,
      autoFetch: shouldAutoFetch, // 最后设置 autoFetch，覆盖用户配置（针对分页数据源）
      dependOn: config.dependOn,
      id,
    };

    this.queuedListReads.delete(id);
    this.dataSources.set(id, configWithDefaults);

    // 初始化状态
    const initialState = {
      data: null,
      loading: false,
      error: null,
      lastFetch: null,
    };
    this.dataSourceStates.set(id, initialState);

    // Declared dependencies require an initial read even when pagination
    // disables autoFetch. Defer it until the surviving mount owns the scope;
    // fetch still blocks missing parent paths before making any request.
    if (configWithDefaults.autoFetch || Boolean(configWithDefaults.dependOn?.length)) {
      this.scheduleAutoFetch(id, configWithDefaults);
    }

    this.registerDependencies(id, configWithDefaults);
  }

  /**
   * 检查数据源是否已注册
   */
  has(id: string): boolean {
    return this.dataSources.has(id);
  }

  /**
   * 获取数据源配置
   */
  getConfig(id: string): DataSourceConfig | undefined {
    return this.dataSources.get(id);
  }

  /**
   * 获取数据源状态
   */
  getState(id: string): DataSourceState | undefined {
    return this.dataSourceStates.get(id);
  }

  /**
   * 获取数据源数据
   */
  getData(id: string): any {
    return this.dataSourceStates.get(id)?.data;
  }

  /**
   * 设置数据源数据
   */
  setData(id: string, data: any): void {
    let state = this.dataSourceStates.get(id);

    if (!state) {
      // Auto-initialize state if not found (defensive programming)
      state = {
        data: null,
        loading: false,
        error: null,
        lastFetch: null,
      };
      this.dataSourceStates.set(id, state);
    }

    const newState = {
      ...state,
      data,
      loading: false,
      error: null,
      lastFetch: Date.now(),
    };

    this.dataSourceStates.set(id, newState);
    this.notifySubscribers(id, newState);
    void this.notifyDataSourceChanged(id);
  }

  /**
   * 设置数据源错误
   */
  setError(id: string, error: Error): void {
    const state = this.dataSourceStates.get(id);
    if (!state) return;

    const newState = {
      ...state,
      loading: false,
      error,
    };

    this.dataSourceStates.set(id, newState);
    this.notifySubscribers(id, newState);
  }

  /**
   * 设置加载状态
   */
  setLoading(id: string, loading: boolean): void {
    const state = this.dataSourceStates.get(id);
    if (!state) return;

    const newState = {
      ...state,
      loading,
    };

    this.dataSourceStates.set(id, newState);
    this.notifySubscribers(id, newState);
  }

  private clearSkippedDataSource(id: string): void {
    this.projectionKeys.delete(id);
    const state = this.dataSourceStates.get(id);
    if (!state) return;

    const newState = {
      ...state,
      data: null,
      loading: false,
      error: null,
    };

    this.dataSourceStates.set(id, newState);
    this.notifySubscribers(id, newState);
  }

  private keepExistingData(id: string): any {
    const state = this.dataSourceStates.get(id);
    if (!state) return null;

    const newState = {
      ...state,
      loading: false,
      error: state.error,
    };

    this.dataSourceStates.set(id, newState);
    this.notifySubscribers(id, newState);
    return state.data ?? null;
  }

  private buildFetchKey(
    id: string,
    config: DataSourceConfig,
    extraParams?: Record<string, any>,
    apiRequest?: { endpoint: string; params: Record<string, any> },
  ): string {
    const configuredParams = apiRequest ? undefined : this.evaluateConfiguredParams(config.params);
    const mergedParams =
      apiRequest?.params ??
      buildPaginationRequestParams(configuredParams, extraParams, config.paginationRequest);
    const endpoint =
      apiRequest?.endpoint ??
      (config.endpoint && typeof config.endpoint === 'string'
        ? expressionEvaluator.evaluateTemplate(config.endpoint, this.getContext())
        : undefined);

    return `${id}::${stableStringify({
      type: config.type,
      endpoint,
      queryCode: config.queryCode,
      format: config.format,
      method: config.method,
      params: mergedParams,
    })}`;
  }

  private shouldSkipForRateLimitBackoff(id: string): boolean {
    const backoffUntil = this.rateLimitBackoffUntil.get(id) ?? 0;
    return backoffUntil > Date.now();
  }

  private shouldSkipForMinInterval(
    fetchKey: string,
    config: DataSourceConfig,
    id: string,
  ): boolean {
    const policy = config as DataSourceFetchPolicy;
    const minFetchIntervalMs = readNonNegativeNumber(policy.minFetchIntervalMs, 0);
    if (minFetchIntervalMs <= 0) return false;
    const state = this.dataSourceStates.get(id);
    if (state?.data === undefined || state.data === null) return false;
    const lastStartedAt = this.lastFetchStartedAt.get(fetchKey) ?? 0;
    return Date.now() - lastStartedAt < minFetchIntervalMs;
  }

  private isRateLimitError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error || '');
    return /rate limit exceeded|too many requests|限流|请求过于频繁/i.test(message);
  }

  private applyRateLimitBackoff(id: string, config: DataSourceConfig): void {
    const policy = config as DataSourceFetchPolicy;
    const backoffMs = readNonNegativeNumber(policy.rateLimitBackoffMs, 30_000);
    if (backoffMs > 0) {
      this.rateLimitBackoffUntil.set(id, Date.now() + backoffMs);
    }
  }

  private cleanupFetchBookkeeping(id: string): void {
    const prefix = `${id}::`;
    this.fetchVersions.delete(id);
    this.rateLimitBackoffUntil.delete(id);
    for (const key of this.inFlightFetches.keys()) {
      if (key.startsWith(prefix)) this.inFlightFetches.delete(key);
    }
    for (const key of this.lastFetchStartedAt.keys()) {
      if (key.startsWith(prefix)) this.lastFetchStartedAt.delete(key);
    }
  }

  /**
   * 获取数据 (with request dedup — stale responses are discarded)
   */
  async fetch(
    id: string,
    extraParams?: Record<string, any>,
    options?: DataSourceFetchOptions,
  ): Promise<any> {
    const config = this.dataSources.get(id);
    if (!config) {
      return null;
    }

    if (this.hasMissingDependencyParent(config)) {
      this.clearSkippedDataSource(id);
      return null;
    }

    let apiRequest =
      config.type === 'api' ? this.buildApiRequest(config, extraParams) : undefined;
    // Resume the current page only while the evaluated parent and filters still match.
    const page = options?.preservePage && this.dataSourceStates.get(id)?.requestedPage;
    if (
      page && apiRequest && config.paginationRequest && !extraParams &&
      this.apiReadScopes.get(id) === this.buildApiReadScope(config, apiRequest)
    ) {
      apiRequest = this.buildApiRequest(config, page);
    }
    const scopedQuery = config.type === 'namedQuery' && config.coalesceStateReads === true;
    const key = this.buildFetchKey(id, config, extraParams, apiRequest);
    const fetchKey = scopedQuery ? key + '::' + this.getContext().locale : key;
    if (scopedQuery && this.projectionKeys.get(id) !== fetchKey) {
      // A previous filter must not supply rows during a new read, failure or backoff.
      this.fetchVersions.set(id, (this.fetchVersions.get(id) ?? 0) + 1);
      this.projectionKeys.delete(id);
      this.inFlightFetches.delete(fetchKey);
      if (this.getData(id) != null) this.setData(id, null);
    }
    // Never display or reuse a previous parent's rows while reading a new command target.
    if (apiRequest) {
      const parent = this.buildApiReadScope(config, apiRequest);
      const previous = this.apiReadScopes.get(id);
      if (previous !== undefined && previous !== parent) {
        this.setData(id, null);
        this.fetchVersions.set(id, (this.fetchVersions.get(id) ?? 0) + 1);
        // Retain backend backoff, but do not let a previous parent/page's soft cache return other rows.
        for (const key of this.inFlightFetches.keys()) {
          if (key.startsWith(`${id}::`)) this.inFlightFetches.delete(key);
        }
        for (const key of this.lastFetchStartedAt.keys()) {
          if (key.startsWith(`${id}::`)) this.lastFetchStartedAt.delete(key);
        }
      }
      this.apiReadScopes.set(id, parent);
    }
    const projection =
      scopedQuery ||
      (config.shareReadBatch === true &&
        config.method === 'post' &&
        config.adaptor === 'commandArray' &&
        apiRequest?.params.operationType === 'EXECUTE');
    // Hydration can change the record without changing the evaluated command.
    // Only a context-driven refresh may reuse this projection. Explicit reloads stay fresh.
    if (
      projection &&
      options?.contextRefresh &&
      !options.force &&
      this.projectionKeys.get(id) === fetchKey
    ) {
      const previous = this.dataSourceStates.get(id);
      if (previous && !previous.error && previous.data != null) return previous.data;
    }
    const force = options?.force === true || (options?.contextRefresh === true && !projection);
    const inFlightFetch = force ? undefined : this.inFlightFetches.get(fetchKey);
    if (inFlightFetch) {
      return inFlightFetch;
    }

    // Rate-limit backoff is a HARD backend-protection guard and must hold even
    // for forced reloads. A `force` reload (user refresh / dependOn cascade) is
    // allowed to bypass the soft min-interval throttle below, but never the
    // backoff — otherwise a data source that is rate-limited from its first
    // fetch (data stays null) gets reload()'d in a loop and hammers the backend
    // 60/min rate limit (quote price charts, prod incident).
    if (this.shouldSkipForRateLimitBackoff(id)) {
      const cachedData = this.dataSourceStates.get(id)?.data;
      if (cachedData !== undefined && cachedData !== null) {
        return this.keepExistingData(id);
      }
      return cachedData ?? null;
    }

    if (!force && this.shouldSkipForMinInterval(fetchKey, config, id)) {
      return this.keepExistingData(id);
    }

    // Increment request version only for a real request; coalesced callers share this promise.
    const version = (this.fetchVersions.get(id) ?? 0) + 1;
    this.fetchVersions.set(id, version);
    if (projection) this.projectionKeys.set(id, fetchKey);
    else this.projectionKeys.delete(id);
    this.lastFetchStartedAt.set(fetchKey, Date.now());
    const state = this.dataSourceStates.get(id);
    if (state && apiRequest?.requestedPage) {
      this.dataSourceStates.set(id, { ...state, requestedPage: apiRequest.requestedPage });
    }

    const request = (async () => {
      this.setLoading(id, true);

      try {
        let data: any;

        switch (config.type) {
          case 'api':
            data = await this.fetchApiDataSource(
              config, apiRequest!, projection, force, options?.[reloadReads],
            );
            break;
          case 'namedQuery':
            data = await this.fetchNamedQueryDataSource(config, extraParams);
            break;
          case 'static':
            data = config.data || [];
            break;
          default:
            throw new Error(`Unsupported data source type: ${config.type}`);
        }

        // Discard stale response if a newer request was issued
        if (this.fetchVersions.get(id) !== version) {
          return null;
        }

        this.setData(id, data);
        return data;
      } catch (error) {
        // Discard stale error if a newer request was issued
        if (this.fetchVersions.get(id) !== version) {
          return null;
        }

        if (this.isRateLimitError(error)) {
          this.applyRateLimitBackoff(id, config);
          if (scopedQuery) {
            this.setData(id, null);
            const message = this.getContext().locale?.startsWith('zh')
              ? '查询过于频繁，请稍等一分钟后重试。'
              : 'Too many requests. Wait one minute and retry.';
            this.setError(id, Object.assign(new Error(message), { status: 429 }));
            return null;
          }
          const cachedData = this.dataSourceStates.get(id)?.data;
          if (cachedData !== undefined && cachedData !== null) {
            return this.keepExistingData(id);
          }
          console.warn(`[DataSourceManager] Rate limited while fetching data source ${id}:`, error);
        } else {
          console.error(`[DataSourceManager] Failed to fetch data source ${id}:`, error);
        }
        this.setError(id, error as Error);
        return null;
      }
    })();

    this.inFlightFetches.set(fetchKey, request);
    request.finally(() => {
      if (this.inFlightFetches.get(fetchKey) === request) {
        this.inFlightFetches.delete(fetchKey);
      }
    });
    return request;
  }

  /**
   * 获取 API 数据源
   */
  private buildApiReadScope(
    config: DataSourceConfig,
    request: { endpoint: string; params: Record<string, any>; scopeParams?: Record<string, any> },
  ): string {
    const params = { ...(request.scopeParams ?? request.params) };
    const paths = config.paginationRequest
      ? [config.paginationRequest.pageNumPath, config.paginationRequest.pageSizePath]
      : [['pageNum'], ['pageSize']];
    for (const path of paths) {
      let target = params;
      for (const key of path.slice(0, -1)) {
        target[key] = { ...target[key] };
        target = target[key];
      }
      delete target[path[path.length - 1]];
    }
    return stableStringify({ endpoint: request.endpoint, params });
  }

  private buildApiRequest(
    config: DataSourceConfig,
    extraParams?: Record<string, any>,
    context?: ExpressionContext,
  ) {
    if (!config.endpoint) throw new Error('API endpoint is required');
    const configuredParams = this.evaluateConfiguredParams(config.params, context);
    const params = buildPaginationRequestParams(
      configuredParams,
      extraParams,
      config.paginationRequest,
    );
    // Caller query extras belong to this read intent; only changed runtime bindings invalidate it.
    const scopeParams = {
      ...(configuredParams &&
      typeof configuredParams === 'object' &&
      !Array.isArray(configuredParams)
        ? configuredParams
        : {}),
      ...(Object.hasOwn(params, 'targetRecordPid')
        ? { targetRecordPid: params.targetRecordPid }
        : {}),
    };
    const endpoint = expressionEvaluator.evaluateTemplate(
      config.endpoint,
      context ?? this.getContext(),
    );
    const readPath = (path: string[]) => path.reduce<any>((value, key) => value[key], params);
    const requestedPage = config.paginationRequest
      ? {
          pageNum: readPath(config.paginationRequest.pageNumPath),
          pageSize: readPath(config.paginationRequest.pageSizePath),
        }
      : undefined;
    return { endpoint, params: normalizeApiParams(endpoint, params), requestedPage, scopeParams };
  }

  private async readDictionary(code: string, fallback: () => Promise<unknown>) {
    if (!this.dictionaryBatch) {
      const codes = new Set<string>();
      const result = Promise.resolve().then(async () => {
        if (this.dictionaryBatch?.codes === codes) this.dictionaryBatch = undefined;
        const entries = new Map<string, unknown>();
        if (codes.size < 2) return entries;
        try {
          const response = await internalRequest('post', '/api/meta/dict/data/batch', {
            body: Array.from(codes, (key) => ({ code: key, versionStrategy: 'latest' })),
          });
          if (response.code === '0') {
            for (const entry of response.data ?? []) {
              if (entry.code && entry.success !== false && Array.isArray(entry.items)) {
                entries.set(entry.code, entry);
              }
            }
          }
        } catch {
          // Preserve individual request errors and retry only missing codes.
        }
        return entries;
      });
      this.dictionaryBatch = { codes, result };
    }
    this.dictionaryBatch.codes.add(code);
    const entries = await this.dictionaryBatch.result;
    return entries.get(code) ?? unwrapApiResult(await fallback());
  }

  private async fetchApiDataSource(
    config: DataSourceConfig,
    request: { endpoint: string; params: Record<string, any> },
    projection: boolean,
    force: boolean,
    reloadBatch?: Map<string, Promise<unknown>>,
  ): Promise<any> {
    const load = () =>
      fetchResult(request.endpoint, {
        method: config.method,
        params: request.params,
      });
    if (!projection) {
      if (!force && config.method === 'get' && config.adaptor === 'dictData' &&
          Object.keys(request.params).every((key) => key === 'datasourceId')) {
        const code = /^\/api\/meta\/dict\/by-code\/([a-zA-Z0-9_-]+)\/data$/.exec(request.endpoint)?.[1];
        if (code) return this.adaptData(await this.readDictionary(code, load), config);
      }
      return this.adaptData(unwrapApiResult(await load()), config);
    }

    // Never reuse across page instances, refreshes, or a later microtask.
    const key = JSON.stringify([request.endpoint, request.params]);
    if (force) {
      this.batchReads.delete(key);
      // Explicit refresh never reuses an older read. Only projections in this reload share it.
      const fresh = reloadBatch?.get(key) ?? load();
      reloadBatch?.set(key, fresh);
      return this.adaptData(unwrapApiResult(await fresh), config);
    }
    let pending = this.batchReads.get(key);
    if (!pending) {
      pending = load();
      this.batchReads.set(key, pending);
      queueMicrotask(() => {
        if (this.batchReads.get(key) === pending) this.batchReads.delete(key);
      });
    }
    return this.adaptData(unwrapApiResult(await pending), config);
  }

  /**
   * Fetch options from a NamedQuery data source.
   * Uses the nq:{queryCode} format via /api/datasource/list endpoint.
   */
  private async fetchNamedQueryDataSource(
    config: DataSourceConfig,
    extraParams?: Record<string, any>,
  ): Promise<any> {
    if (!config.queryCode) {
      throw new Error('queryCode is required for namedQuery data source');
    }

    const configuredParams = this.evaluateConfiguredParams(config.params);
    const params: Record<string, any> = {
      ...(configuredParams && typeof configuredParams === 'object' ? configuredParams : {}),
      datasourceId: `nq:${config.queryCode}`,
      valueField: config.valueField || 'id',
      labelField: config.labelField || 'name',
      ...(config.searchField ? { searchField: config.searchField } : {}),
      ...(config.maxItems ? { maxItems: String(config.maxItems) } : {}),
      // format: 'records' asks the backend for raw query rows (multi-column aggregate rows)
      // instead of the default {key,value,label} option format — required for metric-strip / KPI
      // data sources that read raw columns (e.g. total_devices) via valueField.
      ...(config.format ? { format: config.format } : {}),
      ...extraParams,
    };

    const result = await fetchResult('/api/datasource/list', {
      method: 'get',
      params,
    });

    if (!ResultHelper.isSuccess(result)) {
      if (
        config.coalesceStateReads &&
        (Number(result.code) === 429 || this.isRateLimitError(result.context))
      ) {
        throw new Error('Too many requests');
      }
      throw new Error(result.desc || result.message || 'NamedQuery data source request failed');
    }

    return this.adaptData(result.data, config);
  }

  private evaluateConfiguredParams(
    paramsConfig: DataSourceConfig['params'],
    context?: ExpressionContext,
  ): any {
    if (typeof paramsConfig === 'string') {
      const bindResult = bind(paramsConfig, context ?? this.getContext());
      // 如果是绑定结果（包含 path 属性），使用 value；否则使用整个结果
      return bindResult && typeof bindResult === 'object' && 'path' in bindResult
        ? bindResult.value
        : bindResult;
    }
    if (paramsConfig && typeof paramsConfig === 'object' && !Array.isArray(paramsConfig)) {
      return expressionEvaluator.evaluateObject(paramsConfig, context ?? this.getContext());
    }
    return paramsConfig;
  }

  /**
   * 适配数据格式
   */
  private adaptData(data: any, config: DataSourceConfig): any {
    if (!config.adaptor) {
      return data;
    }

    switch (config.adaptor) {
      case 'raw':
        return data;
      case 'commandObject':
        return completedCommandObject(data, config);
      case 'commandArray':
        return completedCommandArray(data, config);
      case 'commandOptions':
        return completedCommandOptions(data, config);
      case 'commandTable': {
        // Command execution has one additional envelope after ResultData.
        // A failed or incomplete command must never become an empty table.
        const page = data?.data;
        if (
          data?.phaseReached !== 'completed' ||
          !page ||
          !Array.isArray(page.records) ||
          !Number.isSafeInteger(page.total) ||
          page.total < 0 ||
          !Number.isSafeInteger(page.current) ||
          page.current < 1 ||
          !Number.isSafeInteger(page.size) ||
          page.size < 1 ||
          page.records.length > page.size ||
          page.records.length > page.total ||
          page.records.some((row: unknown) => !row || typeof row !== 'object' || Array.isArray(row))
        ) {
          throw new Error('Invalid completed command table response');
        }
        return {
          records: page.records,
          total: page.total,
          current: page.current,
          pageSize: page.size,
        };
      }
      case 'optionList':
        // 转换为 { value, label } 格式
        if (Array.isArray(data)) {
          return data.map((item) => ({
            value: config.valueField ? item[config.valueField] : item.value,
            label: config.labelField ? item[config.labelField] : item.label,
          }));
        }
        if (data && typeof data === 'object') {
          const source = Array.isArray((data as any).data)
            ? (data as any).data
            : Array.isArray((data as any).records)
              ? (data as any).records
              : Array.isArray((data as any).list)
                ? (data as any).list
                : Array.isArray((data as any).items)
                  ? (data as any).items
                  : [];
          if (source.length > 0) {
            return source.map((item: any) => ({
              value: config.valueField ? item[config.valueField] : item.value,
              label: config.labelField ? item[config.labelField] : item.label,
            }));
          }
        }
        break;

      case 'dictData':
        // 字典数据适配器
        // 输入: { code, items: [{value, label, ...}] } 或直接是数组
        // 输出: [{value, label}]
        if (data && data.items && Array.isArray(data.items)) {
          return data.items.map((item: any) => ({
            value: item.value,
            label: item.label,
          }));
        }
        if (Array.isArray(data)) {
          return data.map((item) => ({
            value: item.value,
            label: item.label,
          }));
        }
        break;

      case 'table':
        // TODO(DESIGNER-001): swap for BlockRegistry.get('table')?.normalizeData
        // once the adaptor key is reconciled with blockType (this switch keys
        // on config.adaptor, not block.blockType, so the migration needs an
        // adaptor → blockType bridge first).
        // Design: docs/plans/2026-04/2026-04-25-blockrenderer-runtime-registry-design.md
        // A custom REST endpoint may return ResultData whose `data` is a plain array (not a
        // paginated { records } object); treat that array as the rows so table columns bind.
        if (Array.isArray(data)) {
          return {
            records: data,
            total: data.length,
            current: 1,
            pageSize: data.length,
          };
        }
        if (data && typeof data === 'object') {
          return {
            records: data.records || data.list || [],
            total: data.total || 0,
            current: data.current || 1,
            pageSize: data.pageSize || 10,
          };
        }
        break;
    }

    return data;
  }

  /**
   * 重新加载数据源
   */
  async reload(id: string | string[], { preservePage = false } = {}): Promise<void> {
    const ids = Array.from(new Set(Array.isArray(id) ? id : [id]));

    const options = { force: true, preservePage, [reloadReads]: new Map<string, Promise<unknown>>() };
    await Promise.all(ids.map((dsId) => this.fetch(dsId, undefined, options)));
  }

  async notifyStateChanged(key: string): Promise<void> {
    const statePath = key.startsWith('state.') ? key : `state.${key}`;
    const ids: string[] = [];

    this.dataSources.forEach((config, id) => {
      if (!config.dependOn || config.dependOn.length === 0) {
        return;
      }

      const dependsOnStateKey = config.dependOn.some(
        (dependency) => dependency === statePath || dependency.startsWith(`${statePath}.`),
      );
      if (dependsOnStateKey) {
        ids.push(id);
      }
    });

    await Promise.all(ids.map((id) => this.refreshStateRead(id, true)));
  }

  private async refreshStateRead(id: string, force = false): Promise<void> {
    const config = this.dataSources.get(id);
    if (
      config?.coalesceStateReads &&
      (config.type === 'namedQuery' || (config.type === 'api' && config.shareReadBatch === true))
    ) {
      if (
        config.type === 'api' &&
        (config.method === 'get' || (config.method === 'post' && config.adaptor === 'table'))
      ) {
        // Only combine synchronous notifications. A later click, even with identical
        // filters, needs a fresh read (for example when a deadline has elapsed).
        const queued = this.queuedListReads.get(id);
        if (queued) return queued;
        const read = Promise.resolve().then(async () => {
          if (this.queuedListReads.get(id) !== read) return;
          this.queuedListReads.delete(id);
          if (this.dataSources.get(id) === config) await this.fetch(id, undefined, { force: true });
        });
        this.queuedListReads.set(id, read);
        return read;
      }
      // A single filter action writes several state fields and notifies multiple observers.
      await Promise.resolve();
      if (this.dataSources.get(id) === config) {
        await this.fetch(id, undefined, { contextRefresh: true });
      }
      return;
    }
    await this.fetch(id, undefined, { force });
  }

  private async notifyDataSourceChanged(key: string): Promise<void> {
    const dataPaths = [`data.${key}`, `dataSource.${key}`, `dataSources.${key}`];
    const ids: string[] = [];

    this.dataSources.forEach((config, id) => {
      if (id === key || !config.dependOn || config.dependOn.length === 0) {
        return;
      }

      const dependsOnDataSource = config.dependOn.some((dependency) =>
        dataPaths.some((path) => dependency === path || dependency.startsWith(`${path}.`)),
      );
      if (dependsOnDataSource) {
        ids.push(id);
      }
    });

    if (ids.length > 0) {
      await this.reload(ids);
    }
  }

  /**
   * 订阅数据源变化
   */
  subscribe(id: string, callback: (state: DataSourceState) => void): () => void {
    if (!this.subscriptions.has(id)) {
      this.subscriptions.set(id, new Set());
    }

    this.subscriptions.get(id)!.add(callback);

    // 返回取消订阅函数
    return () => {
      this.subscriptions.get(id)?.delete(callback);
    };
  }

  /**
   * 通知订阅者
   */
  private notifySubscribers(id: string, state: DataSourceState): void {
    this.contextSubscribers.forEach((listener) => listener());
    const subscribers = this.subscriptions.get(id);
    if (!subscribers) return;

    subscribers.forEach((callback) => {
      try {
        callback(state);
      } catch (error) {
        console.error('Subscriber callback error:', error);
      }
    });
  }

  /**
   * 设置依赖追踪
   * 当依赖的状态变化时，自动重新获取数据
   */
  setupDependencyTracking(id: string, dependencies: string[]): (() => void) | null {
    const config = this.dataSources.get(id);
    if (!config) {
      return null;
    }

    // 事件驱动的依赖订阅对所有声明 dependOn 的数据源生效——包括被分页规则强制
    // autoFetch=false 的源与注册时依赖未就绪而被延后的源，否则它们在依赖首次被
    // 写入时不会重取（首取已由 register() 保证，这里保证“重取”）。
    const unsubscribe = this.subscribeDependencies(id, dependencies);
    if (unsubscribe) {
      return unsubscribe;
    }

    // Fallback: periodic check only when event-driven subscription is unavailable.
    // Pauses when page is hidden to avoid wasting CPU.
    // 兜底轮询仍只对 autoFetch 源启用，避免为延后源引入无意义的定时器。
    if (!config.autoFetch) {
      return null;
    }

    let lastDeps: any = null;

    const checkInterval = setInterval(() => {
      // Skip polling when page is not visible
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }

      const currentDeps = dependencies.map((dep) => this.evaluateDependency(dep));

      if (lastDeps !== null && !areArraysEqual(currentDeps, lastDeps)) {
        void this.refreshStateRead(id);
      }

      lastDeps = currentDeps;
    }, 500);

    return () => clearInterval(checkInterval);
  }

  /**
   * 清理数据源
   */
  unregister(id: string): void {
    this.queuedListReads.delete(id);
    this.projectionKeys.delete(id);
    this.apiReadScopes.delete(id);
    this.dataSources.delete(id);
    this.dataSourceStates.delete(id);
    this.contextSubscribers.forEach((listener) => listener());
    this.subscriptions.delete(id);
    this.cleanupFetchBookkeeping(id);
    this.dataSourceModelCodes.delete(id);
    this.cleanupDependency(id);
  }

  // Inline sources can mount after the page (conditional fields or later wizard steps).
  onModelRegistered(listener: (model: string) => void) {
    this.modelListeners.add(listener);
    return () => this.modelListeners.delete(listener);
  }

  /**
   * Register a data source with its associated modelCode for real-time sync.
   */
  registerWithModel(id: string, config: DataSourceConfig, modelCode: string): void {
    this.register(id, config);
    this.dataSourceModelCodes.set(id, modelCode);
    this.modelListeners.forEach(listener => listener(modelCode));
  }

  /**
   * Find DataSource IDs associated with a given modelCode.
   */
  getDataSourceIdsByModel(modelCode: string): string[] {
    const result: string[] = [];
    this.dataSourceModelCodes.forEach((mc, dsId) => {
      if (mc === modelCode) result.push(dsId);
    });
    return result;
  }

  clear(): void {
    this.apiReadScopes.clear();
    this.dataSources.clear();
    this.dataSourceStates.clear();
    this.contextSubscribers.forEach((listener) => listener());
    this.contextSubscribers.clear();
    this.subscriptions.clear();
    this.fetchVersions.clear();
    this.projectionKeys.clear();
    this.batchReads.clear();
    this.queuedListReads.clear();
    this.inFlightFetches.clear();
    this.lastFetchStartedAt.clear();
    this.rateLimitBackoffUntil.clear();
    this.dependencySubscriptions.forEach((unsubscribe) => unsubscribe());
    this.dependencySubscriptions.clear();
    this.dataSourceModelCodes.clear();
  }

  private evaluateDependency(expression: string) {
    const pathValue = this.readDependencyPath(expression);
    if (pathValue.matched) {
      return pathValue.value;
    }
    try {
      return evaluate(`\${${expression}}`, this.getContext());
    } catch {
      return undefined;
    }
  }

  private hasMissingDependencyParent(config: DataSourceConfig): boolean {
    const dependencies = config.dependOn || [];
    return dependencies.some((dependency) => this.readDependencyPath(dependency).missingParent);
  }

  /**
   * Whether a data source's declared dependencies are resolvable against the
   * current context (no missing parent in any `dependOn` path). A source with no
   * dependencies is always ready. Used to decide whether to fetch on mount: a
   * ready source (incl. dependency-less ones, or filter-bound lists whose filter
   * state simply isn't set yet) should load immediately; one waiting on an
   * unresolved parent (e.g. a detail bound to an unselected row) should defer
   * until its dependency changes.
   */
  dependenciesReady(config: DataSourceConfig): boolean {
    return !this.hasMissingDependencyParent(config);
  }

  private readDependencyPath(expression: string): {
    matched: boolean;
    missingParent: boolean;
    value: any;
  } {
    const path = String(expression || '').trim();
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(path)) {
      return { matched: false, missingParent: false, value: undefined };
    }

    const segments = path.split('.');
    // A detail-page identity is a scope boundary, not an optional search term. During the
    // initial record fetch `form` exists as `{}`; treating an absent `form.pid` as "ready"
    // drops that filter and briefly loads tenant-wide child rows. Apart from wasting work, a
    // user can select one of those rows before the scoped reload wins the race. Keep optional
    // leaf state such as `state.keyword` fetchable, but defer identity-bound sources until the
    // parent record is present.
    const requiresIdentity =
      path === 'form.pid' ||
      path === 'record.pid' ||
      path === 'row.pid' ||
      path === '$page.recordPid';
    let value: any = this.getContext() as any;
    for (let index = 0; index < segments.length; index += 1) {
      if (value === undefined || value === null) {
        return { matched: true, missingParent: true, value: undefined };
      }
      value = value[segments[index]];
      const isLastSegment = index === segments.length - 1;
      const isNestedDependency = segments.length > 2;
      if (
        (value === undefined || value === null || (requiresIdentity && value === '')) &&
        (!isLastSegment || isNestedDependency || requiresIdentity)
      ) {
        return { matched: true, missingParent: true, value: undefined };
      }
    }

    return { matched: true, missingParent: false, value };
  }

  /**
   * 事件驱动的依赖追踪 (依赖 ScopedStateManager)
   */
  private subscribeDependencies(id: string, dependencies: string[]): (() => void) | null {
    if (!this.stateManager || !this.scopeId || dependencies.length === 0) {
      return null;
    }

    const store = this.stateManager.getStore(this.scopeId);
    if (!store) {
      return null;
    }

    const selector = () => dependencies.map((dep) => this.evaluateDependency(dep));

    const unsubscribe = store.subscribe(
      selector,
      () => {
        void this.refreshStateRead(id);
      },
      {
        equalityFn: areArraysEqual,
      },
    );

    return () => unsubscribe();
  }

  private registerDependencies(id: string, config: DataSourceConfig): void {
    if (!config.dependOn || config.dependOn.length === 0) {
      return;
    }

    const unsubscribe = this.setupDependencyTracking(id, config.dependOn);
    if (unsubscribe) {
      this.dependencySubscriptions.set(id, unsubscribe);
    }
  }

  private cleanupDependency(id: string): void {
    const unsubscribe = this.dependencySubscriptions.get(id);
    if (unsubscribe) {
      unsubscribe();
      this.dependencySubscriptions.delete(id);
    }
  }
}

function areArraysEqual(a: any[] | null, b: any[] | null) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (typeof left === 'object' || typeof right === 'object') {
      if (JSON.stringify(left) !== JSON.stringify(right)) {
        return false;
      }
    } else if (!Object.is(left, right)) {
      return false;
    }
  }
  return true;
}
