import { validReferenceConfig } from './RecordReferencePicker';
import { loadCommandInputSource, snapshotCommandInputValue } from './commandInputSource';
import { mergeCommandInputPayload } from '~/framework/meta/utils/commandInputPayload';
import {
  createPromptSubmissionFeedback,
  type PromptSubmissionFeedback,
} from './promptSubmissionFeedback';
import { commandExecutionError } from '~/framework/meta/utils/commandExecutionError';
import type { CommandInputPresentation } from '~/framework/meta/schemas/types';
import { snapshotPromptPresentation } from './promptPresentation';
import { currentFormDialogScope, cancelCurrentFormDialog } from './formDialogLifecycle';
import type { RequestKeySession } from './request-key/session';
import { captureRejectedRequestRelease } from './request-key/rejected-request';
import {
  downloadWithAuth,
  FileDownloadHttpError,
  FileDownloadValidationError,
} from '~/framework/meta/utils/commandDownload';
import { resolveCommandErrorMessage } from '~/framework/meta/utils/commandResponseErrors';
import { ActionCancelledError } from './ActionCancelledError';
import { completedCommandOptions } from '../data-pipeline/completed-command-array';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import { ExpressionParser } from '../expression/parser';
import { createExpressionContext } from '../expression/context';
import type { RecordListColumn } from './RecordListField';
/**
 * ActionRegistry - 动作注册中心
 *
 * 提供可扩展的动作注册和执行机制，替代硬编码的 switch-case
 *
 * 设计原则：
 * 1. 开闭原则 - 新增动作只需注册，无需修改现有代码
 * 2. 单一职责 - 每个动作处理器只负责一个具体操作
 * 3. 依赖注入 - 通过 ActionContext 注入所有依赖
 *
 * 与 SchemaRuntime 的关系：
 * - ActionRegistry 提供原子操作（navigate, delete, reload）
 * - SchemaRuntime 提供流程编排（executeFlow, executeHandler）
 * - SchemaRuntime.executeAction 可以调用 ActionRegistry.execute
 */

import type { NavigateFunction } from 'react-router';
import type { DataSourceManager } from '~/framework/meta/runtime/data-pipeline/DataSourceManager';
import { confirmDialog, type ConfirmOptions } from '~/utils/confirmDialog';
import { buildRequiredFieldMessage } from '~/framework/meta/utils/validationMessages';
import { ResultHelper } from '~/utils/type';
import {
  buildCommandTargetParams,
  getLegacyCompatibleRecordPid,
} from '~/framework/meta/utils/publicRecordId';

function translateOrFallback(
  t: ((key: string) => string) | undefined,
  key: string,
  fallback: string,
): string {
  const translated = t?.(key);
  return translated && translated !== key ? translated : fallback;
}

/**
 * 动作执行上下文
 * 包含所有动作执行所需的依赖和状态
 *
 * P0-2 更新: 支持 SchemaRuntime 纯委托模式
 * - 添加 Step 级别参数 (stepEndpoint, stepBody, etc.)
 * - 添加 Schema 数据和工具函数
 * - 添加表达式求值器
 */
export interface ActionContext {
  requestKeySession?: RequestKeySession;
  // 动作参数
  args?: Record<string, any>;

  // 路由相关 (可选 - SchemaRuntime 调用时可能没有)
  navigate?: NavigateFunction | ((path: string) => void);
  tableName?: string;

  // 数据加载 (可选 - 列表页使用)
  loadData?: (params?: any) => Promise<void>;

  // 筛选器状态 (可选 - 列表页使用)
  filters?: Record<string, any>;
  setKeyword?: (keyword: string) => void;
  setFilters?: (
    filters: Record<string, any> | ((prev: Record<string, any>) => Record<string, any>),
  ) => void;

  // 分页状态 (可选 - 列表页使用)
  pagination?: {
    current: number;
    pageSize: number;
    total: number | null;
  };
  setPagination?: (update: (prev: any) => any) => void;

  // 数据源管理 (可选 - 如果有 DataSourceManager)
  dataSourceManager?: DataSourceManager;

  // 记录数据（用于行级操作）
  record?: any;

  // 按钮配置（用于行级操作，如 commandCode）
  button?: any;

  // 国际化 (可选)
  locale?: string;
  t?: (key: string) => string;

  // 认证 (可选)
  token?: string;

  // API 工具（可选，用于自定义请求）
  fetchResult?: (endpoint: string, options?: any) => Promise<any>;
  buildApiEndpoint?: (tableName: string) => string;

  // Confirm dialog (可选 - 命令式 confirmDialog API 用作 fallback)
  confirm?: (opts: ConfirmOptions) => Promise<boolean>;

  // Toast 提示 (可选 - SchemaRuntime 可能提供)
  showToast?: (message: string, level?: 'success' | 'error' | 'info' | 'warning') => void;

  // State Manager (可选 - SchemaRuntime 提供)
  stateManager?: any;
  scopeId?: string;

  // P0-2: Step 级别参数 (SchemaRuntime 传递的原始参数)
  stepEndpoint?: string;
  stepMethod?: string;
  stepBody?: any;
  stepParams?: any;
  stepTarget?: string;

  // P0-2: Schema 数据和工具函数 (用于需要访问 Schema 的 action)
  schema?: any;
  getAllFormFields?: () => any[];

  // P0-2: 表达式求值器 (让 Action 自行求值表达式)
  expressionEvaluator?: any;
  expressionContext?: any;
}

/**
 * 动作处理器类型
 */
export type ActionHandler = (context: ActionContext) => Promise<void> | void;

/**
 * 动作注册表
 */
class ActionRegistry {
  private handlers = new Map<string, ActionHandler>();

  /**
   * 注册动作处理器
   * @param type 动作类型（如 'navigate', 'delete', 'search'）
   * @param handler 处理器函数
   */
  register(type: string, handler: ActionHandler): void {
    if (this.handlers.has(type)) {
      console.warn(`[ActionRegistry] Overwriting existing handler: ${type}`);
    }
    this.handlers.set(type, handler);
  }

  /**
   * 批量注册动作处理器
   */
  registerBatch(handlers: Record<string, ActionHandler>): void {
    Object.entries(handlers).forEach(([type, handler]) => {
      this.register(type, handler);
    });
  }

  /**
   * 执行动作
   * @param type 动作类型
   * @param context 执行上下文
   */
  async execute(type: string, context: ActionContext): Promise<void> {
    const handler = this.handlers.get(type);

    if (!handler) {
      console.warn(
        `[ActionRegistry] Handler not found: ${type}. Available handlers:`,
        Array.from(this.handlers.keys()),
      );
      return;
    }

    try {
      await handler(context);
    } catch (error) {
      if (!(error instanceof ActionCancelledError)) {
        console.error(`[ActionRegistry] Error executing action ${type}:`, error);
      }
      throw error;
    }
  }

  /**
   * 检查动作是否已注册
   */
  has(type: string): boolean {
    return this.handlers.has(type);
  }

  /**
   * 获取所有已注册的动作类型
   */
  getRegisteredTypes(): string[] {
    return Array.from(this.handlers.keys());
  }

  /**
   * 取消注册动作
   */
  unregister(type: string): void {
    this.handlers.delete(type);
  }

  /**
   * 清空所有动作
   */
  clear(): void {
    this.handlers.clear();
  }
}

// 导出单例
export const actionRegistry = new ActionRegistry();

actionRegistry.register(
  'file.download',
  async ({ args, t, locale, expressionEvaluator, expressionContext }) => {
    const failed = translateOrFallback(
      t,
      'file.download.failed',
      'Could not download the file. Refresh and check its expiry and current access.',
    );
    const invalid = translateOrFallback(
      t,
      'file.download.invalid_response',
      'The server did not return a complete file. Refresh or create a new export.',
    );
    const configured = args?.url;
    const url =
      typeof configured === 'string' && expressionEvaluator && expressionContext
        ? expressionEvaluator.evaluateTemplate(configured, expressionContext)
        : configured;
    if (
      typeof url !== 'string' ||
      !url.startsWith('/api/') ||
      url.includes('\\') ||
      typeof window === 'undefined' ||
      new URL(url, window.location.origin).pathname.indexOf('/api/') !== 0
    ) {
      throw new Error(
        translateOrFallback(
          t,
          'file.download.invalid_url',
          'The protected file link is unavailable. Refresh the task.',
        ),
      );
    }
    const expected = args?.expectedContentType;
    if (expected !== undefined && (typeof expected !== 'string' || !expected.includes('/')))
      throw new Error(invalid);
    try {
      await downloadWithAuth(url, {
        expectedContentTypes: expected ? [expected] : undefined,
        requireAttachment: true,
        requireNonEmpty: true,
        resolveFailure: async (response) => {
          const body = response.headers.get('Content-Type')?.includes('json')
            ? await response.json()
            : undefined;
          return resolveCommandErrorMessage(body, '', t, locale, failed);
        },
      });
    } catch (failure) {
      if (failure instanceof FileDownloadHttpError) throw failure;
      throw new Error(failure instanceof FileDownloadValidationError ? invalid : failed, {
        cause: failure,
      });
    }
  },
);

// ============================================
// 注册内置动作处理器
// ============================================

function resolveDataSourceTargets(args?: Record<string, any>): string | string[] | undefined {
  const targets =
    args?.targets ??
    args?.target ??
    args?.dataSourceIds ??
    args?.dataSourceId ??
    args?.ids ??
    args?.id;

  if (Array.isArray(targets)) {
    const validTargets = targets.filter(
      (target): target is string => typeof target === 'string' && target.length > 0,
    );
    return validTargets.length > 0 ? validTargets : undefined;
  }

  return typeof targets === 'string' && targets.length > 0 ? targets : undefined;
}

/**
 * 导航动作 - 跳转到指定路径
 */
actionRegistry.register(
  'navigate',
  ({ args, navigate, expressionEvaluator, expressionContext }) => {
    if (!navigate) {
      console.error('[ActionRegistry] navigate: navigate function not provided');
      return;
    }
    const path = args?.path;
    if (!path) {
      console.error('[ActionRegistry] navigate: missing path argument');
      return;
    }
    const resolvedPath =
      expressionEvaluator && expressionContext
        ? expressionEvaluator.evaluateTemplate(path, expressionContext)
        : path;
    navigate(resolvedPath);
  },
);

/**
 * 新建记录 - 跳转到新建页面
 */
actionRegistry.register('new', ({ navigate, tableName }) => {
  if (!navigate || !tableName) {
    console.error('[ActionRegistry] new: missing navigate or tableName');
    return;
  }
  navigate(`/p/${tableName}/new`);
});

/**
 * 编辑记录 - 跳转到编辑页面
 */
actionRegistry.register('edit', ({ navigate, tableName, record }) => {
  if (!navigate || !tableName) {
    console.error('[ActionRegistry] edit: missing navigate or tableName');
    return;
  }
  if (!record) {
    console.error('[ActionRegistry] edit: missing record');
    return;
  }
  const pid = getLegacyCompatibleRecordPid(record);
  navigate(`/p/${tableName}/edit/${pid}`);
});

/**
 * 查看记录 - 跳转到详情页面
 */
actionRegistry.register('view', ({ navigate, tableName, record }) => {
  if (!navigate || !tableName) {
    console.error('[ActionRegistry] view: missing navigate or tableName');
    return;
  }
  if (!record) {
    console.error('[ActionRegistry] view: missing record');
    return;
  }
  const pid = getLegacyCompatibleRecordPid(record);
  navigate(`/p/${tableName}/view/${pid}`);
});

/**
 * 删除记录 - 删除指定记录并刷新列表
 */
actionRegistry.register(
  'delete',
  async ({
    record,
    button,
    loadData,
    filters,
    tableName,
    token,
    fetchResult,
    buildApiEndpoint,
    t,
    locale,
    confirm: ctxConfirm,
    showToast,
  }) => {
    if (!record) {
      console.error('[ActionRegistry] delete: missing record');
      return;
    }

    if (!tableName) {
      console.error('[ActionRegistry] delete: missing tableName');
      return;
    }

    const confirmMessage = translateOrFallback(
      t,
      'common.confirm.delete',
      locale?.toLowerCase().startsWith('zh')
        ? '确定要删除这条记录吗？'
        : 'Are you sure you want to delete this record?',
    );
    const doConfirm = ctxConfirm ?? confirmDialog;
    const confirmed = await doConfirm({ content: confirmMessage, variant: 'danger' });
    if (!confirmed) {
      return;
    }

    if (!fetchResult || !buildApiEndpoint || !loadData) {
      console.error('[ActionRegistry] delete: missing fetchResult, buildApiEndpoint or loadData');
      return;
    }

    try {
      const pid = getLegacyCompatibleRecordPid(record);
      if (!pid) {
        console.error('[ActionRegistry] delete: missing record public pid');
        return;
      }
      const commandCode = typeof button?.commandCode === 'string' ? button.commandCode : undefined;
      const result = commandCode
        ? await fetchResult(`/api/meta/commands/execute/${commandCode}`, {
            method: 'post',
            params: {
              ...buildCommandTargetParams(pid),
              payload: record,
              operationType: 'delete',
            },
            token: token || undefined,
          })
        : await fetchResult(`${buildApiEndpoint(tableName)}/${pid}`, {
            method: 'delete',
            token: token || undefined,
          });

      if (ResultHelper.isSuccess(result)) {
        const successMessage = translateOrFallback(
          t,
          'common.success.delete',
          locale?.toLowerCase().startsWith('zh') ? '删除成功' : 'Deleted successfully',
        );
        showToast?.(successMessage, 'success');
        await loadData({ filters });
      } else {
        const errorMessage =
          result.desc ||
          translateOrFallback(
            t,
            'common.error.delete',
            locale?.toLowerCase().startsWith('zh') ? '删除失败' : 'Delete failed',
          );
        showToast?.(errorMessage, 'error');
      }
    } catch (error) {
      console.error('[ActionRegistry] delete error:', error);
      const errorMessage = translateOrFallback(
        t,
        'common.error.delete',
        locale?.toLowerCase().startsWith('zh') ? '删除失败' : 'Delete failed',
      );
      showToast?.(errorMessage, 'error');
    }
  },
);

/**
 * 搜索动作 - 使用当前筛选器重新加载数据
 */
actionRegistry.register('search', ({ loadData, filters, setPagination }) => {
  if (!loadData || !setPagination) {
    console.error('[ActionRegistry] search: missing loadData or setPagination');
    return;
  }
  setPagination((prev) => ({ ...prev, current: 1 }));
  loadData({ page: 0, filters });
});

/**
 * 重置筛选器 - 清空筛选条件并重新加载数据
 */
actionRegistry.register('reset', ({ setFilters, setKeyword, loadData, setPagination }) => {
  if (!setFilters || !loadData || !setPagination) {
    console.error('[ActionRegistry] reset: missing setFilters, loadData or setPagination');
    return;
  }
  // Update the list's synchronous keyword ref before issuing the reset read.
  setKeyword?.('');
  setFilters({});
  setPagination((prev) => ({ ...prev, current: 1 }));
  loadData({ page: 0, filters: {} });
});

/**
 * 刷新数据 - 使用当前条件重新加载数据
 */
actionRegistry.register('refresh', async ({ loadData, filters, dataSourceManager, args }) => {
  const targets = resolveDataSourceTargets(args);
  if (dataSourceManager && targets) {
    await dataSourceManager.reload(targets);
    return;
  }

  if (loadData) {
    await loadData({ filters });
    return;
  }

  throw new Error('Page refresh loader is unavailable');
});

/**
 * 导出数据 - 导出当前筛选条件的数据
 */
actionRegistry.register(
  'export',
  async ({ tableName, filters, token, fetchResult, buildApiEndpoint }) => {
    if (!tableName) {
      console.error('[ActionRegistry] export: missing tableName');
      return;
    }

    if (!fetchResult || !buildApiEndpoint) {
      console.error('[ActionRegistry] export: missing fetchResult or buildApiEndpoint');
      return;
    }

    try {
      const endpoint = `${buildApiEndpoint(tableName)}/export`;
      const result = await fetchResult(endpoint, {
        method: 'post',
        params: { scope: 'filtered', conditions: filters },
        token: token || undefined,
      });

      if (ResultHelper.isSuccess(result) && result.data?.downloadUrl) {
        // 使用 fetch 下载二进制文件
        const downloadUrl = result.data.downloadUrl;
        const response = await fetch(downloadUrl, {
          method: 'get',
          headers: {
            Authorization: token ? `Bearer ${token}` : '',
          },
        });

        if (!response.ok) {
          throw new Error(`Download failed: ${response.status}`);
        }

        // 获取文件名
        const contentDisposition = response.headers.get('Content-Disposition');
        let fileName = `${tableName}_export.xlsx`;
        if (contentDisposition) {
          const match = contentDisposition.match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
          if (match && match[1]) {
            fileName = match[1].replace(/['"]/g, '');
          }
        }

        // 创建 Blob 并下载
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.URL.revokeObjectURL(url);

        // export success
      } else {
      }
    } catch (error) {
      console.error('[ActionRegistry] export error:', error);
    }
  },
);

/**
 * 重新加载数据源 - 刷新指定的数据源
 */
actionRegistry.register('reloadDataSource', async ({ dataSourceManager, args }) => {
  const dataSourceId = args?.dataSourceId;
  if (!dataSourceId) {
    console.error('[ActionRegistry] reloadDataSource: missing dataSourceId');
    return;
  }

  if (!dataSourceManager) {
    console.error('[ActionRegistry] reloadDataSource: missing dataSourceManager');
    return;
  }

  await dataSourceManager.reload(dataSourceId);
});

/**
 * 设置状态 - 更新筛选器状态
 */
actionRegistry.register('setState', ({ setFilters, args }) => {
  if (!setFilters) {
    console.error('[ActionRegistry] setState: missing setFilters');
    return;
  }
  if (!args) {
    console.error('[ActionRegistry] setState: missing args');
    return;
  }
  setFilters((prev) => ({ ...prev, ...args }));
});

// ============================================
// 注册 SchemaRuntime 兼容动作 (为了委托)
// ============================================

/**
 * router.push - 路由跳转
 */
actionRegistry.register(
  'router.push',
  ({ args, navigate, expressionEvaluator, expressionContext }) => {
    if (!navigate) {
      console.error('[ActionRegistry] router.push: missing navigate');
      return;
    }
    const path = args?.path;
    if (!path) {
      console.error('[ActionRegistry] router.push: missing path argument');
      return;
    }
    const resolvedPath =
      expressionEvaluator && expressionContext
        ? expressionEvaluator.evaluateTemplate(path, expressionContext)
        : path;
    navigate(resolvedPath);
  },
);

/**
 * router.back - 返回上一页
 */
actionRegistry.register('router.back', ({ navigate }) => {
  if (!navigate) {
    console.error('[ActionRegistry] router.back: missing navigate');
    return;
  }
  navigate(-1 as any);
});

/**
 * cancel - legacy alias for form cancel/back navigation
 */
actionRegistry.register('cancel', ({ navigate }) => {
  if (!navigate) {
    console.error('[ActionRegistry] cancel: missing navigate');
    return;
  }
  navigate(-1 as any);
});

/**
 * dataSource.fetch - 获取数据源
 */
actionRegistry.register('dataSource.fetch', async ({ dataSourceManager, args }) => {
  if (!dataSourceManager) {
    console.error('[ActionRegistry] dataSource.fetch: missing dataSourceManager');
    return;
  }
  const target = args?.target;
  if (!target) {
    console.error('[ActionRegistry] dataSource.fetch: missing target');
    return;
  }
  await dataSourceManager.fetch(target, args);
});

/**
 * dataSource.reload - 重新加载数据源
 */
actionRegistry.register('dataSource.reload', async ({ dataSourceManager, args }) => {
  if (!dataSourceManager) {
    console.error('[ActionRegistry] dataSource.reload: missing dataSourceManager');
    return;
  }
  const targets = resolveDataSourceTargets(args);
  if (!targets) {
    console.error('[ActionRegistry] dataSource.reload: missing targets');
    return;
  }
  await dataSourceManager.reload(targets);
});

/**
 * toast.show - 显示提示消息
 */
actionRegistry.register('toast.show', ({ args, showToast, locale, t }) => {
  const message = getLocalizedText(args?.message || args?.content, locale, t);
  const level = args?.level || 'info';
  showToast?.(message as string, level);
});

/**
 * toast.success - 成功提示
 */
actionRegistry.register('toast.success', ({ args, showToast, locale, t }) => {
  const message =
    getLocalizedText(args?.message || args?.content, locale, t) || 'Operation successful';
  showToast?.(message as string, 'success');
});

/**
 * toast.error - 错误提示
 */
actionRegistry.register('toast.error', ({ args, showToast, locale, t }) => {
  const message = getLocalizedText(args?.message || args?.content, locale, t) || 'Operation failed';
  showToast?.(message as string, 'error');
});

/**
 * dialog.confirm - 确认对话框
 */
actionRegistry.register('dialog.confirm', async ({ args, confirm: ctxConfirm, expressionContext, locale, t }) => {
  const configured = getLocalizedText(args?.message || args?.content, locale, t) || 'Are you sure you want to proceed?';
  let message: unknown = configured;
  if (configured.includes('${')) {
    try {
      if (!expressionContext) throw new Error('Missing confirmation context');
      // Resolve configured expressions once. Never parse values returned by business data.
      message = ExpressionParser.parse(configured, createExpressionContext(expressionContext));
      if (typeof message !== 'string' || !message.trim()) throw new Error('Invalid confirmation text');
    } catch {
      throw new Error(getLocalizedText({
        'zh-CN': '无法生成确认内容，请刷新后重新核对。',
        en: 'Unable to prepare the confirmation. Refresh and review your selections.',
      }, locale, t));
    }
  }
  const doConfirm = ctxConfirm ?? confirmDialog;
  const confirmed = await doConfirm({ content: message as string });
  if (!confirmed) {
    throw new ActionCancelledError();
  }
});

/**
 * promptInputForm - dispatch the 'dialog:form' event (rendered by FormDialog) to
 * collect a set of fields, resolving with the collected values; rejects on cancel.
 *
 * Shared by the `dialog.form` action (which stores the values into stateManager)
 * and `command.execute`'s `inputFields` sugar (which merges them into the command
 * payload). Resolves choice options for select-like fields from, in priority
 * order: inline `options: [{ value, label }]`, `dictCode`, or api/static
 * `dataSource`.
 */
type PromptFeedbackContext = Pick<ActionContext, 't' | 'locale'>;

function isLegacyPromptChoices(result: any): boolean {
  // Existing plugin option endpoints also return raw items/records on HTTP 200.
  // Direct callers may also provide that raw shape; explicit failures are excluded.
  const status = result?.httpStatus;
  return (
    result != null &&
    result.success !== false &&
    String(result.code ?? '').trim() === '' &&
    (status == null || (Number(status) >= 200 && Number(status) < 300)) &&
    result.context == null &&
    result.error == null &&
    result.exception == null &&
    !String(result.message ?? '').trim() &&
    !String(result.desc ?? '').trim() &&
    (Array.isArray(result) || Array.isArray(result.items) || Array.isArray(result.records))
  );
}

async function fetchPromptChoices(
  fetchResult: NonNullable<ActionContext['fetchResult']>,
  endpoint: string,
  options: Record<string, unknown>,
  feedback: PromptFeedbackContext,
): Promise<any> {
  const fallback = translateOrFallback(
    feedback.t,
    'error.data_load_failed',
    feedback.locale?.toLowerCase().startsWith('zh')
      ? '数据加载失败，请重试。'
      : 'Unable to load data. Try again.',
  );
  let result: any;
  try {
    result = await fetchResult(endpoint, options);
  } catch {
    // A thrown transport error is diagnostic text, never public business copy.
    throw new Error(fallback);
  }
  if (
    !result ||
    Number(result.httpStatus) >= 400 ||
    result.success === false ||
    (!ResultHelper.isSuccess(result) && !isLegacyPromptChoices(result))
  ) {
    const detail = result ? ResultHelper.getErrorDetail(result) : undefined;
    throw new Error(
      detail
        ? resolveCommandErrorMessage(
            { context: { detail } },
            '',
            feedback.t,
            feedback.locale,
            fallback,
          )
        : fallback,
    );
  }
  return result;
}

let nextPromptRequestId = 0;

/** One renderable choice of a prompt select field (see FormDialog FormOptionConfig). */
type PromptFieldOption = {
  label: any;
  value: string;
  description?: any;
  disabled?: boolean;
  visibleWhen?: any;
  options?: Array<{ value: string; disabled?: boolean }>;
  defaultValues?: unknown;
};

export async function promptInputForm(
  fields: Array<Record<string, any> | string>,
  title: any,
  fetchResult?: (url: string, opts: any) => Promise<any>,
  submitLabel?: any,
  runtimeContext: Record<string, unknown> = {},
  feedback: PromptFeedbackContext = {},
  presentation?: CommandInputPresentation,
  signal?: AbortSignal,
  submissionFeedback?: PromptSubmissionFeedback,
  options: {
    bindingsResolved?: boolean;
    previewPayload?: Record<string, unknown>;
    previewToken?: string | null;
  } = {},
): Promise<Record<string, any>> {
  // Capture lifecycle and display values before any async choices request.
  const signals = [
    ...new Set(
      [signal, currentFormDialogScope()].filter((value): value is AbortSignal => Boolean(value)),
    ),
  ];
  const aborted = () => signals.some((value) => value.aborted);
  if (aborted()) throw new ActionCancelledError();
  const snapshot = snapshotPromptPresentation(title, presentation, runtimeContext, feedback);
  const preview = presentation?.preview;
  if (preview && (!fetchResult || !options.previewPayload || !/^[\w:-]+$/.test(preview.command)
      || !Array.isArray(preview.fields) || !preview.fields.length)) {
    throw new Error('Invalid command input preview');
  }
  const runPreview = preview && fetchResult && (async (draft: Record<string, unknown>) => {
    const result = await fetchResult(`/api/meta/commands/execute/${encodeURIComponent(preview.command)}`, {
      method: 'post',
      params: { payload: { ...options.previewPayload, ...draft } },
      token: options.previewToken,
      ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
    });
    if (!ResultHelper.isSuccess(result)) {
      throw new Error(resolveCommandErrorMessage(result, preview.command, feedback.t, feedback.locale));
    }
    const response = result.data;
    const data = response?.commandCode === preview.command ? response.data : response;
    if (!data || typeof data !== 'object' || Array.isArray(data)
        || !preview.fields.some(({ field }) => Object.hasOwn(data, field))) {
      throw new Error('Invalid command input preview result');
    }
    return data as Record<string, unknown>;
  });
  const normalizedFields = fields.map((field) => normalizePromptInputField(field));
  const fieldOptions: Record<string, PromptFieldOption[]> = {};
  const dictOptions = new Map<
    string,
    Promise<Array<{ label: any; value: string; description?: any; disabled?: boolean }>>
  >();
  const loadDictionary = (code: string) => {
    let pending = dictOptions.get(code);
    if (!pending) {
      pending = (async () => {
        if (!fetchResult) return [];
        const result = await fetchPromptChoices(
          fetchResult,
          `/api/meta/dict/by-code/${encodeURIComponent(code)}/data`,
          { method: 'get' },
          feedback,
        );
        const resultPayload = (result as any)?.data ?? result;
        const data = resultPayload as
          | { items?: Array<Record<string, any>> }
          | Array<Record<string, any>>;
        const rawOptions = Array.isArray(data)
          ? data
          : Array.isArray(data?.items)
            ? data.items
            : [];
        return rawOptions
          .map((option: any) => {
            const value = option?.value;
            const label = option?.label ?? option?.['label:zh-CN'] ?? option?.['label:en'] ?? value;
            if (value === undefined || value === null) return null;
            return {
              value: String(value),
              label: label && typeof label === 'object' ? label : String(label ?? value),
              ...(option?.description === undefined || option?.description === null
                ? {}
                : { description: option.description }),
              ...(option?.disabled === true ? { disabled: true } : {}),
            };
          })
          .filter(Boolean) as Array<{
          label: any;
          value: string;
          description?: any;
          disabled?: boolean;
        }>;
      })();
      dictOptions.set(code, pending);
    }
    return pending;
  };
  for (const field of normalizedFields) {
    // Inline options win over dictCode/dataSource (options > dictCode >
    // dataSource): an author-provided `options: [{ value, label }]` list is
    // used verbatim with no fetch. Previously inline options were silently
    // dropped and the select rendered empty (plugins#747).
    const inlineOptions = Array.isArray(field.options) ? field.options : [];
    if (inlineOptions.length > 0) {
      fieldOptions[field.field] = normalizeInlinePromptOptions(inlineOptions);
      continue;
    }
    if (field.dataSource?.pagination === true) {
      if (field.type === 'select' && field.dataSource.type === 'command') {
        const code = field.dataSource.commandCode;
        if (typeof code !== 'string' || !/^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/.test(code)) {
          throw new Error('Paged command choices require a command code');
        }
        field.dataSource = {
          ...field.dataSource,
          endpoint: `/api/meta/commands/execute/${encodeURIComponent(code)}`,
        };
        continue;
      }
      if (field.type !== 'multiselect' || field.dataSource.type !== 'api' || !field.dataSource.endpoint) {
        throw new Error('Paged choices require an API multiselect endpoint');
      }
      field.dataSource = {
        ...field.dataSource,
        endpoint: String(field.dataSource.endpoint).replace(/\$\{([^}]+)\}/g, (_match, path) =>
          String(readInputPath(runtimeContext, path) ?? ''),
        ),
      };
      continue;
    }
    if (field.dictCode && fetchResult) {
      fieldOptions[field.field] = await loadDictionary(String(field.dictCode));
    } else if (field.dataSource?.type === 'command') {
      // Choice commands use the governed command boundary; incomplete collections
      // must not open an empty form or continue to its mutation command.
      const fallback = translateOrFallback(feedback.t, 'error.data_load_failed', 'Could not load choices. Try again.');
      const code = field.dataSource.commandCode;
      const sourcePayload = field.dataSource.payload ?? {};
      if (!fetchResult || typeof code !== 'string' || !/^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/.test(code)
        || typeof sourcePayload !== 'object' || Array.isArray(sourcePayload)) throw new Error(fallback);
      const payload = options.bindingsResolved
        ? sourcePayload
        : Object.fromEntries(
            Object.entries(sourcePayload).map(([key, value]) => [
              key,
              resolveInputDefaultValue(value, runtimeContext),
            ]),
          );
      const endpoint = `/api/meta/commands/execute/${encodeURIComponent(code)}`;
      const result = await fetchPromptChoices(fetchResult, endpoint,
        { method: 'post', params: { payload } }, feedback);
      try {
        fieldOptions[field.field] = completedCommandOptions(result.data, {
          type: 'api', endpoint, adaptor: 'commandOptions', dataPath: 'items',
          valueField: field.dataSource.valueField ?? 'value',
          labelField: field.dataSource.labelField ?? 'label',
        });
      } catch {
        // CATCH: public schema-validation boundary; never expose returned data or
        // treat failed validation as a successful empty options collection.
        throw new Error(fallback);
      }
    } else if (field.dataSource?.type === 'api' && field.dataSource.endpoint && fetchResult) {
      const endpoint = options.bindingsResolved
        ? String(field.dataSource.endpoint)
        : String(field.dataSource.endpoint).replace(/\$\{([^}]+)\}/g, (_match, path) =>
            String(readInputPath(runtimeContext, path) ?? ''),
          );
      const result = await fetchPromptChoices(
        fetchResult,
        endpoint,
        {
          method: 'get',
          ...(field.dataSource.params ? { params: field.dataSource.params } : {}),
        },
        feedback,
      );
      const valueField = field.dataSource.valueField || 'value';
      const labelField = field.dataSource.labelField || 'label';
      const descriptionField = field.dataSource.descriptionField;
      const resultPayload = (result as any)?.data ?? result;
      const rawOptions = Array.isArray(resultPayload)
        ? resultPayload
        : Array.isArray(resultPayload?.records)
          ? resultPayload.records
          : Array.isArray(resultPayload?.items)
            ? resultPayload.items
            : [];
      fieldOptions[field.field] = rawOptions
        .map((option: any) => {
          if (option && typeof option === 'object') {
            const value = option[valueField] ?? option.value;
            const label = option[labelField] ?? option.label ?? option.name ?? value;
            if (value === undefined || value === null) return null;
            const description = descriptionField ? option[descriptionField] : option.description;
            return {
              value: String(value),
              label: label && typeof label === 'object' ? label : String(label ?? value),
              ...(description === undefined || description === null || description === ''
                ? {}
                : {
                    description:
                      description && typeof description === 'object'
                        ? description
                        : String(description),
                  }),
              ...(field.type === 'grouped-multiselect'
                ? {
                    options: Array.isArray(option.options)
                      ? option.options
                          .filter(
                            (choice: any) =>
                              choice &&
                              typeof choice.value === 'string' &&
                              choice.value.trim() &&
                              (typeof choice.label === 'string' ||
                                (choice.label && typeof choice.label === 'object')),
                          )
                          .map((choice: any) => ({
                            value: choice.value,
                            label: choice.label,
                            ...(choice.disabled === true ? { disabled: true } : {}),
                          }))
                      : [],
                  }
                : {}),
              ...(option.disabled === true ? { disabled: true } : {}),
              ...(field.type === 'grouped-multiselect' && field.props?.defaultValuesField
                ? { defaultValues: option[field.props.defaultValuesField] }
                : {}),
            };
          }
          if (option === undefined || option === null) return null;
          return { value: String(option), label: String(option) };
        })
        .filter(Boolean) as Array<{
        label: any;
        value: string;
        description?: any;
        disabled?: boolean;
      }>;
    } else if (field.dataSource?.type === 'static') {
      fieldOptions[field.field] = field.dataSource.data || [];
    }
  }

  for (const field of normalizedFields) {
    const optionsField = field.props?.optionsField;
    if (field.type !== 'record-list' || optionsField === undefined) continue;
    const columns: RecordListColumn[] = field.props.fields;
    if (!Array.isArray(columns) || !columns.some(
      (column) => column.field === optionsField && column.type === 'select',
    )) {
      throw new Error('Record-list options must target a select column');
    }
    field.props = {
      ...field.props,
      fields: columns.map((column) => column.field === optionsField
        ? { ...column, options: fieldOptions[field.field] ?? [] }
        : column),
    };
  }

  if (snapshot.presentation?.summary) {
    snapshot.presentation.summary.items = await Promise.all(
      snapshot.presentation.summary.items.map(async (item) => {
        if (!item.dictCode || item.value === '—') return item;
        const choice = (await loadDictionary(item.dictCode)).find(
          (option) => option.value === item.value,
        );
        return {
          ...item,
          value: choice
            ? feedback.locale === undefined && typeof choice.label === 'object'
              ? { ...choice.label }
              : getLocalizedText(choice.label, feedback.locale, feedback.t)
            : '—',
        };
      }),
    );
  }
  if (aborted()) throw new ActionCancelledError();

  // Build default values from field configs
  const defaults: Record<string, any> = {};
  for (const field of normalizedFields) {
    if (field.defaultValue !== undefined) {
      const resolvedDefaultValue = options.bindingsResolved
        ? field.defaultValue
        : resolveInputDefaultValue(field.defaultValue, runtimeContext);
      if (field.type === 'multiselect') {
        const raw = resolvedDefaultValue;
        if (Array.isArray(raw)) {
          defaults[field.field] = raw.map(String).filter(Boolean);
        } else if (typeof raw === 'string' && raw.trim()) {
          try {
            const parsed = raw.trim().startsWith('[') ? JSON.parse(raw) : raw.split(',');
            defaults[field.field] = Array.isArray(parsed)
              ? parsed.map((value) => String(value).trim()).filter(Boolean)
              : [];
          } catch {
            defaults[field.field] = raw
              .split(',')
              .map((value: string) => value.trim())
              .filter(Boolean);
          }
        } else {
          defaults[field.field] = [];
        }
      } else if (field.type === 'checkbox') {
        defaults[field.field] = resolvedDefaultValue === true || resolvedDefaultValue === 'true';
      } else {
        defaults[field.field] = resolvedDefaultValue;
      }
    } else if (field.type === 'date' && field.props?.defaultToToday === true) {
      const now = new Date();
      const month = String(now.getMonth() + 1).padStart(2, '0');
      const day = String(now.getDate()).padStart(2, '0');
      defaults[field.field] = `${now.getFullYear()}-${month}-${day}`;
    } else if (field.type === 'select' && field.props?.selectOnlyOption === true) {
      const choices = fieldOptions[field.field] ?? [];
      const only = choices.length === 1 ? choices[0] : undefined;
      if (only && !only.disabled && only.value != null && String(only.value).trim()) {
        defaults[field.field] = only.value;
      }
    } else if (field.type === 'grouped-multiselect' && field.props?.defaultValuesField) {
      const groupField = field.props.groupField || 'group';
      const valuesField = field.props.valuesField || 'values';
      defaults[field.field] = (fieldOptions[field.field] || []).map((group) => {
        const values = group.defaultValues;
        const eligible = new Set(
          (group.options || []).filter((choice) => !choice.disabled).map((choice) => choice.value),
        );
        if (
          !Array.isArray(values) ||
          values.some((value) => typeof value !== 'string' || !eligible.has(value)) ||
          new Set(values).size !== values.length ||
          (group.disabled && values.length > 0)
        ) {
          throw new Error(`Invalid grouped defaults for ${field.field}`);
        }
        return { [groupField]: group.value, [valuesField]: [...values] };
      });
    }
  }

  return new Promise<Record<string, any>>((resolve, reject) => {
    const requestId = ++nextPromptRequestId;
    // Plain dialog.form/legacy collectors have no result channel and still close.
    const submission =
      snapshot.presentation?.waitForResult === true ? submissionFeedback : undefined;
    submission?.attach(requestId, signals, () => cancelCurrentFormDialog(requestId));
    let settled = false;
    const cleanup = () => signals.forEach((value) => value.removeEventListener('abort', onAbort));
    const finish = (submitted: boolean, formData: Record<string, any> = {}) => {
      if (settled) return;
      if (submitted && submission && !submission.submit()) return;
      settled = true;
      cleanup();
      if (submitted) resolve(formData);
      else {
        submission?.dispose();
        reject(new ActionCancelledError());
      }
    };
    const onAbort = () => {
      finish(false);
      cancelCurrentFormDialog(requestId);
    };
    signals.forEach((value) => value.addEventListener('abort', onAbort, { once: true }));
    if (aborted()) {
      onAbort();
      return;
    }
    window.dispatchEvent(
      new CustomEvent('dialog:form', {
        detail: {
          requestId,
          submission,
          title: snapshot.title,
          presentation: snapshot.presentation,
          preview: preview && runPreview ? { ...preview, run: runPreview } : undefined,
          fields: normalizedFields,
          fieldOptions,
          fetchResult,
          defaults,
          submitLabel,
          onSubmit: (formData: Record<string, any>) => finish(true, formData),
          onCancel: () => finish(false),
        },
      }),
    );
  });
}

/**
 * Normalize author-provided inline options (`options: [{ value, label }]` on a
 * prompt input field) into the option shape FormDialog renders: string-coerced
 * `value`, label kept as a localized object or stringified; sibling keys
 * (description, disabled, visibleWhen, grouped `options`) pass through
 * untouched. Scalar entries become `{ value, label }` pairs.
 */
function normalizeInlinePromptOptions(options: Array<unknown>): PromptFieldOption[] {
  return options
    .map((option: any) => {
      if (option && typeof option === 'object') {
        if (option.value === undefined || option.value === null) return null;
        const label = option.label ?? option.name ?? option.value;
        return {
          ...option,
          value: String(option.value),
          label: label && typeof label === 'object' ? label : String(label ?? option.value),
        };
      }
      if (option === undefined || option === null) return null;
      return { value: String(option), label: String(option) };
    })
    .filter(Boolean) as PromptFieldOption[];
}

function normalizePromptInputField(field: Record<string, any> | string): Record<string, any> {
  // DSL sugar allows plain strings in action.inputFields ("sl_cpp_name");
  // promote them to field objects so the form dialog can bind values.
  if (typeof field === 'string') {
    return { field, label: field, type: 'text' };
  }
  const declaredType = String(field.type || 'text').toLowerCase();
  const type = ['string', 'varchar', 'char'].includes(declaredType)
    ? 'text'
    : ['integer', 'int', 'long', 'decimal', 'double', 'float'].includes(declaredType)
      ? 'number'
      : ['enum', 'dict', 'dictionary'].includes(declaredType)
        ? 'select'
        : declaredType;
  if (type === 'reference') {
    validReferenceConfig(field.props);
    if (field.props.multiple || field.props.selectionFields || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(field.field))
      throw new Error('A single reference must bind one field');
  }
  const dictCode = typeof field.dictCode === 'string' ? field.dictCode.trim() : '';
  return {
    ...field,
    type,
    ...(dictCode && !field.dataSource
      ? {
          dataSource: {
            type: 'api',
            endpoint: `/api/meta/dict/by-code/${encodeURIComponent(dictCode)}/data`,
            valueField: 'value',
            labelField: 'label',
          },
        }
      : {}),
  };
}

function resolveInputDefaultValue(
  value: unknown,
  runtimeContext: Record<string, unknown>,
): unknown {
  if (typeof value !== 'string') return value;
  const exact = value.match(/^\$\{([^}]+)\}$/);
  if (exact) return readInputPath(runtimeContext, exact[1]);
  return value.replace(/\$\{([^}]+)\}/g, (_match, path) => {
    const resolved = readInputPath(runtimeContext, path);
    return resolved === undefined || resolved === null ? '' : String(resolved);
  });
}

function readInputPath(source: unknown, path: string): unknown {
  if (!source || typeof source !== 'object') return undefined;
  return path.split('.').reduce<unknown>((current, segment) => {
    if (!current || typeof current !== 'object') return undefined;
    return (current as Record<string, unknown>)[segment];
  }, source);
}

/**
 * dialog.form - Display a dynamic form dialog
 *
 * Renders a modal form with configurable fields (via promptInputForm/FormDialog).
 * On submit, stores collected form values in stateManager under form.{fieldName}
 * keys for subsequent handler steps. See also command.execute's `inputFields` sugar
 * for the common "click button → small form → submit command" pattern.
 *
 * DSL format:
 * {
 *   "action": "dialog.form",
 *   "args": {
 *     "title": "Mount to Menu",
 *     "fields": [
 *       { "field": "parentMenu", "label": "Parent Menu", "type": "select",
 *         "required": true, "dataSource": { "type": "api", "endpoint": "/api/..." } },
 *       { "field": "orderNo", "label": "Sort Order", "type": "number", "defaultValue": 10 }
 *     ]
 *   }
 * }
 */
actionRegistry.register(
  'dialog.form',
  async ({ args, stateManager, scopeId, fetchResult, expressionContext, t, locale }) => {
    if (!args?.fields) {
      console.error('[ActionRegistry] dialog.form: missing fields in args');
      return;
    }
    const formData = await promptInputForm(
      args.fields,
      args.title,
      fetchResult,
      args.submitLabel,
      (expressionContext as Record<string, unknown> | undefined) ?? {},
      { t, locale },
      args.presentation,
    );
    // Store form values in stateManager under form.{fieldName}
    if (stateManager && scopeId) {
      Object.entries(formData).forEach(([key, value]) => {
        stateManager.updateForm(scopeId, key, value);
      });
    }
  },
);

/**
 * event.emit - Dispatch a custom DOM event
 *
 * Fires a CustomEvent on window, allowing cross-component communication.
 * Used for decoupled side-effects like refreshing the sidebar menu
 * after a dashboard is mounted/unmounted.
 *
 * DSL format:
 * { "action": "event.emit", "args": { "event": "menu:refresh" } }
 */
actionRegistry.register('event.emit', ({ args }) => {
  const eventName = args?.event;
  if (!eventName) {
    console.error('[ActionRegistry] event.emit: missing event name in args');
    return;
  }
  window.dispatchEvent(new CustomEvent(eventName, { detail: args }));
});

/**
 * noop - 空操作
 */
actionRegistry.register('noop', () => {
  // 什么也不做
});

// ============================================
// 注册表单和状态管理动作
// ============================================

/**
 * form.validate - 表单验证
 * 验证所有表单字段，如果有错误则抛出异常
 *
 * P0-2 更新: 从 getAllFormFields() 获取字段信息
 */
actionRegistry.register(
  'form.validate',
  async ({ stateManager, scopeId, args, showToast, getAllFormFields, t }) => {
    if (!stateManager || !scopeId) {
      console.error('[ActionRegistry] form.validate: missing stateManager or scopeId');
      return;
    }

    const context = stateManager.getContext(scopeId);
    const errors: Record<string, string> = {};

    // 获取表单数据
    const formData = context.form || {};

    // P0-2: 优先使用 getAllFormFields()，fallback 到 args.fields
    const fields = getAllFormFields ? getAllFormFields() : args?.fields || [];

    // 验证每个字段
    for (const field of fields) {
      if (!field.validation || field.validation.length === 0) continue;

      const value = formData[field.field];

      for (const rule of field.validation) {
        const error = validateField(value, rule, field, context);
        if (error) {
          errors[field.field] = error;
          break; // 只显示第一个错误
        }
      }
    }

    // 如果有错误，抛出异常停止流程
    if (Object.keys(errors).length > 0) {
      const errorMessages = Object.entries(errors)
        .map(([field, message]) => `${field}: ${message}`)
        .join('\n');

      // 显示错误提示
      const validationFailedMsg = t?.('common.validation.failed') || 'Form validation failed';
      showToast?.(`${validationFailedMsg}:\n${errorMessages}`, 'error');

      throw new Error('Form validation failed');
    }
  },
);

/**
 * form.reset - 重置表单
 * 清空表单数据，恢复到初始状态
 */
actionRegistry.register('form.reset', ({ stateManager, scopeId }) => {
  if (!stateManager || !scopeId) {
    console.error('[ActionRegistry] form.reset: missing stateManager or scopeId');
    return;
  }

  stateManager.resetForm(scopeId);
});

/** Explicitly replace declared form fields using evaluated values; other fields stay intact. */
actionRegistry.register(
  'form.set',
  ({ stateManager, scopeId, args, expressionEvaluator, expressionContext }) => {
    if (!stateManager || !scopeId || !args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error('form.set requires a scoped form and field values');
    }
    const entries = Object.entries(args);
    if (
      entries.some(
        ([key]) => !key.trim() || ['__proto__', 'prototype', 'constructor'].includes(key),
      )
    ) {
      throw new Error('form.set contains an invalid field key');
    }
    const values =
      expressionEvaluator && expressionContext
        ? expressionEvaluator.evaluateObject(args, expressionContext)
        : args;
    if (Object.values(values).some((value) => value === undefined)) {
      throw new Error('form.set contains an unresolved field value');
    }
    Object.entries(values).forEach(([key, value]) => stateManager.updateForm(scopeId, key, value));
  },
);

function resolveRequestKeyArgs(context: ActionContext): Record<string, any> | undefined {
  const { args, expressionEvaluator, expressionContext } = context;
  if (!args || typeof args.field !== 'string' || !expressionEvaluator || !expressionContext)
    return args;
  return { ...args, field: expressionEvaluator.evaluateTemplate(args.field, expressionContext) };
}

/** Allocate one domain request key in the existing scoped state, never per click. */
actionRegistry.register('state.ensureRequestKey', (context) => {
  const { stateManager, scopeId, requestKeySession } = context;
  const args = resolveRequestKeyArgs(context);
  if (
    !stateManager ||
    !scopeId ||
    !stateManager.getScope(scopeId) ||
    !args ||
    Object.keys(args).some((key) => !['field', 'persistence'].includes(key)) ||
    typeof args.field !== 'string' ||
    (args.persistence !== undefined && args.persistence !== 'session') ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(args.field) ||
    ['__proto__', 'prototype', 'constructor'].includes(args.field)
  )
    throw new Error('state.ensureRequestKey requires a scoped field');
  const current = stateManager.getContext(scopeId).state[args.field];
  if (args.persistence === 'session') {
    if (!requestKeySession) throw new Error('Authenticated request key identity is unavailable');
    stateManager.updateState(scopeId, args.field, requestKeySession.ensure(args.field, current));
    return;
  }
  if (current !== undefined && current !== null) {
    if (
      typeof current !== 'string' ||
      !current.length ||
      current.length > 128 ||
      current.trim() !== current ||
      /[\x00-\x1f\x7f]/.test(current)
    )
      throw new Error('Invalid existing request key');
    return;
  }
  if (typeof globalThis.crypto?.randomUUID !== 'function')
    throw new Error('Secure request key generation is unavailable');
  const key = globalThis.crypto.randomUUID();
  stateManager.updateState(scopeId, args.field, key);
});

/** Restore only an existing authenticated session UUID; never allocate or persist one. */
actionRegistry.register('state.peekRequestKey', (context) => {
  const { stateManager, scopeId, requestKeySession } = context;
  const args = resolveRequestKeyArgs(context);
  if (
    !stateManager ||
    !scopeId ||
    !stateManager.getScope(scopeId) ||
    !args ||
    Object.keys(args).length !== 2 ||
    Object.keys(args).some((key) => !['field', 'persistence'].includes(key)) ||
    typeof args.field !== 'string' ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(args.field) ||
    ['__proto__', 'prototype', 'constructor'].includes(args.field) ||
    args.persistence !== 'session'
  )
    throw new Error('Invalid request key peek');
  if (!requestKeySession) throw new Error('Authenticated request key identity is unavailable');
  const restored = requestKeySession.peek(
    args.field,
    stateManager.getContext(scopeId).state[args.field],
  );
  stateManager.updateState(scopeId, args.field, restored);
});

/** Explicit completion/next-attempt transition; ordinary state.set never clears persisted intent. */
actionRegistry.register('state.clearRequestKey', (context) => {
  const { stateManager, scopeId, requestKeySession } = context;
  const args = resolveRequestKeyArgs(context);
  if (
    !stateManager ||
    !scopeId ||
    !stateManager.getScope(scopeId) ||
    !args ||
    Object.keys(args).some((key) => !['field', 'persistence'].includes(key)) ||
    typeof args.field !== 'string' ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(args.field) ||
    ['__proto__', 'prototype', 'constructor'].includes(args.field) ||
    (args.persistence !== undefined && args.persistence !== 'session')
  )
    throw new Error('Invalid request key clear');
  if (args.persistence === 'session') {
    if (!requestKeySession) throw new Error('Authenticated request key identity is unavailable');
    requestKeySession.clear(args.field, stateManager.getContext(scopeId).state[args.field]);
  }
  stateManager.updateState(scopeId, args.field, null);
});

/**
 * state.set - 设置状态
 * 更新指定作用域的状态值
 */
actionRegistry.register('state.set', ({ stateManager, scopeId, args, expressionEvaluator, expressionContext }) => {
  if (!stateManager || !scopeId) {
    console.error('[ActionRegistry] state.set: missing stateManager or scopeId');
    return;
  }

  if (!args) {
    console.error('[ActionRegistry] state.set: missing args');
    return;
  }

  // Resolve the complete snapshot once, retaining numeric, boolean and object values.
  // Storing templates would turn later arithmetic or native versions into NaN.
  const values = expressionEvaluator && expressionContext
    ? expressionEvaluator.evaluateObject(args, expressionContext)
    : args;
  Object.entries(values).forEach(([key, value]) => {
    stateManager.updateState(scopeId, key, value);
  });
});

/**
 * api.request - API 请求
 * 执行 HTTP 请求并返回结果
 *
 * P0-2 更新: 支持 Step 级别参数和表达式求值
 * - 优先使用 stepEndpoint, stepMethod, stepBody, stepParams
 * - 如果提供了 expressionEvaluator，先求值表达式
 * - Fallback 到 args 中的参数
 */
actionRegistry.register(
  'api.request',
  async ({
    args,
    requestKeySession,
    fetchResult,
    t,
    locale,
    stateManager,
    scopeId,
    stepEndpoint,
    stepMethod,
    stepBody,
    stepParams,
    stepTarget,
    expressionEvaluator,
    expressionContext,
  }) => {
    if (!fetchResult) {
      console.error('[ActionRegistry] api.request: fetchResult not provided');
      return;
    }

    // P0-2: 构建请求参数，优先使用 step 级别参数
    let endpoint = stepEndpoint || args?.endpoint;
    let method = stepMethod || args?.method || 'get';
    let body = stepBody || args?.body;
    let params = stepParams || args?.params;
    const target = stepTarget || args?.target;

    // P0-2: 如果提供了表达式求值器，求值表达式
    if (expressionEvaluator && expressionContext) {
      if (endpoint) {
        endpoint = expressionEvaluator.evaluateTemplate(endpoint, expressionContext);
      }
      // 处理 body: 支持字符串模板 {{state.form}} 和对象
      if (body) {
        if (typeof body === 'string') {
          // 字符串模板如 "{{state.form}}" 需要使用 bind 来获取值
          const trimmed = body.trim();
          if (trimmed.startsWith('{{') && trimmed.endsWith('}}')) {
            const bindResult = expressionEvaluator.bind(body, expressionContext);
            // bind 返回 { path, value }，取 value；如果 value 是 undefined，尝试直接从 context 获取
            if (bindResult?.value !== undefined) {
              body = bindResult.value;
            } else if (bindResult?.path) {
              // 尝试从 context 中直接获取路径值
              const path = bindResult.path;
              const parts = path.split('.');
              let value: any = expressionContext;
              for (const part of parts) {
                value = value?.[part];
              }
              body = value;
            }
          } else if (trimmed.includes('${')) {
            // ${} 格式的表达式
            body = expressionEvaluator.evaluate(body, expressionContext);
          }
        } else if (typeof body === 'object') {
          body = expressionEvaluator.evaluateObject(body, expressionContext);
        }
      }
      if (params && typeof params === 'object') {
        params = expressionEvaluator.evaluateObject(params, expressionContext);
      }
    }

    if (!endpoint) {
      console.error('[ActionRegistry] api.request: missing endpoint');
      return;
    }

    try {
      // FetchOptions 使用 params 作为请求数据：
      // - GET 请求：params 作为 query string
      // - POST/PUT/PATCH 请求：params 作为 request body
      // 合并 body 和 params，body 优先（POST 请求的主要数据）
      const requestParams = body ?? params;
      const releaseRejectedRequest = captureRejectedRequestRelease(
        args?.releaseRequestKeyOnRejection, stateManager, scopeId, requestKeySession,
        method, requestParams,
      );

      const result = await fetchResult(endpoint, {
        method,
        params: requestParams,
      });

      // A rejected API response must abort the flow before any state update
      // or subsequent success feedback. HTTP success alone is insufficient.
      if (!ResultHelper.isSuccess(result)) {
        releaseRejectedRequest(result);
        const fallback = translateOrFallback(
          t,
          'message.operation.failed',
          locale?.toLowerCase().startsWith('zh') ? '操作失败' : 'Operation failed',
        );
        throw new Error(resolveCommandErrorMessage(result, '', t, locale, fallback));
      }

      // 如果指定了 target，将结果保存到状态中
      if (target && stateManager && scopeId) {
        stateManager.updateState(scopeId, target, result.data);
      }

      return result.data;
    } catch (error) {
      console.error('[ActionRegistry] api.request error:', error);
      throw error;
    }
  },
);

export function downloadBase64CommandArtifact(value: any): boolean {
  let artifact = value;
  for (let depth = 0; depth < 4; depth += 1) {
    if (
      artifact &&
      typeof artifact === 'object' &&
      typeof artifact.contentBase64 !== 'string' &&
      artifact.data &&
      typeof artifact.data === 'object'
    ) {
      artifact = artifact.data;
    } else {
      break;
    }
  }
  if (
    typeof document === 'undefined' ||
    typeof artifact?.contentBase64 !== 'string' ||
    typeof artifact?.fileName !== 'string'
  )
    return false;
  const binary = atob(artifact.contentBase64);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const blob = new Blob([bytes], { type: artifact.contentType || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return true;
}

/**
 * command.execute - Execute a DSL command from an ActionFlow.
 *
 * This is intentionally thin: it uses the same command-engine endpoint as
 * useActionHandler and lets DSL pages compose dialog.form -> command.execute
 * without adding page-specific React code.
 */
actionRegistry.register(
  'command.execute',
  async ({
    args: originalArgs,
    fetchResult,
    token,
    expressionEvaluator,
    expressionContext,
    t,
    locale,
  }) => {
    const remoteInput = originalArgs?.inputFieldsSource !== undefined;
    const args = remoteInput ? snapshotCommandInputValue(originalArgs) : originalArgs;
    const inputContext = remoteInput
      ? snapshotCommandInputValue(expressionContext ?? {})
      : (expressionContext ?? {});
    if (!fetchResult) {
      console.error('[ActionRegistry] command.execute: fetchResult not provided');
      return;
    }

    const command = args?.command;
    if (!command) {
      console.error('[ActionRegistry] command.execute: missing command');
      return;
    }

    let targetRecordPid = args?.targetRecordPid;
    let payload = args?.payload || {};
    let operationType = args?.operationType;
    let expectedVersion = args?.expectedVersion;

    if (expressionEvaluator && expressionContext) {
      if (typeof targetRecordPid === 'string') {
        targetRecordPid = expressionEvaluator.evaluateTemplate(targetRecordPid, expressionContext);
      }
      if (payload && typeof payload === 'object') {
        payload = expressionEvaluator.evaluateObject(payload, expressionContext);
      }
      if (typeof expectedVersion === 'string') {
        expectedVersion = expressionEvaluator.evaluateTemplate(expectedVersion, expressionContext);
      }
      if (typeof operationType === 'string') {
        operationType = expressionEvaluator.evaluateTemplate(operationType, expressionContext);
      }
    }

    let validatedVersion: number | undefined;
    if (args?.expectedVersion !== undefined) {
      const version =
        typeof expectedVersion === 'number' || typeof expectedVersion === 'string'
          ? String(expectedVersion).trim() === ''
            ? NaN
            : Number(expectedVersion)
          : NaN;
      if (!Number.isSafeInteger(version) || version < 0) {
        throw new Error(
          translateOrFallback(t, 'error.data_load_failed', 'Unable to load the current record'),
        );
      }
      validatedVersion = version;
    }

    mergeCommandInputPayload(payload, {}, args?.inputFieldsPayloadKey);
    const submissionFeedback = createPromptSubmissionFeedback({ t, locale });
    let inputFields = args?.inputFields,
      inputSignal: AbortSignal | undefined;
    try {
      if (remoteInput) {
        const source = expressionEvaluator
          ? expressionEvaluator.evaluateObject(args?.inputFieldsSource, inputContext)
          : args?.inputFieldsSource;
        const loaded = await loadCommandInputSource(source, payload, fetchResult, {
          staticFields: args?.inputFields,
          token,
          t,
          locale,
        });
        inputFields = loaded.fields;
        payload = loaded.payload;
        inputSignal = loaded.signal;
        mergeCommandInputPayload(payload, {}, args?.inputFieldsPayloadKey);
      }
      // inputFields sugar: pop a small form (reusing FormDialog) to collect a few
      // fields, then merge the collected values into the command payload. Lets a DSL
      // page express "click button → small form → submit command" in one action,
      // without a page-specific React component. User cancel aborts (no submit).
      if (Array.isArray(inputFields) && inputFields.length > 0) {
        const collected = await promptInputForm(
          inputFields,
          args?.inputFieldsTitle,
          fetchResult,
          args?.inputFieldsSubmitLabel,
          inputContext,
          { t, locale },
          args.inputFieldsPresentation,
          inputSignal,
          submissionFeedback,
          { bindingsResolved: remoteInput },
        );
        payload = mergeCommandInputPayload(payload, collected, args?.inputFieldsPayloadKey);
      }

      const body: Record<string, any> = {
        ...buildCommandTargetParams(targetRecordPid ?? targetRecordPid),
        payload,
      };
      if (operationType) {
        body.operationType = String(operationType).toUpperCase();
      }

      if (validatedVersion !== undefined) body.expectedVersion = validatedVersion;
      if (args?.idempotent === true) body.clientRequestId = crypto.randomUUID();

      const result = await fetchResult(`/api/meta/commands/execute/${command}`, {
        method: 'post',
        params: body,
        token,
      });

      if (!ResultHelper.isSuccess(result)) {
        throw commandExecutionError(result, command, t, locale);
      }

      submissionFeedback.completeResult(result);
      downloadBase64CommandArtifact(result.data);

      return result.data;
    } catch (error) {
      submissionFeedback.fail(error);
      throw error;
    } finally {
      submissionFeedback.finalize();
    }
  },
);

// ============================================
// 辅助函数
// ============================================

/**
 * 验证单个字段
 */
function validateField(value: any, rule: any, field: any, context: any): string | null {
  const t = context.t || ((key: string) => key);

  switch (rule.type) {
    case 'required':
      if (value === undefined || value === null || value === '') {
        return typeof rule.message === 'string' && rule.message.startsWith('$i18n:')
          ? t(rule.message.substring(7))
          : rule.message ||
              buildRequiredFieldMessage(field.label || field.field, {
                dataType: field.dataType || field.type,
                component: field.component || field.type,
                locale: context.locale,
                t,
              });
      }
      break;

    case 'email':
      if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        return typeof rule.message === 'string' && rule.message.startsWith('$i18n:')
          ? t(rule.message.substring(7))
          : rule.message || 'Invalid email format';
      }
      break;

    case 'pattern':
      if (value && rule.pattern) {
        try {
          if (!new RegExp(rule.pattern).test(value)) {
            return typeof rule.message === 'string' && rule.message.startsWith('$i18n:')
              ? t(rule.message.substring(7))
              : rule.message || 'Invalid format';
          }
        } catch (e) {
          console.error(`[validateField] Invalid regex pattern: ${rule.pattern}`, e);
          return 'Invalid validation pattern';
        }
      }
      break;

    case 'min':
      if (value !== undefined && value !== null) {
        const numValue = typeof value === 'number' ? value : parseFloat(value);
        if (!isNaN(numValue) && numValue < rule.min) {
          return typeof rule.message === 'string' && rule.message.startsWith('$i18n:')
            ? t(rule.message.substring(7))
            : rule.message || `Value must be at least ${rule.min}`;
        }
      }
      break;

    case 'max':
      if (value !== undefined && value !== null) {
        const numValue = typeof value === 'number' ? value : parseFloat(value);
        if (!isNaN(numValue) && numValue > rule.max) {
          return typeof rule.message === 'string' && rule.message.startsWith('$i18n:')
            ? t(rule.message.substring(7))
            : rule.message || `Value must be at most ${rule.max}`;
        }
      }
      break;

    case 'minLength':
      if (value && value.length < rule.minLength) {
        return typeof rule.message === 'string' && rule.message.startsWith('$i18n:')
          ? t(rule.message.substring(7))
          : rule.message || `Minimum length is ${rule.minLength}`;
      }
      break;

    case 'maxLength':
      if (value && value.length > rule.maxLength) {
        return typeof rule.message === 'string' && rule.message.startsWith('$i18n:')
          ? t(rule.message.substring(7))
          : rule.message || `Maximum length is ${rule.maxLength}`;
      }
      break;

    default:
      console.warn(`Unknown validation rule type: ${rule.type}`);
  }

  return null;
}

// ============================================
// UI Actions
// ============================================

/**
 * ui.openContainer - 打开容器（抽屉、对话框等）
 *
 * 临时实现：当 target 为 drawer.form 时，跳转到对应的新建/编辑页面
 * 未来应该实现真正的抽屉 UI
 *
 * DSL 格式: {"action": "ui.openContainer", "target": "drawer.form", "args": {"mode": "create"}}
 * - target: step 级别属性，通过 stepTarget 传入
 * - args: step.args，包含 mode, id 等
 */
actionRegistry.register('ui.openContainer', ({ args, stepTarget, navigate, schema }) => {
  // target 可能在 args 中或者在 stepTarget 中
  const target = stepTarget || args?.target;
  const mode = args?.mode;
  const id = args?.id;

  if (!navigate) {
    console.error('[ActionRegistry] ui.openContainer requires navigate function');
    return;
  }

  // 从 schema 中获取 modelCode，或从 schema.id 解析（格式: "list.modelCode" 或 "form.modelCode"）
  let modelCode = schema?.modelCode;
  if (!modelCode && schema?.id) {
    // schema.id 格式通常是 "list.test2" 或 "form.store"
    const parts = schema.id.split('.');
    if (parts.length >= 2) {
      modelCode = parts[1];
    }
  }

  if (!modelCode) {
    console.error(
      '[ActionRegistry] ui.openContainer requires schema.modelCode or parseable schema.id',
    );
    return;
  }

  // 根据 target 和 mode 决定跳转路径
  if (target === 'drawer.form' || target === 'form') {
    if (mode === 'create') {
      navigate(`/p/${modelCode}/new`);
    } else if (mode === 'edit' && id) {
      navigate(`/p/${modelCode}/edit/${id}`);
    } else {
      console.warn('[ActionRegistry] ui.openContainer: unknown mode for form target:', mode);
    }
  } else if (target === 'drawer.detail' || target === 'detail') {
    if (id) {
      navigate(`/p/${modelCode}/view/${id}`);
    } else {
      console.warn('[ActionRegistry] ui.openContainer: detail target requires id');
    }
  } else {
    console.warn('[ActionRegistry] ui.openContainer: unknown target:', target);
  }
});

/**
 * ui.closeContainer - 关闭容器
 */
actionRegistry.register('ui.closeContainer', ({ navigate }) => {
  // 临时实现：返回上一页
  if (navigate) {
    navigate(-1 as any);
  }
});

// ============================================
// 通知动作
// ============================================

/**
 * notify - 发送通知到指定 channel
 *
 * DSL 格式:
 * {
 *   "action": "notify",
 *   "channel": "dataSource",
 *   "payload": { "id": "ds_modelCodeList", "event": "reload" }
 * }
 *
 * 支持的 channel:
 * - dataSource: 通知数据源执行操作（reload, clear 等）
 */
actionRegistry.register('notify', async ({ args, dataSourceManager }) => {
  const channel = args?.channel;
  const payload = args?.payload;

  if (!channel) {
    console.warn('[ActionRegistry] notify: missing channel');
    return;
  }

  switch (channel) {
    case 'dataSource':
      if (!dataSourceManager) {
        console.warn('[ActionRegistry] notify: dataSourceManager not available');
        return;
      }

      const { id, event } = payload || {};
      if (!id) {
        console.warn('[ActionRegistry] notify: missing payload.id for dataSource channel');
        return;
      }

      if (event === 'reload') {
        await dataSourceManager.reload(id);
      } else {
        console.warn('[ActionRegistry] notify: unknown event for dataSource channel:', event);
      }
      break;

    default:
      console.warn('[ActionRegistry] notify: unknown channel:', channel);
  }
});
