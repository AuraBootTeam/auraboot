import { currentFormDialogScope } from '~/framework/meta/runtime/actions/formDialogLifecycle';
import {
  commandBusinessRejectionError,
  createPromptSubmissionFeedback,
  deviceCaptureMessage,
} from '~/framework/meta/runtime/actions/promptSubmissionFeedback';
import {
  CommandExecutionError,
  commandExecutionError,
} from '~/framework/meta/utils/commandExecutionError';
import {
  commandRequestMetadata,
  completeCommandRequestIdentity,
  commandPolicyFor,
  projectCommandPayload,
  type CommandRequestIdentity,
} from '~/framework/meta/utils/commandRequestPolicy';
import { resolveCommandErrorMessage } from '~/framework/meta/utils/commandResponseErrors';
import { useActionTriggerFocus } from '~/hooks/useActionTriggerFocus';
import { ActionCancelledError } from '~/framework/meta/runtime/actions/ActionCancelledError';
/**
 * useActionHandler - 统一的 Action 处理 Hook (重构版本)
 *
 * 用于列表页、新建页、编辑页等所有动态页面的按钮操作处理
 *
 * 功能：
 * 1. 支持 ActionRegistry.execute() (Priority 1 - for built-in actions like search, reset)
 * 2. 支持 SchemaRuntime.executeHandler() (Priority 2 - for custom ActionFlow)
 * 3. 自动错误处理和 loading 状态管理
 * 4. 灵活的上下文传递
 *
 * 优先级逻辑 (2025-12-03 更新):
 * - Priority 1: 检查 ActionRegistry 是否有 built-in action (handler 或 code)
 * - Priority 2: 如果有 handler 定义，使用 SchemaRuntime 执行 ActionFlow
 * - Priority 3: 未找到处理器，输出警告
 *
 * 重构历史:
 * - 2025-12-03 (P1-1): 提取 executeSchemaHandler 和 executeRegistryAction 为独立模块
 * - 2025-12-03: 调整优先级，built-in actions 优先于 SchemaRuntime
 * - 简化 useActionHandler 为协调层，委托给专门的执行器
 * - 提高代码可测试性和可维护性
 *
 * 虽然不需要修改，但建议遵循以下命名约定：
 * Built-in actions（使用 ActionRegistry）：
 *     直接使用 action 名称："handler": "search", "handler": "reset"
 *     或省略 handler，只用 code："code": "search"
 * Custom ActionFlow（使用 SchemaRuntime）：
 *    使用描述性名称："handler": "openCreateForm", "handler": "deleteSingleStore"
 *   确保在 DSL 的 handlers 中定义对应的流程
 *
 * 使用示例：
 * ```typescript
 * const { handleAction, loading, error } = useActionHandler({
 *   runtime,
 *   navigate,
 *   tableName,
 *   context: {
 *     loadData,
 *     filters,
 *     setFilters,
 *     pagination,
 *     setPagination,
 *   },
 *   dataSourceManager,
 *   locale,
 *   t,
 *   token,
 * });
 * ```
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import { useDetailModal } from '~/framework/meta/rendering/pages/detail/DetailModalProvider';
import { useProtectedFilePreview } from '~/framework/meta/rendering/components/ProtectedFilePreviewProvider';
import FILE_PREVIEW_TEXT from '~/framework/meta/rendering/components/ProtectedFilePreviewProvider.i18n.json';
import { resolveDetailModalTarget } from '~/framework/meta/rendering/pages/detail/detailModalTarget';
import {
  downloadWithAuth,
  resolveCommandFileDownload,
} from '~/framework/meta/utils/commandDownload';
import type { ButtonConfig } from '~/framework/meta/schemas/types';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import type { DataSourceManager } from '~/framework/meta/runtime/data-pipeline/DataSourceManager';
import { executeSchemaHandler } from '~/framework/meta/hooks/executeSchemaHandler';
import { executeRegistryAction } from '~/framework/meta/hooks/executeRegistryAction';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import { ExpressionParser } from '~/framework/meta/runtime/expression/parser';
import { createExpressionContext } from '~/framework/meta/runtime/expression/context';
import { resolveConfirmDialog } from '~/framework/meta/utils/i18nResolver';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import { confirmDialog } from '~/utils/confirmDialog';
import { normalizeAction, normalizeButtonProps } from '~/framework/meta/utils/normalizeAction';
import {
  pickFile,
  uploadCommandFile,
  resolvePromptUploadAccept,
  resolvePromptUploadFeedbackMode,
  resolvePromptUploadFile,
  resolvePromptUploadReviewPayload,
  resolvePromptUploadKey,
  resolvePromptUploadFilenameKey,
} from '~/framework/meta/utils/promptUpload';
import {
  downloadBase64CommandArtifact,
  promptInputForm,
} from '~/framework/meta/runtime/actions/ActionRegistry';
import { resolvePageTargetPath } from '~/framework/meta/runtime/actions/resolvePageTarget';
import type { AsyncTask } from '~/framework/meta/rendering/components/AsyncTaskProgressModal';
import { useAsyncTaskModalSink } from '~/framework/meta/rendering/components/AsyncTaskModalContext';
import {
  buildCommandTargetParams,
  getLegacyCompatibleRecordPid,
} from '~/framework/meta/utils/publicRecordId';

// Navigate function type (compatible with react-router v7)
import type { NavigateFunction as RouterNavigateFunction } from 'react-router';
type NavigateFunction = RouterNavigateFunction;

function toNonBlankString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text.length > 0 ? text : undefined;
}

function toExpectedVersion(value: unknown): number | undefined {
  if (value == null || (typeof value === 'string' && value.trim().length === 0)) {
    return undefined;
  }
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : undefined;
}

function resolveTargetExpectedVersion(
  targetRecordPid: string | undefined,
  record: Record<string, any> | undefined,
): number | undefined {
  if (!targetRecordPid || !record) return undefined;
  if (getLegacyCompatibleRecordPid(record) !== targetRecordPid) return undefined;
  return toExpectedVersion(record.row_version ?? record.rowVersion);
}

/**
 * Resolve the CAS version for an existing-target mutation. Prefers the version
 * carried by the triggering row; when that row is not the command target
 * (e.g. confirming a quote line from a price-evidence row) it fetches the
 * target record so strict UPDATE/DELETE mutations always send a version.
 */
/**
 * Resolve the model that backs this page's records for a direct record read
 * (the pin-GET snapshot before command inputs). Callers holding a page schema
 * pass `recordReadModel` (route segments are page keys on custom pages and may
 * differ from the model, while /api/dynamic record reads authorize
 * `model.{pageKey}.read` against the raw URL segment). Block renderers already
 * resolve their row model into `tableName` (resolveRowActionModel), so the
 * default keeps that contract.
 */
function resolveRecordReadModel(recordReadModel: string | undefined, tableName: string): string {
  return toNonBlankString(recordReadModel) || tableName;
}

async function resolveCommandExpectedVersion(
  targetRecordPid: string | undefined,
  operationType: string | undefined,
  modelCode: string | undefined,
  record: Record<string, any> | undefined,
  token?: string,
): Promise<number | undefined> {
  const inlineVersion = resolveTargetExpectedVersion(targetRecordPid, record);
  if (inlineVersion != null) return inlineVersion;
  const normalizedOp = operationType?.toUpperCase();
  if (!targetRecordPid || !modelCode) return undefined;
  if (normalizedOp !== 'UPDATE' && normalizedOp !== 'DELETE') return undefined;
  const result = await fetchResult(
    `/api/dynamic/${encodeURIComponent(modelCode)}/${encodeURIComponent(targetRecordPid)}`,
    { method: 'get', token },
  );
  if (!ResultHelper.isSuccess(result)) return undefined;
  const payload = (result as any)?.data?.data ?? (result as any)?.data ?? null;
  return toExpectedVersion(payload?.row_version ?? payload?.rowVersion);
}

function readPath(source: unknown, path: string): unknown {
  if (!source || typeof source !== 'object') return undefined;
  return path.split('.').reduce<unknown>((current, segment) => {
    if (!current || typeof current !== 'object') return undefined;
    return (current as Record<string, unknown>)[segment];
  }, source);
}

function resolveRuntimeTemplate(value: unknown, runtimeContext: Record<string, unknown>): unknown {
  if (typeof value !== 'string') return value;
  const exact = value.trim().match(/^\$\{(.+)\}$/);
  if (exact) return readPath(runtimeContext, exact[1]);
  return value.replace(/\$\{([^}]+)\}/g, (_match, path) =>
    String(readPath(runtimeContext, path) ?? ''),
  );
}

export function resolveCommandOperationType(
  explicitOperationType: string | undefined,
  semanticActionText: string,
  explicitDownload: boolean,
  targetRecordPid: string | undefined,
): string | undefined {
  return (
    explicitOperationType ||
    (semanticActionText.includes('delete')
      ? 'delete'
      : semanticActionText.includes('create')
        ? 'create'
        : semanticActionText.includes('update')
          ? 'update'
          : targetRecordPid && !explicitDownload
            ? 'update'
            : undefined)
  );
}

export function resolveCommandTargetRecordId(
  actionDef: Record<string, unknown>,
  runtimeContext: Record<string, unknown>,
  record: Record<string, any> | undefined,
  context: Record<string, any>,
): string | undefined {
  const explicitTarget = resolveRuntimeTemplate(actionDef.targetRecordPid, runtimeContext);
  // CREATE actions may use the current page record as input context, but it is
  // not the record being created. Keep explicit targets for fail-fast validation.
  if (toNonBlankString(actionDef.operationType)?.toUpperCase() === 'CREATE') {
    return toNonBlankString(explicitTarget);
  }
  return (
    toNonBlankString(explicitTarget) ||
    getLegacyCompatibleRecordPid(record) ||
    getLegacyCompatibleRecordPid(context.record) ||
    getLegacyCompatibleRecordPid(context.row) ||
    getLegacyCompatibleRecordPid(context.data)
  );
}

function resolveNavigationRecord(
  candidates: Array<Record<string, any> | null | undefined>,
  pageRecordPid: unknown,
  target: string,
): Record<string, any> | undefined {
  // Static card rows carry route fields rather than entity identifiers.
  // Preserve those fields before falling back to a surrounding detail record.
  const routeFields = [...target.matchAll(/\{(\w+)\}/g)]
    .map((match) => match[1])
    .filter((field) => field !== 'pid' && field !== 'id');
  const templateRecord =
    routeFields.length > 0
      ? candidates.find(
          (candidate) => candidate && routeFields.every((field) => field in candidate),
        )
      : undefined;
  if (templateRecord) return templateRecord;

  const recordWithPublicPid = candidates.find((candidate) =>
    Boolean(getLegacyCompatibleRecordPid(candidate)),
  );
  if (recordWithPublicPid) return recordWithPublicPid;

  const fallbackPid = toNonBlankString(pageRecordPid);
  return fallbackPid ? { pid: fallbackPid } : undefined;
}

function resolveCommandRefreshIds(
  actionDef: Record<string, unknown>,
  button: Record<string, unknown>,
): string[] | undefined {
  const rawRefresh = actionDef.refresh ?? actionDef.reload ?? button.refresh ?? button.reload;
  if (Array.isArray(rawRefresh)) {
    const ids = rawRefresh.map((item) => toNonBlankString(item)).filter(Boolean) as string[];
    return ids.length > 0 ? ids : undefined;
  }
  const singleId = toNonBlankString(rawRefresh);
  return singleId ? [singleId] : undefined;
}

function resolveCommandPayload(
  actionDef: Record<string, unknown>,
  runtimeContext: Record<string, unknown>,
): Record<string, any> {
  const configured = actionDef.payload;
  if (!configured || typeof configured !== 'object' || Array.isArray(configured)) {
    return {};
  }
  const context = createExpressionContext(runtimeContext);
  // Evaluate only configured DSL values, never strings returned by a record or
  // projection. Use the canonical sandbox directly so bad payload expressions
  // cannot turn into undefined fields and reach the command transport.
  const resolve = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(resolve);
    if (
      value &&
      typeof value === 'object' &&
      [Object.prototype, null].includes(Object.getPrototypeOf(value))
    ) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item)]));
    }
    return typeof value === 'string' && value.includes('${')
      ? ExpressionParser.parse(/^\s*\$\{[\s\S]+\}\s*$/.test(value) ? value.trim() : value, context)
      : value;
  };
  try {
    return resolve(configured) as Record<string, any>;
  } catch {
    throw new Error(
      getLocalizedText(
        {
          'zh-CN': '无法解析当前操作的输入，请检查选择后重试。',
          en: 'Unable to resolve the action inputs. Check your selections and try again.',
        },
        String(runtimeContext.locale || 'en-US'),
        runtimeContext.t as any,
      ),
    );
  }
}

function formatMessage(params: Record<string, any>, fallback: string): string {
  return Object.entries(params).reduce(
    (text, [paramKey, paramValue]) => text.split(`{${paramKey}}`).join(String(paramValue)),
    fallback,
  );
}

function uploadMessageFallback(
  locale: string,
  phase: 'selected' | 'uploaded' | 'completed',
): string {
  const isChinese = locale.toLowerCase().startsWith('zh');
  if (isChinese) {
    if (phase === 'selected') return '已选择 {filename}，正在上传文件...';
    if (phase === 'uploaded') return '{filename} 已上传，正在处理...';
    return '{filename} 已处理完成';
  }
  if (phase === 'selected') return '{filename} selected; uploading file...';
  if (phase === 'uploaded') return '{filename} uploaded; running action...';
  return '{filename} processed successfully';
}

function unwrapCommandResultData(commandResult: unknown): Record<string, any> {
  if (!commandResult || typeof commandResult !== 'object') return {};
  const envelope = commandResult as Record<string, any>;
  const data = envelope.data;
  return data && typeof data === 'object' ? data : envelope;
}

function buildPromptUploadCompletedMessage(
  locale: string,
  fileName: string,
  commandResult: unknown,
): string {
  const data = unwrapCommandResultData(commandResult);
  const ruleVersion = toNonBlankString(data.ruleVersion);
  const importedLines = data.importedLines;
  const status = toNonBlankString(data.status)?.toLowerCase();
  const isChinese = locale.toLowerCase().startsWith('zh');

  if (ruleVersion && importedLines != null) {
    if (isChinese) {
      const statusText = status === 'draft' ? '草稿' : '规则';
      const effectiveNote = status === 'draft' ? '；发布后生效' : '';
      return `${fileName} 已导入为${statusText} ${ruleVersion}，共 ${importedLines} 行${effectiveNote}`;
    }
    const statusText = status === 'draft' ? 'draft' : 'rule set';
    const effectiveNote = status === 'draft' ? '; publish it to take effect' : '';
    return `${fileName} imported as ${statusText} ${ruleVersion}, ${importedLines} lines${effectiveNote}`;
  }

  return formatMessage(
    { filename: fileName || 'file' },
    uploadMessageFallback(locale, 'completed'),
  );
}

type ActionToastType = 'success' | 'error' | 'warning' | 'info';
interface ExecuteCommandOptions {
  suppressAsyncSubmitToast?: boolean;
  asyncTaskLabel?: string;
  expectedVersion?: number;
  clientRequestId?: string;
  allowNetworkRetry?: () => boolean;
}

function notifyActionToast(
  showToast: ((message: string, type: ActionToastType) => void) | undefined,
  message: string,
  type: ActionToastType = 'info',
): void {
  if (showToast) {
    showToast(message, type);
    return;
  }

  if (
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function' &&
    typeof CustomEvent !== 'undefined'
  ) {
    window.dispatchEvent(
      new CustomEvent('aura:toast', {
        detail: { message, variant: type },
      }),
    );
  }
}

export { resolveCommandErrorMessage } from '~/framework/meta/utils/commandResponseErrors';

export interface UseActionHandlerOptions {
  // SchemaRuntime (可选 - 用于 ActionFlow 支持)
  runtime?: SchemaRuntime | null;

  // 路由相关
  navigate: NavigateFunction;
  tableName: string;
  /**
   * Model used for direct record reads (the pin-GET snapshot before command
   * inputs). Route segments are page keys on custom pages (e.g. wg_my_wage)
   * and may differ from the model, while /api/dynamic reads authorize
   * `model.{pageKey}.read` against the raw segment — page-level callers pass
   * `schema.modelCode` here. Defaults to tableName, which block renderers
   * already resolve to the row model (resolveRowActionModel).
   */
  recordReadModel?: string;

  // 业务上下文 (可选 - 根据页面类型提供不同的上下文)
  context?: {
    // 列表页上下文
    loadData?: (...args: any[]) => void | Promise<void>;
    /** Explicit strict read capability; a best-effort loadData promise is insufficient. */
    loadDataForReview?: () => Promise<void>;
    filters?: Record<string, any>;
    setFilters?: (filters: Record<string, any>) => void;
    pagination?: {
      current: number;
      pageSize: number;
      total: number | null;
    };
    setPagination?: (pagination: any) => void;

    // 表单页上下文
    data?: Record<string, any>;
    setData?: (data: Record<string, any>) => void;

    // 行数据 (列表操作时)
    record?: Record<string, any>;

    // 其他自定义上下文
    [key: string]: any;
  };

  // DataSource 管理器
  dataSourceManager?: DataSourceManager | null;

  // i18n
  locale: string;
  /**
   * Translator. Accepts optional fallback string returned when the key is
   * unresolved (matches `I18nContextType.t`). Callers that pass a
   * single-argument `(key) => string` are forward-compatible — the extra
   * parameter is simply ignored.
   */
  t: (key: string, params?: Record<string, any>, fallback?: string) => string;

  // 认证 token
  token?: string;

  // Toast (可选)
  showToast?: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void;

  /** The detail page renders rejected writes in its persistent alert. */
  inlineRejectionFeedback?: boolean;

  // 错误回调 (可选)
  onError?: (error: Error) => void;
}

class RejectionRefreshError extends Error {}

export interface UseActionHandlerResult {
  handleAction: (button: ButtonConfig, record?: Record<string, any>) => Promise<void>;
  loading: boolean;
  error: string | null;
  setError: (error: string | null) => void;
  /**
   * The live async task driving the progress modal. Non-null from the moment an
   * async command is dispatched until the host dismisses the modal. The host
   * (e.g. ListPageContent) renders `<AsyncTaskProgressModal task={activeTask}/>`
   * and disables the triggering button while this is non-null & non-terminal.
   */
  activeTask: AsyncTask | null;
  /** Dismiss the progress modal (clears `activeTask`). */
  clearActiveTask: () => void;
  /**
   * Execute a command directly by code, without going through the action button
   * pipeline. Exposed so callers (e.g. ReferenceCreateDialog) can fire commands
   * without needing a ButtonConfig.
   */
  executeCommand: (
    commandCode: string,
    targetRecordPid?: string,
    payload?: Record<string, any>,
    operationType?: string,
    options?: ExecuteCommandOptions,
  ) => Promise<any>;
}

/**
 * 统一的 Action 处理 Hook
 */
export function useActionHandler(options: UseActionHandlerOptions): UseActionHandlerResult {
  const {
    runtime,
    navigate,
    tableName,
    recordReadModel,
    context = {},
    dataSourceManager,
    locale,
    t,
    token,
    showToast,
    onError,
    inlineRejectionFeedback,
  } = options;
  const effectiveShowToast = showToast ?? runtime?.getShowToast?.();
  const notifyToast = useCallback(
    (message: string, type: ActionToastType = 'info') => {
      notifyActionToast(effectiveShowToast, message, type);
    },
    [effectiveShowToast],
  );

  const openDetailModal = useDetailModal();
  const openFilePreview = useProtectedFilePreview();
  const promptLifecycle = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    promptLifecycle.current = controller;
    return () => controller.abort();
  }, [token]);
  const commandIdentity = useRef<CommandRequestIdentity | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const captureTriggerFocus = useActionTriggerFocus(loading);
  const [error, setError] = useState<string | null>(null);
  // Live async task backing the progress modal (running → terminal). Kept after
  // terminal so the modal can show the final summary until the host dismisses.
  // Shared via context when a provider is present (so a command dispatched from
  // a ToolbarBlockRenderer's own hook instance surfaces in the page's single
  // modal); falls back to local state otherwise.
  const modalSink = useAsyncTaskModalSink();
  const [localTask, setLocalTask] = useState<AsyncTask | null>(null);
  const activeTask = modalSink ? modalSink.activeTask : localTask;
  const setActiveTask = modalSink ? modalSink.setActiveTask : setLocalTask;
  const clearActiveTask = useCallback(() => setActiveTask(null), [setActiveTask]);

  /**
   * Poll an async task to completion. A command declaring handlerParams.async
   * returns immediately with { async:true, taskCode }; we then poll the task
   * status endpoint (each poll is a fast GET, so no single long request trips
   * the BFF proxy timeout). Resolves with the task result data on success.
   */
  const pollAsyncTask = useCallback(
    async (taskCode: string, taskLabel?: string): Promise<any> => {
      const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
      // ~15 min cap at 1.5s intervals — generous for bulk imports.
      for (let attempt = 0; attempt < 600; attempt++) {
        const res = await fetchResult(`/api/async-tasks/${encodeURIComponent(taskCode)}`, {
          method: 'get',
          token,
        });
        if (!ResultHelper.isSuccess(res)) {
          throw new CommandExecutionError(
            (res as any).desc || (res as any).message || 'Async task status unavailable',
            res,
          );
        }
        const task = (res as any).data || {};
        const status = String(task.status || '').toLowerCase();
        const presentation = task.inputParams?.handlerParams?.taskPresentation;
        // Feed the live task into the progress modal each tick. Toast is kept as
        // a fallback for hosts that don't render the modal.
        setActiveTask({
          status,
          taskCode: task.taskCode || taskCode,
          taskType: task.taskType,
          taskName: task.taskName,
          taskLabel: taskLabel || task.taskName,
          locale,
          progress: typeof task.progress === 'number' ? task.progress : undefined,
          progressMessage: task.progressMessage,
          resultData: task.resultData,
          errorMessage: task.errorMessage,
          presentation: presentation && typeof presentation === 'object' ? presentation : undefined,
        });
        // No per-tick toast — the progress modal (or background chip) is the live
        // UI. A toast here would spam raw progress text (incl. the JSON message).
        if (TERMINAL.has(status)) {
          if (status === 'completed') return task.resultData ?? {};
          if (status === 'cancelled') throw new Error('Task cancelled');
          // Failed: the modal is already showing the failed state (set above);
          // return a sentinel instead of throwing so the error surfaces in the
          // modal rather than the page-level error boundary.
          return { __asyncFailed: true, errorMessage: task.errorMessage };
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      throw new Error('Async task timed out');
    },
    [token, setActiveTask, locale],
  );

  /**
   * Execute a command via the Command Engine API
   */
  const executeCommand = useCallback(
    async (
      commandCode: string,
      targetRecordPid?: string,
      payload?: Record<string, any>,
      operationType?: string,
      commandOptions: ExecuteCommandOptions = {},
    ) => {
      const normalizedOp = operationType?.toUpperCase();
      if ((normalizedOp === 'UPDATE' || normalizedOp === 'DELETE') && !targetRecordPid) {
        throw new Error(
          `Command ${commandCode} requires targetRecordPid when operationType=${normalizedOp}`,
        );
      }
      if (normalizedOp === 'CREATE' && targetRecordPid) {
        throw new Error(
          `Command ${commandCode} should not carry targetRecordPid when operationType=CREATE`,
        );
      }

      const body: Record<string, any> = {
        ...buildCommandTargetParams(targetRecordPid),
        payload: payload || {},
      };
      if (normalizedOp) {
        body.operationType = normalizedOp;
      }
      if (commandOptions.expectedVersion != null) {
        body.expectedVersion = commandOptions.expectedVersion;
      }
      if (commandOptions.clientRequestId) body.clientRequestId = commandOptions.clientRequestId;
      const sendCommand = () =>
        fetchResult(`/api/meta/commands/execute/${commandCode}`, {
          method: 'post',
          params: body,
          token,
        });
      let retriedNetworkFailure = false;
      const sendWithRecovery = async () => {
        const reply = await sendCommand();
        // Re-opening the form reads a different version after a lost commit. Only an opted-in
        // idempotent action can resend the original envelope, including its pinned version.
        if (
          !retriedNetworkFailure &&
          String(reply?.code).toLowerCase() === 'network_error' &&
          commandOptions.clientRequestId &&
          commandOptions.allowNetworkRetry?.()
        ) {
          retriedNetworkFailure = true;
          return sendCommand();
        }
        return reply;
      };
      let result = await sendWithRecovery();

      // Strict CAS contract (#1752): when no version was resolvable up front, a
      // CAS_VERSION_REQUIRED conflict names the target model — complete the
      // version handshake with its current row_version and retry once.
      if (
        !ResultHelper.isSuccess(result) &&
        commandOptions.expectedVersion == null &&
        targetRecordPid &&
        (result as any)?.context?.errorCode === 'CAS_VERSION_REQUIRED'
      ) {
        const conflictModel =
          (result as any)?.context?.modelCode || String(commandCode).split(':')[0];
        const recordResult = await fetchResult(
          `/api/dynamic/${encodeURIComponent(conflictModel)}/${encodeURIComponent(targetRecordPid)}`,
          { method: 'get', token },
        );
        if (ResultHelper.isSuccess(recordResult)) {
          const record = (recordResult as any)?.data?.data ?? (recordResult as any)?.data;
          const version = toExpectedVersion(record?.row_version ?? record?.rowVersion);
          if (version != null) {
            body.expectedVersion = version;
            result = await sendWithRecovery();
          }
        }
      }

      if (!ResultHelper.isSuccess(result)) {
        throw commandExecutionError(result, commandCode, t, locale);
      }

      // Async dispatch: handlerParams.async commands return immediately with a
      // taskCode; poll the task to completion so the UI reflects the real result
      // without a single long request (which would hit the BFF 30s timeout).
      // The command engine wraps the handler result one level deep:
      // result.data = { commandCode, phaseReached, data: { async, taskCode } },
      // so the async marker lives on result.data.data (fall back to result.data).
      const envelope = result.data as any;
      const dispatch =
        envelope?.data && typeof envelope.data === 'object' ? envelope.data : envelope;
      if (dispatch && dispatch.async === true && dispatch.taskCode) {
        if (!commandOptions.suppressAsyncSubmitToast) {
          notifyToast('已提交,后台处理中…', 'info');
        }
        // Open the progress modal immediately in a running state; pollAsyncTask
        // then refreshes it each tick until terminal.
        setActiveTask({
          status: 'running',
          taskCode: dispatch.taskCode,
          taskType: dispatch.taskType,
          taskLabel: commandOptions.asyncTaskLabel,
          locale,
          progress: 0,
        });
        return await pollAsyncTask(dispatch.taskCode, commandOptions.asyncTaskLabel);
      }

      return result.data;
    },
    [token, notifyToast, pollAsyncTask, setActiveTask, locale],
  );

  /**
   * Resolve navigateTo pageKey to a route path
   *
   * Supported formats:
   * - Cross-designer prefixes:
   *   - "dashboard:{code}" -> /dashboards/view/{code}
   *   - product navigation prefixes are resolved by a typed contribution provider
   *   - "automation:{pid}" -> /automation/{pid}
   * - Legacy "{modelCode}_{pageType}" e.g. "qo_daily_report_form"
   */
  const resolveNavigateTo = useCallback(
    (pageKey: string | undefined, record?: Record<string, any>) => {
      if (!pageKey) {
        console.error('[useActionHandler] navigate action is missing both "to" and "url" fields');
        return '';
      }
      return resolvePageTargetPath(pageKey, record, getLegacyCompatibleRecordPid(record));
    },
    [],
  );

  /**
   * Show confirmation dialog and return user's choice
   */
  const showConfirmDialog = useCallback(
    async (
      messageKey: string | Record<string, string>,
      variant: 'default' | 'danger',
    ): Promise<boolean> => {
      const { title, content } = resolveConfirmDialog(messageKey, t);
      return confirmDialog({ title, content, variant });
    },
    [t],
  );

  const surfaceTemporaryPassword = useCallback(
    (commandResult: unknown) => {
      const data =
        commandResult && typeof commandResult === 'object' && 'data' in commandResult
          ? (commandResult as Record<string, unknown>).data
          : commandResult;
      if (!data || typeof data !== 'object') return;
      const tempPassword = (data as Record<string, unknown>).tempPassword;
      if (typeof tempPassword !== 'string' || tempPassword.length === 0) return;

      const userName = toNonBlankString((data as Record<string, unknown>).userName);
      const hasCompleteCredentials = userName !== undefined;
      const title = t(
        hasCompleteCredentials
          ? 'message.accountCredentials.generated.title'
          : 'message.temporaryPassword.generated.title',
        undefined,
        hasCompleteCredentials ? 'Account credentials generated' : 'Temporary password generated',
      );
      const contentParams = { userName: userName ?? '', tempPassword };
      const content = formatMessage(
        contentParams,
        t(
          hasCompleteCredentials
            ? 'message.accountCredentials.generated.content'
            : 'message.temporaryPassword.generated.content',
          contentParams,
          hasCompleteCredentials
            ? 'Save and deliver these credentials now. Login name: {userName}; temporary password (shown once): {tempPassword}'
            : 'Save and deliver this temporary password now. It is shown once: {tempPassword}',
        ),
      );
      const clipboardText = hasCompleteCredentials
        ? formatMessage(
            contentParams,
            t(
              'message.accountCredentials.clipboard',
              contentParams,
              'Login name: {userName}\nTemporary password: {tempPassword}',
            ),
          )
        : tempPassword;
      const toastMessage = t(
        hasCompleteCredentials
          ? 'message.accountCredentials.generated.toast'
          : 'message.temporaryPassword.generated.toast',
        undefined,
        hasCompleteCredentials
          ? 'Account credentials generated and copied when permitted'
          : 'Temporary password generated and copied when permitted',
      );

      void navigator.clipboard?.writeText(clipboardText).catch(() => undefined);
      void confirmDialog({
        title,
        content,
        confirmText: t('action.confirm', undefined, 'Confirm'),
        cancelText: t('action.close', undefined, 'Close'),
      });
      notifyToast(toastMessage, 'success');
    },
    [notifyToast, t],
  );

  const handleAction = useCallback(
    async (button: ButtonConfig, record?: Record<string, any>) => {
      const returnFocusTo = captureTriggerFocus();
      const normalizedButton = normalizeButtonProps(button);
      const actionDef = normalizeAction(normalizedButton);
      const confirmVariant =
        normalizedButton.confirmVariant ??
        (normalizedButton.danger || normalizedButton.variant === 'danger' ? 'danger' : 'default');
      const confirmKey = (normalizedButton as any).confirm || normalizedButton.confirmMessageKey;
      const actionSignal = promptLifecycle.current?.signal;
      const actionScope = currentFormDialogScope();
      let reviewableConfirmation = false;
      const refreshForReview = context.loadDataForReview;
      let submittedError: string | null = null;
      const submissionFeedback = createPromptSubmissionFeedback({
        t,
        locale,
        refresh: refreshForReview
          ? async () => {
              await refreshForReview();
              // Keep a failed refresh or a newer action's error visible.
              const reviewed = submittedError;
              if (reviewed) setError((current) => (current === reviewed ? null : current));
            }
          : undefined,
      });

      try {
        setLoading(true);
        setError(null);
        if (
          normalizedButton.confirmVariant !== undefined &&
          normalizedButton.confirmVariant !== 'default' &&
          normalizedButton.confirmVariant !== 'danger'
        ) {
          throw new Error(
            t(
              'message.operation.failed',
              undefined,
              locale.toLowerCase().startsWith('zh') ? '操作失败' : 'Operation failed',
            ),
          );
        }

        switch (actionDef.type) {
          case 'command': {
            if (
              actionDef.preview &&
              (actionDef.download ||
                !openFilePreview ||
                actionDef.preview.contentType !== 'application/pdf' ||
                typeof actionDef.preview.fileIdField !== 'string' ||
                !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(
                  actionDef.preview.fileIdField,
                ) ||
                actionDef.preview.fileIdField.length > 200)
            )
              throw new Error(getLocalizedText(FILE_PREVIEW_TEXT.unavailable, locale));
            const offboardingAction = toNonBlankString(
              (actionDef as any).offboardingAction ?? (normalizedButton as any).offboardingAction,
            );
            if (confirmKey && !offboardingAction) {
              const confirmed = await showConfirmDialog(confirmKey, confirmVariant);
              if (!confirmed) return;
            }
            const runtimeContext = (runtime?.getContext?.() ?? {}) as Record<string, unknown>;
            let actionRecord = record || context.record || context.data;
            let actionRuntimeContext = actionRecord
              ? {
                  ...runtimeContext,
                  record: actionRecord,
                  row: actionRecord,
                }
              : runtimeContext;
            const targetRecordPid = resolveCommandTargetRecordId(
              actionDef as unknown as Record<string, unknown>,
              actionRuntimeContext,
              record,
              context,
            );
            // A scoped projection can supply its reviewed target version without
            // permission to fetch the underlying model. Pin it before opening inputs.
            const versionSpec = (actionDef as { expectedVersion?: unknown }).expectedVersion;
            let reviewedVersion: number | undefined;
            if (versionSpec !== undefined) {
              const value = resolveRuntimeTemplate(versionSpec, actionRuntimeContext);
              if (
                typeof value === 'number' ||
                (typeof value === 'string' && /^\d+$/.test(value.trim()))
              ) {
                reviewedVersion = toExpectedVersion(value);
              }
              if (!targetRecordPid || reviewedVersion === undefined) {
                throw new Error(
                  t('error.data_load_failed', undefined, 'Unable to load the current record'),
                );
              }
            }
            const includeRecordPayload = (actionDef as any).includeRecordPayload;
            if (includeRecordPayload !== undefined && typeof includeRecordPayload !== 'boolean') {
              throw new Error('Command includeRecordPayload must be boolean');
            }
            let payload = {
              ...(includeRecordPayload === false ? {} : record || context.data || {}),
              ...resolveCommandPayload(
                actionDef as unknown as Record<string, unknown>,
                actionRuntimeContext,
              ),
            };
            let inputFields = Array.isArray((actionDef as any).inputFields)
              ? (actionDef as any).inputFields
              : Array.isArray((normalizedButton as any).inputFields)
                ? (normalizedButton as any).inputFields
                : [];
            let inputFieldsTitle =
              (actionDef as any).inputFieldsTitle ?? (normalizedButton as any).inputFieldsTitle;
            const inputFieldsSubmitLabel =
              (actionDef as any).inputFieldsSubmitLabel ??
              (normalizedButton as any).inputFieldsSubmitLabel;
            // Pin a fresh snapshot before opening inputs or invoking a page action. Reusing
            // the page snapshot after background writes causes false CAS conflicts;
            // fetching at submit would instead hide edits made while the dialog is open.
            // Explicit row actions and confirmations retain the snapshot the user reviewed.
            const resolvedRecordModel = resolveRecordReadModel(recordReadModel, tableName);
            if (
              (inputFields.length > 0 || (!record && !confirmKey)) &&
              targetRecordPid &&
              resolvedRecordModel &&
              !offboardingAction &&
              reviewedVersion === undefined &&
              resolveTargetExpectedVersion(targetRecordPid, actionRecord) != null
            ) {
              const freshResult = await fetchResult(
                `/api/dynamic/${encodeURIComponent(resolvedRecordModel)}/${encodeURIComponent(targetRecordPid)}`,
                { method: 'get', token },
              );
              if (!ResultHelper.isSuccess(freshResult)) {
                throw new Error(resolveCommandErrorMessage(freshResult, normalizedButton.code, t));
              }
              const freshRecord = (freshResult as any)?.data?.data ?? (freshResult as any)?.data;
              if (resolveTargetExpectedVersion(targetRecordPid, freshRecord) == null) {
                throw new Error(
                  t('error.data_load_failed', undefined, 'Unable to load the current record'),
                );
              }
              actionRecord = freshRecord;
              actionRuntimeContext = {
                ...actionRuntimeContext,
                record: freshRecord,
                row: freshRecord,
                ...(getLegacyCompatibleRecordPid(runtimeContext.form as any) === targetRecordPid
                  ? { form: freshRecord }
                  : {}),
              };
              payload = {
                ...(includeRecordPayload === false ? {} : freshRecord),
                ...resolveCommandPayload(
                  actionDef as unknown as Record<string, unknown>,
                  actionRuntimeContext,
                ),
              };
            }
            let transferRequired = false;
            if (offboardingAction && targetRecordPid) {
              const impactResult = await fetchResult(
                `/api/tenant/members/${encodeURIComponent(targetRecordPid)}/offboarding-impact`,
                { method: 'get', params: { action: offboardingAction }, token },
              );
              if (!ResultHelper.isSuccess(impactResult)) {
                throw new Error(resolveCommandErrorMessage(impactResult, offboardingAction, t));
              }
              const impact = impactResult.data as Record<string, any>;
              transferRequired = impact?.transferRequired === true;
              if (transferRequired) {
                const ownedCount = Number(impact.ownedResourceCount || 0);
                const isChinese = locale.toLowerCase().startsWith('zh');
                inputFieldsTitle = isChinese
                  ? `资源交接：该成员名下有 ${ownedCount} 项资源`
                  : `Resource transfer: this member owns ${ownedCount} item${ownedCount === 1 ? '' : 's'}`;
                inputFields = [
                  {
                    field: 'targetMemberPid',
                    label: isChinese ? '资源接收人' : 'Resource recipient',
                    type: 'select',
                    required: true,
                    dataSource: {
                      type: 'api',
                      endpoint: `/api/tenant/members/\${record.pid}/offboarding-candidates?action=${encodeURIComponent(offboardingAction)}`,
                      valueField: 'memberPid',
                      labelField: 'displayName',
                      descriptionField: 'email',
                    },
                  },
                  ...inputFields,
                ];
              }
            }
            if (offboardingAction && inputFields.length === 0 && !transferRequired && confirmKey) {
              const confirmed = await showConfirmDialog(confirmKey, confirmVariant);
              if (!confirmed) return;
            }
            let collectedInputs: Record<string, any> | undefined;
            if (inputFields.length > 0) {
              const inputPresentation =
                (actionDef as any).inputFieldsPresentation ??
                (normalizedButton as any).inputFieldsPresentation;
              try {
                collectedInputs = await promptInputForm(
                  inputFields,
                  inputFieldsTitle,
                  fetchResult,
                  inputFieldsSubmitLabel,
                  actionRuntimeContext,
                  { t, locale },
                  inputPresentation,
                  actionSignal,
                  submissionFeedback,
                  ...(inputPresentation?.preview
                    ? [{ previewPayload: payload, previewToken: token }]
                    : []),
                );
              } catch (error) {
                if (error instanceof ActionCancelledError) return;
                throw error;
              }
              payload = {
                ...payload,
                ...collectedInputs,
              };
            }
            // `promptUpload`: collect a file from the user, upload it, and inject the
            // resulting file id into the payload before the command runs. Strictly
            // guarded by the flag, so non-upload buttons are unaffected.
            const promptUpload = (normalizedButton as any).promptUpload;
            const promptUploadUsesPanelFeedback =
              resolvePromptUploadFeedbackMode(promptUpload) === 'panel';
            if (promptUpload) {
              const collectedFile = resolvePromptUploadFile(promptUpload, payload);
              let file = collectedFile;
              if (!file) {
                // Don't keep the button disabled while the OS file picker is open:
                // some browsers don't fire a 'cancel' event, so awaiting pickFile()
                // would otherwise hang the loading state and leave the button stuck.
                setLoading(false);
                file = await pickFile(resolvePromptUploadAccept(promptUpload));
              }
              if (!file) return; // user dismissed the picker — nothing to do
              setLoading(true);
              if (!promptUploadUsesPanelFeedback) {
                notifyToast(
                  formatMessage({ filename: file.name }, uploadMessageFallback(locale, 'selected')),
                  'info',
                );
              }
              const fileId = await uploadCommandFile(file, token);
              if (!promptUploadUsesPanelFeedback) {
                notifyToast(
                  formatMessage({ filename: file.name }, uploadMessageFallback(locale, 'uploaded')),
                  'info',
                );
              }
              payload = {
                ...payload,
                ...resolvePromptUploadReviewPayload(promptUpload, payload),
                [resolvePromptUploadKey(promptUpload)]: fileId,
                [resolvePromptUploadFilenameKey(promptUpload)]: file.name,
              };
            }
            const btnLabel = normalizedButton.label;
            const btnCode = normalizedButton.code;
            const explicitCommand =
              typeof actionDef.command === 'string' && actionDef.command ? actionDef.command : '';
            const semanticActionText =
              `${btnLabel ?? ''} ${btnCode ?? ''} ${explicitCommand}`.toLowerCase();
            const explicitOperationType = toNonBlankString((actionDef as any).operationType);
            const operationType = resolveCommandOperationType(
              explicitOperationType,
              semanticActionText,
              Boolean(explicitCommand && (actionDef.download || actionDef.preview)),
              targetRecordPid,
            );
            const conventionOperationType = operationType?.toLowerCase();
            const refreshIds = resolveCommandRefreshIds(
              actionDef as unknown as Record<string, unknown>,
              normalizedButton as unknown as Record<string, unknown>,
            );
            // Convention over configuration: a command-type button with no
            // explicit command (e.g. a standard row delete) routes through the
            // model's CRUD command the server resolved onto schema.commands,
            // keyed by the derived operationType (create/update/delete). Explicit
            // command still wins.
            const effectiveCommand =
              explicitCommand ||
              (conventionOperationType
                ? runtime?.getSchema?.()?.commands?.[conventionOperationType]
                : undefined) ||
              undefined;
            if (!effectiveCommand) {
              throw new Error(
                `No command resolved for button "${normalizedButton.code}": ` +
                  `no explicit command and no convention "${operationType}" command on the model`,
              );
            }
            const requestExtension = runtime?.getSchema?.()?.extension;
            const policy = commandPolicyFor(
              requestExtension?.commandRequest,
              requestExtension?.commandRequestByCommand,
              effectiveCommand,
            );
            payload = projectCommandPayload(payload, policy, collectedInputs);
            const request = commandRequestMetadata(
              policy,
              actionRecord,
              {
                command: effectiveCommand,
                targetRecordPid,
                payload,
                version: reviewedVersion ?? actionRecord?.row_version,
              },
              commandIdentity.current,
            );
            commandIdentity.current = request.identity;
            const requestMetadata = request.metadata;
            reviewableConfirmation = Boolean(
              confirmKey && request.identity && targetRecordPid && context.loadDataForReview &&
              submissionFeedback.requestId === undefined && targetRecordPid === context.record?.pid,
            );
            const commandResult = await executeCommand(
              effectiveCommand,
              targetRecordPid,
              payload,
              operationType,
              {
                ...requestMetadata,
                allowNetworkRetry:
                  policy?.idempotent === true && policy.retryOnceOnNetworkError === true
                    ? () => !actionSignal?.aborted && !actionScope?.aborted
                    : undefined,
                suppressAsyncSubmitToast: promptUploadUsesPanelFeedback,
                asyncTaskLabel: getLocalizedText(
                  normalizedButton.label || normalizedButton.content || normalizedButton.code,
                  locale,
                  t,
                ),
                expectedVersion:
                  reviewedVersion ??
                  (await resolveCommandExpectedVersion(
                    targetRecordPid,
                    operationType,
                    (effectiveCommand as any)?.modelCode,
                    actionRecord,
                    token,
                  )),
              },
            ).catch(async (failure: unknown) => {
              const conflict =
                failure instanceof CommandExecutionError &&
                (failure.httpStatus === 409 || failure.code === '41001');
              const refreshReview =
                policy?.refreshOnReviewConflict === true &&
                reviewedVersion !== undefined &&
                !!collectedInputs &&
                conflict;
              const refreshTarget =
                policy?.refreshOnTargetRejection === true &&
                !collectedInputs &&
                failure instanceof CommandExecutionError &&
                (failure.httpStatus === 403 || failure.code === '403' || conflict);
              const reload = context.loadDataForReview ?? context.loadData;
              if (
                (refreshTarget || refreshReview) &&
                targetRecordPid &&
                (reload || (refreshIds?.length && dataSourceManager?.reload)) &&
                !actionSignal?.aborted &&
                !actionScope?.aborted
              ) {
                try {
                  if (reload) {
                    await reload();
                  } else if (refreshIds?.length && dataSourceManager) {
                    await dataSourceManager.reload(refreshIds);
                    const readFailure = refreshIds
                      .map((id) => dataSourceManager.getState?.(id)?.error)
                      .find(Boolean);
                    if (readFailure) throw readFailure;
                  }
                } catch {
                  // A failed read must never turn the rejected write into a success.
                  throw new RejectionRefreshError(
                    locale?.startsWith('zh')
                      ? '本次操作未生效，记录刷新失败。请刷新页面后核对当前状态。'
                      : 'The action was rejected and the record could not be refreshed. Reload the page to check its status.',
                  );
                }
                throw new RejectionRefreshError(
                  locale?.startsWith('zh')
                    ? '本次操作未生效。已刷新，请核对当前状态。'
                    : 'The action was rejected. Check the refreshed record.',
                );
              }
              throw failure;
            });
            reviewableConfirmation = false;
            if (actionSignal?.aborted || actionScope?.aborted) return;
            submissionFeedback.completeResult(commandResult, true);
            if (
              submissionFeedback.getState().phase === 'failed' &&
              commandBusinessRejectionError(commandResult)
            )
              return;
            if (commandIdentity.current?.clientRequestId === request.identity?.clientRequestId) {
              commandIdentity.current = completeCommandRequestIdentity(
                policy,
                commandIdentity.current,
                (commandResult as any)?.phaseReached === 'completed' &&
                  !(commandResult as any)?.__asyncFailed &&
                  !commandBusinessRejectionError(commandResult),
              );
            }
            surfaceTemporaryPassword(commandResult);
            let previewUrl: string | undefined;
            if (actionDef.preview && !(commandResult as any)?.__asyncFailed) {
              previewUrl = resolveCommandFileDownload(commandResult, actionDef.preview);
              if (!previewUrl) throw new Error(getLocalizedText(FILE_PREVIEW_TEXT.invalid, locale));
            } else {
              const downloadedInline = downloadBase64CommandArtifact(commandResult);
              if (
                !downloadedInline &&
                !(commandResult as any)?.__asyncFailed &&
                actionDef.download
              ) {
                const downloadUrl = resolveCommandFileDownload(commandResult, actionDef.download);
                if (!downloadUrl)
                  throw new Error(
                    t(
                      'command.download.fileUnavailable',
                      undefined,
                      'The record does not provide an accessible file. Ask an administrator to check access.',
                    ),
                  );
                await downloadWithAuth(downloadUrl, {
                  requireAttachment: true,
                  requireNonEmpty: true,
                });
              }
            }
            if ((commandResult as any)?.__asyncFailed) {
              if (context.loadData) {
                await context.loadData();
              }
              if (refreshIds && dataSourceManager?.reload) {
                await dataSourceManager.reload(refreshIds);
              }
              return;
            }
            if (context.loadData) {
              await context.loadData();
            }
            if (refreshIds && dataSourceManager?.reload) {
              await dataSourceManager.reload(refreshIds);
            }
            if (previewUrl && openFilePreview && !actionScope?.aborted) {
              await openFilePreview({
                url: previewUrl,
                contentType: 'application/pdf',
                signal: actionScope,
                returnFocusTo,
              });
            }
            if (
              !actionDef.preview &&
              !context.loadData &&
              !(refreshIds && dataSourceManager?.reload)
            ) {
              navigate(`/p/${tableName}`);
            }
            if (promptUpload && !promptUploadUsesPanelFeedback) {
              const fileName = toNonBlankString(
                payload[resolvePromptUploadFilenameKey(promptUpload)],
              );
              notifyToast(
                buildPromptUploadCompletedMessage(locale, fileName || 'file', commandResult),
                'success',
              );
            }
            return;
          }

          case 'navigate': {
            const isEditAction =
              normalizedButton.label === 'edit' ||
              normalizedButton.label === 'update' ||
              normalizedButton.code === 'edit' ||
              normalizedButton.code === 'update';
            // A navigate action carrying a non-edit command is a contextual
            // create flow. The current record is the source object, not the
            // target form record; passing it to a `*_form` page incorrectly
            // resolves an edit route for the target model.
            const isContextualCreate = Boolean(actionDef.command) && !isEditAction;
            const runtimeContext = runtime?.getContext?.();
            const target = String(actionDef.to ?? '');
            // Detail blocks can render before SchemaRuntime has synchronized the
            // loaded record. In that frame `form` is an empty object, which must
            // not hide the live record available by click time. Route-field
            // templates can also use static rows without a public PID;
            // `$page.recordPid` remains the contextual create source fallback.
            const navigationRecord = resolveNavigationRecord(
              [
                record,
                context.record,
                context.data,
                runtimeContext?.record,
                runtimeContext?.row,
                runtimeContext?.form,
              ],
              runtimeContext?.$page?.recordPid,
              target,
            );
            const path = resolveNavigateTo(
              actionDef.to,
              isContextualCreate && !target.startsWith('/') ? undefined : navigationRecord,
            );
            if (actionDef.presentation !== undefined) {
              if (
                actionDef.presentation.mode !== 'modal' ||
                actionDef.command ||
                actionDef.hardReload
              ) {
                throw new Error('Modal presentation supports ordinary detail navigation only');
              }
              if (!openDetailModal) throw new Error('Detail modal host is unavailable');
              const target = resolveDetailModalTarget(path, actionDef.presentation.width ?? 900);
              const sourceIds = Object.keys(runtime?.getSchema?.()?.dataSources ?? {}).filter(
                (id) => dataSourceManager?.has(id),
              );
              const refreshSource =
                context.loadData || (dataSourceManager && sourceIds.length > 0)
                  ? () => {
                      const refresh = async () => {
                        if (context.loadData) await context.loadData();
                        else if (dataSourceManager && sourceIds.length > 0) {
                          await dataSourceManager.reload(sourceIds);
                          // DMS records a failed read in state while its reload promise resolves.
                          const failure = sourceIds
                            .map((id) => dataSourceManager.getState?.(id)?.error)
                            .find(Boolean);
                          if (failure) throw failure;
                        }
                      };
                      return refresh().catch((failure) => {
                        notifyToast(
                          t(
                            'error.data_load_failed',
                            undefined,
                            locale.startsWith('zh')
                              ? '数据刷新失败，请重试。'
                              : 'Unable to refresh data. Try again.',
                          ),
                          'error',
                        );
                        throw failure;
                      });
                    }
                  : undefined;
              openDetailModal(target, refreshSource);
              return;
            }
            // Absolute backend/external URLs (e.g. a file-download endpoint) are
            // real browser navigations, not client-side routes — open them so the
            // browser handles the Content-Disposition download.
            if ((normalizedButton as { target?: string }).target === 'blank' && path.startsWith('/')) {
              window.open(path, '_blank', 'noopener');
              return;
            }
            if (actionDef.hardReload === true) {
              window.open(path, '_self');
              return;
            }
            if (/^(https?:)?\/\//.test(path) || path.startsWith('/api/')) {
              window.open(path, '_blank', 'noopener');
              return;
            }
            if (actionDef.command) {
              const sep = path.includes('?') ? '&' : '?';
              const params = [`commandCode=${encodeURIComponent(actionDef.command)}`];
              const sourceRecordPid = getLegacyCompatibleRecordPid(navigationRecord);
              if (!isEditAction && sourceRecordPid) {
                params.push(`sourceRecordPid=${encodeURIComponent(sourceRecordPid)}`);
              }
              navigate(`${path}${sep}${params.join('&')}`);
            } else {
              navigate(path);
            }
            return;
          }

          case 'state_transition': {
            // state_transition commands update the target record's status field.
            // They are DSL commands executed via the command engine, same as type=command,
            // but always require a targetRecordPid and always use operationType=update.
            if (confirmKey) {
              const confirmed = await showConfirmDialog(confirmKey, confirmVariant);
              if (!confirmed) return;
            }
            const targetRecordPid = record?.pid || (context.data?.pid as string | undefined);
            if (!targetRecordPid) {
              throw new Error(
                `state_transition command ${actionDef.command} requires a target record`,
              );
            }
            let payload: Record<string, any> = {};
            if (Array.isArray(actionDef.inputFields) && actionDef.inputFields.length > 0) {
              try {
                payload = await promptInputForm(
                  actionDef.inputFields,
                  actionDef.inputFieldsTitle,
                  fetchResult,
                  actionDef.inputFieldsSubmitLabel,
                  {
                    ...(runtime?.getContext?.() ?? {}),
                    record: record || context.data,
                  },
                  { t, locale },
                  (actionDef as any).inputFieldsPresentation ??
                    (normalizedButton as any).inputFieldsPresentation,
                  actionSignal,
                  submissionFeedback,
                );
              } catch (error) {
                if (error instanceof ActionCancelledError) return;
                throw error;
              }
            }
            const transitionResult = await executeCommand(
              actionDef.command,
              targetRecordPid,
              payload,
              'update',
            );
            if (actionSignal?.aborted || actionScope?.aborted) return;
            submissionFeedback.completeResult(transitionResult, true);
            if (
              submissionFeedback.getState().phase === 'failed' &&
              commandBusinessRejectionError(transitionResult)
            )
              return;
            if (context.loadData) {
              await context.loadData();
            } else {
              navigate(`/p/${tableName}`);
            }
            return;
          }

          case 'builtin': {
            if (actionDef.name === 'back') {
              navigate(-1 as any);
              return;
            }
            // Form pages have no dataSourceManager; the registry's refresh
            // handler falls back to context.loadData (reload the edit record).
            if (dataSourceManager || actionDef.name === 'refresh') {
              const { actionRegistry } =
                await import('~/framework/meta/runtime/actions/ActionRegistry');
              if (actionRegistry.has(actionDef.name)) {
                await executeRegistryAction({
                  button: normalizedButton,
                  record,
                  navigate,
                  tableName,
                  context,
                  dataSourceManager,
                  locale,
                  t,
                  token,
                  showToast: notifyToast,
                });
                return;
              }
            }
            console.warn(`[useActionHandler] Unknown builtin action: ${actionDef.name}`);
            return;
          }

          case 'workflow': {
            if (confirmKey) {
              const confirmed = await showConfirmDialog(confirmKey, confirmVariant);
              if (!confirmed) return;
            }
            const { workflowKey, businessKeyField, variables: varMap } = actionDef;
            const src: Record<string, any> = record || context.data || {};
            const businessKeyRaw = src[businessKeyField];
            if (
              businessKeyRaw === undefined ||
              businessKeyRaw === null ||
              String(businessKeyRaw).trim() === ''
            ) {
              throw new Error(
                `action.type=workflow: record missing or blank businessKeyField "${businessKeyField}"`,
              );
            }
            const resolvedVars: Record<string, unknown> = {};
            if (varMap) {
              for (const [k, expr] of Object.entries(varMap)) {
                if (typeof expr !== 'string') continue;
                if (!expr.startsWith('$')) {
                  resolvedVars[k] = expr; // literal
                  continue;
                }
                if (expr.includes('[')) {
                  throw new Error(
                    `action.type=workflow: JSONPath bracket syntax not supported: "${expr}"`,
                  );
                }
                const stripped = expr.startsWith('$.') ? expr.slice(2) : expr.slice(1);
                if (stripped === '') continue;
                let cursor: unknown = src;
                let resolved = true;
                for (const part of stripped.split('.')) {
                  if (cursor && typeof cursor === 'object' && part in (cursor as object)) {
                    cursor = (cursor as Record<string, unknown>)[part];
                  } else {
                    resolved = false;
                    break;
                  }
                }
                if (resolved) resolvedVars[k] = cursor;
              }
            }
            const { getKernel } = await import('~/framework/bootstrap');
            const result = (await getKernel().pluginLoader.invoke('workflow.start', {
              workflowKey,
              businessKey: String(businessKeyRaw),
              variables: Object.keys(resolvedVars).length > 0 ? resolvedVars : undefined,
            })) as { deduped?: boolean };
            const toastMessage = result.deduped
              ? t('workflow.action.start.deduped', undefined, '该记录已有工作流在运行')
              : t('workflow.action.start.success', undefined, '工作流已启动');
            notifyToast(toastMessage, 'success');
            if (context.loadData) await context.loadData();
            return;
          }

          case 'flow': {
            if (confirmKey) {
              const confirmed = await showConfirmDialog(confirmKey, confirmVariant);
              if (!confirmed) return;
            }

            if ('handler' in actionDef && actionDef.handler) {
              if (runtime) {
                // Task 9a refactor regression fix: normalizeAction only lifts
                // `handler` from the legacy `events.onClick.handler` shape but
                // drops the sibling `args` map. Downstream `executeSchemaHandler`
                // reads `button.events.onClick.args`, so we splice the original
                // args back in (if any) to preserve pre-refactor behaviour.
                const legacyArgs = normalizedButton.events?.onClick?.args;
                await executeSchemaHandler({
                  runtime,
                  button: {
                    ...normalizedButton,
                    events: {
                      onClick: { handler: actionDef.handler, args: legacyArgs },
                    },
                  },
                  record,
                  context,
                });
                return;
              }
              console.warn(
                `[useActionHandler] Flow handler "${actionDef.handler}" requires SchemaRuntime`,
              );
            } else if ('steps' in actionDef && actionDef.steps) {
              if (runtime) {
                const flowRunner = runtime.getFlowRunner();
                if (flowRunner) {
                  const freshContext = runtime.getContext();
                  const { fetchResult: fr } = await import('~/shared/services/http-client');
                  (freshContext as any).fetchResult = fr;
                  const contextWithRecord = { ...freshContext, record, row: record };
                  await flowRunner.run(actionDef.steps, contextWithRecord as any);
                  if (actionDef.refresh !== false && context.loadData)
                    await context.loadData({ filters: context.filters });
                  return;
                }
              }
              // Fallback: execute steps via ActionRegistry directly
              const { actionRegistry } =
                await import('~/framework/meta/runtime/actions/ActionRegistry');
              const { fetchResult: fr } = await import('~/shared/services/http-client');
              for (const step of actionDef.steps) {
                if (step.action && actionRegistry.has(step.action)) {
                  await actionRegistry.execute(step.action, {
                    args: step.args,
                    navigate,
                    showToast: notifyToast as any,
                    token,
                    fetchResult: fr,
                    stepEndpoint: step.endpoint?.replace(/\{(\w+)\}/g, (_, key) => {
                      if (record && key in record)
                        return encodeURIComponent(String(record[key] ?? ''));
                      return '';
                    }),
                    stepMethod: step.method,
                    stepBody: step.body,
                    stepTarget: step.target,
                  });
                }
              }
              if (actionDef.refresh !== false && context.loadData)
                await context.loadData({ filters: context.filters });
            }
            return;
          }

          default: {
            // Unknown action.type (e.g. "command.execute", which is only valid
            // as an ActionRegistry flow step) used to fall through this switch
            // silently, leaving the button a no-op with no diagnostic
            // (plugins#771). Surface the misconfiguration loudly instead:
            // always log with the page identifier; throw in development so the
            // catch block turns it into a visible error surface.
            const supportedTypes = 'command, navigate, state_transition, builtin, workflow, flow';
            const detail =
              `Unknown action.type "${actionDef.type}" on button "${normalizedButton.code}" ` +
              `(page: ${tableName}). Supported types: ${supportedTypes}. ` +
              `Note: "command.execute" is a flow-step action, not a button action type.`;
            console.error(`[useActionHandler] ${detail}`);
            if (process.env.NODE_ENV === 'development') {
              throw new Error(detail);
            }
            return;
          }
        }
      } catch (err) {
        if (actionSignal?.aborted || actionScope?.aborted) return;
        if (err instanceof CommandExecutionError && err.code === 'OFFLINE_QUEUED') {
          submissionFeedback.completeResult(err);
          if (submissionFeedback.requestId === undefined) notifyToast(deviceCaptureMessage(locale), 'info');
          return;
        }
        // A known rollback allows a strict reread, never an automatic second write.
        if (
          reviewableConfirmation &&
          context.loadDataForReview &&
          err instanceof CommandExecutionError &&
          err.context.errorCode === 'SERIALIZATION_ROLLBACK'
        ) {
          const zh = locale?.toLowerCase().startsWith('zh');
          const review = await confirmDialog({
            title: zh ? '本次提交未生效' : 'Changes rolled back',
            content: zh
              ? '其他操作同时修改了相关数据。请重新核对原单的状态和明细，确认仍需处理后再提交。'
              : 'Another operation changed related data. Review the latest status and details before submitting again.',
            confirmText: zh ? '重新核对原单' : 'Review latest record',
            cancelText: zh ? '稍后处理' : 'Later',
          });
          if (!review || actionSignal?.aborted || actionScope?.aborted) return;
          try {
            await context.loadDataForReview();
          } catch {
            if (!actionSignal?.aborted && !actionScope?.aborted) {
              const message = zh
                ? '未能读取最新单据，请刷新页面核对后再提交。'
                : 'Could not reload the record. Refresh the page and verify it before submitting.';
              setError(message);
              notifyToast(message, 'error');
            }
          }
          return;
        }
        submissionFeedback.fail(err);
        if (err instanceof ActionCancelledError) return;
        const errorMessage = resolveCommandErrorMessage(
          { context: { detail: err instanceof Error ? err.message : 'Action execution failed' } },
          button.code,
          t,
          locale,
        );
        const errorObject = err instanceof Error ? err : new Error(errorMessage);
        console.error(`[useActionHandler] Action execution failed (${button.code}):`, err);
        submittedError = errorMessage;
        setError(errorMessage);
        if (!inlineRejectionFeedback || !(err instanceof RejectionRefreshError)) {
          notifyToast(errorMessage, 'error');
        }
        if (onError) onError(errorObject);
      } finally {
        submissionFeedback.finalize();
        setLoading(false);
      }
    },
    [
      runtime,
      navigate,
      tableName,
      context,
      dataSourceManager,
      locale,
      t,
      token,
      notifyToast,
      onError,
      inlineRejectionFeedback,
      executeCommand,
      resolveNavigateTo,
      showConfirmDialog,
      surfaceTemporaryPassword,
      captureTriggerFocus,
      openDetailModal,
      openFilePreview,
    ],
  );

  return {
    handleAction,
    loading,
    error,
    setError,
    activeTask,
    clearActiveTask,
    executeCommand,
  };
}
