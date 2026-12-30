import {
  loadCommandInputSource,
  snapshotCommandInputValue as snapshotActionValue,
} from '~/framework/meta/runtime/actions/commandInputSource';
import { mergeCommandInputPayload } from '~/framework/meta/utils/commandInputPayload';
import { createPromptSubmissionFeedback, deviceCaptureMessage } from '~/framework/meta/runtime/actions/promptSubmissionFeedback';
import { commandExecutionError } from '~/framework/meta/utils/commandExecutionError';
import { useEffect, useState } from 'react';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import {
  downloadWithAuth,
  resolveCommandFileDownload,
} from '~/framework/meta/utils/commandDownload';
import { ActionCancelledError } from '~/framework/meta/runtime/actions/ActionCancelledError';
import {
  pickFile,
  resolvePromptUploadAccept,
  resolvePromptUploadFile,
  resolvePromptUploadFilenameKey,
  resolvePromptUploadKey,
  resolvePromptUploadReviewPayload,
  uploadCommandFile,
} from '~/framework/meta/utils/promptUpload';
import { fetchResult } from '~/shared/services/http-client';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';

export function formatTemporalValue(
  value: unknown,
  valueType: unknown,
  locale: string,
): string | null {
  const normalizedType = String(valueType || '')
    .trim()
    .toLowerCase();
  if (normalizedType !== 'date' && normalizedType !== 'datetime') return null;
  if (value === undefined || value === null || value === '') return null;

  const parsed = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(parsed.getTime())) return null;
  return normalizedType === 'date'
    ? parsed.toLocaleDateString(locale)
    : parsed.toLocaleString(locale);
}

export function readDataSourceRows(runtime: SchemaRuntime, dataSource?: string, rowsField?: string): any[] {
  if (!dataSource) return [];
  const data = runtime.getDataSourceManager().getData(dataSource);
  if (rowsField !== undefined) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(rowsField) || !data ||
        !Object.prototype.hasOwnProperty.call(data, rowsField)) return [];
    const rows = data[rowsField];
    return Array.isArray(rows) && rows.every(row => row && typeof row === 'object' && !Array.isArray(row)) ? rows : [];
  }
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.records)) return data.records;
  if (Array.isArray(data?.list)) return data.list;
  return data ? [data] : [];
}

export function readDataSourceRecord(
  runtime: SchemaRuntime,
  dataSource?: string,
): Record<string, any> {
  const rows = readDataSourceRows(runtime, dataSource);
  return rows[0] ?? {};
}

export function readDataSourceState(runtime: SchemaRuntime, dataSource?: string): any | undefined {
  if (!dataSource) return undefined;
  return runtime.getDataSourceManager?.().getState?.(dataSource);
}

export function useDataSourceSubscription(runtime: SchemaRuntime, dataSource?: string): void {
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    if (!dataSource) return undefined;

    const manager = runtime.getDataSourceManager?.();
    if (!manager?.subscribe) return undefined;

    return manager.subscribe(dataSource, () => {
      forceUpdate((version) => version + 1);
    });
  }, [runtime, dataSource]);
}

export function useRuntimeStateSubscription(runtime: SchemaRuntime | null): void {
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    if (!runtime) return undefined;

    if (runtime.subscribeContext) {
      const unsubscribe = runtime.subscribeContext(() => forceUpdate((version) => version + 1));
      forceUpdate((version) => version + 1);
      return unsubscribe;
    }
    const stateManager = runtime.getStateManager?.();
    const scopeId = runtime.getScopeId?.();
    const store = stateManager?.getStore?.(scopeId);
    if (!store?.subscribe) return undefined;

    const unsubscribe = store.subscribe(() => {
      forceUpdate((version) => version + 1);
    });

    // A sibling block can write runtime state during the same mount effect
    // phase before this subscription is active. Refresh once after subscribing
    // so state-bound blocks render the current snapshot, not only future writes.
    forceUpdate((version) => version + 1);

    return unsubscribe;
  }, [runtime]);
}

function parseJsonLike(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

export function readPath(source: any, path?: string): any {
  if (!path) return undefined;
  return path.split('.').reduce((current, part) => {
    const resolved = parseJsonLike(current);
    return (resolved as any)?.[part];
  }, source);
}

export function resolveRuntimeValue(runtime: SchemaRuntime, expression: unknown): any {
  if (Array.isArray(expression)) {
    return expression.map((item) => resolveRuntimeValue(runtime, item));
  }
  if (expression && typeof expression === 'object') {
    return Object.fromEntries(
      Object.entries(expression).map(([key, value]) => [key, resolveRuntimeValue(runtime, value)]),
    );
  }
  if (typeof expression !== 'string') return expression;
  const trimmed = expression.trim();
  const match = trimmed.match(/^\$\{(.+)\}$/);
  if (match) {
    const expressionPath = match[1].trim();
    // Preserve existing property-path semantics, and use the same sandboxed DSL
    // evaluator as data-source parameters for arithmetic/conditional action args.
    if (/^[A-Za-z_$][\w$]*(?:\.[\w$]+)*$/.test(expressionPath)) {
      return readPath(runtime.getContext(), expressionPath);
    }
    return runtime.getEvaluator().evaluate(trimmed, runtime.getContext());
  }

  const context = runtime.getContext();
  return expression.replace(/\$\{([^{}]+)\}/g, (_token, expressionPath: string) => {
    const value = readPath(context, expressionPath.trim());
    return value === undefined || value === null ? '' : String(value);
  });
}

export function writeRuntimeState(runtime: SchemaRuntime, key: string, value: any): void {
  const stateManager = runtime.getStateManager?.();
  const scopeId = runtime.getScopeId?.();
  if (!stateManager || !scopeId) return;
  stateManager.updateState(scopeId, key, value);
  void runtime.getDataSourceManager?.().notifyStateChanged?.(key);
}

function resolveReloadIds(args: any): string | string[] | undefined {
  if (!args) return undefined;
  if (typeof args === 'string') return args;
  if (Array.isArray(args)) return args;
  return args.ids ?? args.id ?? args.dataSourceId ?? args.dataSourceIds ?? args.reload;
}

function resolveWorkbenchNavigatePath(args: any): string | undefined {
  const rawTarget = args?.path ?? args?.to ?? args?.url ?? args?.href;
  if (typeof rawTarget !== 'string') return undefined;
  const target = rawTarget.trim();
  if (!target) return undefined;
  if (/^(https?:)?\/\//.test(target) || target.startsWith('/')) {
    return target;
  }
  return `/p/c/${target}`;
}

function pruneRouteContext(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => pruneRouteContext(item)).filter((item) => item !== undefined);
  }
  if (!value || typeof value !== 'object') {
    if (value === undefined || value === null || value === '') return undefined;
    return value;
  }

  const entries = Object.entries(value)
    .map(([key, child]) => [key, pruneRouteContext(child)] as const)
    .filter(([, child]) => child !== undefined);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries);
}

function appendRouteContext(path: string, context: unknown): string {
  const routeContext = pruneRouteContext(context);
  if (routeContext === undefined) return path;
  if (/^(https?:)?\/\//.test(path) || path.startsWith('/api/')) return path;

  const hashIndex = path.indexOf('#');
  const base = hashIndex >= 0 ? path.slice(0, hashIndex) : path;
  const hash = hashIndex >= 0 ? path.slice(hashIndex) : '';
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}routeContext=${encodeURIComponent(JSON.stringify(routeContext))}${hash}`;
}

async function reloadDataSources(runtime: SchemaRuntime, ids: string | string[] | undefined) {
  if (!ids || (Array.isArray(ids) && ids.length === 0)) return;
  const manager = runtime.getDataSourceManager?.();
  if (!manager?.reload) return;
  await manager.reload(ids);
}

function unwrapCommandData(result: any): any {
  const data = result?.data?.data ?? result?.data ?? result ?? {};
  if (
    data &&
    typeof data === 'object' &&
    'data' in data &&
    ('commandCode' in data || 'phaseReached' in data || 'executionTimeMs' in data)
  ) {
    return data.data ?? {};
  }
  return data;
}

function isSuccessResult(result: any): boolean {
  return !(result && typeof result === 'object' && 'code' in result && String(result.code) !== '0');
}

function isAsyncDispatch(data: any): data is { async: true; taskCode: string } {
  return data?.async === true && typeof data.taskCode === 'string' && data.taskCode.trim() !== '';
}

function isBusinessRejected(data: any): boolean {
  return data && typeof data === 'object' && (data.success === false || data.applied === false);
}

function resolveFeedback(args: any): any {
  return args?.feedback ?? args?.resultFeedback ?? {};
}

function resolveFeedbackMessage(
  runtime: SchemaRuntime,
  feedback: any,
  key: string,
  fallback?: string,
  preferFallback = false,
): string | undefined {
  const raw = preferFallback ? (fallback ?? feedback?.[key]) : (feedback?.[key] ?? fallback);
  if (raw === false || raw === undefined || raw === null) return undefined;
  const context = runtime.getContext?.() || {};
  const locale = context.locale || 'zh-CN';
  const t = context.t || ((value: string) => value);
  const message = getLocalizedText(raw, locale, t);
  return message && message !== key ? message : undefined;
}

function showCommandFeedback(
  runtime: SchemaRuntime,
  feedback: any,
  key: string,
  level: 'success' | 'error' | 'warning' | 'info',
  fallback?: string,
  preferFallback = false,
): void {
  const message = resolveFeedbackMessage(runtime, feedback, key, fallback, preferFallback);
  if (!message) return;
  const showToast = runtime.getShowToast?.();
  if (showToast) {
    showToast(message, level);
    return;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('aura:toast', {
        detail: {
          message,
          variant: level,
        },
      }),
    );
  }
}

type AsyncTaskStatus = {
  status?: string;
  resultData?: unknown;
  errorMessage?: string;
  message?: string;
};

function resolvePollIntervalMs(args: any): number {
  const value = Number(args?.asyncPollIntervalMs ?? args?.pollIntervalMs ?? 1500);
  return Number.isFinite(value) && value >= 0 ? value : 1500;
}

function resolveAsyncReloadIntervalMs(args: any): number {
  const value = Number(args?.asyncReloadIntervalMs ?? args?.reloadIntervalMs ?? 3000);
  return Number.isFinite(value) && value >= 0 ? value : 3000;
}

function resolvePollAttempts(args: any): number {
  const value = Number(args?.asyncMaxPollAttempts ?? args?.maxPollAttempts ?? 600);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 600;
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

async function pollWorkbenchAsyncTask(
  runtime: SchemaRuntime,
  taskCode: string,
  reloadIds: string | string[] | undefined,
  args: any,
  onTerminal?: (status: string, task: AsyncTaskStatus) => void,
): Promise<any> {
  const terminalStatuses = new Set(['completed', 'failed', 'cancelled']);
  const intervalMs = resolvePollIntervalMs(args);
  const reloadIntervalMs = resolveAsyncReloadIntervalMs(args);
  const maxAttempts = resolvePollAttempts(args);
  let lastReloadAt = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const result = await fetchResult<AsyncTaskStatus>(
      `/api/async-tasks/${encodeURIComponent(taskCode)}`,
      {
        method: 'get',
      },
    );
    if (!isSuccessResult(result)) {
      // B-002 (DR-20260715-B-002): prefer localized context.detail over the generic
      // message/desc envelope — the third command path (workbench) must extract the
      // reason the same way useActionHandler / FormPageContent do (OSS #1212).
      throw commandExecutionError(
        result,
        taskCode,
        runtime.getContext().t,
        runtime.getContext().locale,
      );
    }

    const task: AsyncTaskStatus = result?.data ?? {};
    const status = String(task.status || '').toLowerCase();
    const isTerminal = terminalStatuses.has(status);
    if (isTerminal) onTerminal?.(status, task);
    const now = Date.now();
    const shouldReload =
      lastReloadAt === 0 ||
      isTerminal ||
      reloadIntervalMs <= 0 ||
      now - lastReloadAt >= reloadIntervalMs;
    if (shouldReload) {
      await reloadDataSources(runtime, reloadIds);
      lastReloadAt = Date.now();
    }

    if (isTerminal) {
      if (status === 'completed') return task.resultData ?? {};
      if (status === 'cancelled') throw new Error('Task cancelled');
      throw new Error(task.errorMessage || task.message || 'Async task failed');
    }

    await delay(intervalMs);
  }

  throw new Error('Async task timed out');
}

function readFirstPath(source: any, paths: string[]): any {
  for (const path of paths) {
    const value = readPath(source, path);
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return value;
    }
  }
  return undefined;
}

function resolveDownloadUrl(commandResult: any, downloadConfig: any): string | undefined {
  if (!downloadConfig) return undefined;
  const data = unwrapCommandData(commandResult);
  const config = downloadConfig === true ? {} : downloadConfig;
  if (config.fileIdField) return resolveCommandFileDownload(commandResult, config);
  const url = readFirstPath(
    data,
    [config.urlField, config.downloadUrlField, 'downloadUrl', 'url'].filter(Boolean),
  );
  if (url) return String(url);

  const fileId = readFirstPath(
    data,
    [config.fileIdField, 'fileId', 'exportFileId', 'id', 'pid'].filter(Boolean),
  );
  if (!fileId) return undefined;
  return `/api/file/download/${encodeURIComponent(String(fileId))}`;
}

/**
 * Legal workbench action verbs. Kept as a named list so the static gate
 * (auraboot/scripts/check-dsl-actions.mjs, via sync-dsl-action-catalog.mjs)
 * derives the same set from this file and stays drift-free. If you add a verb,
 * add its `if (config.action === '<verb>')` branch below — the parser reads the
 * branch conditions, so the catalog updates itself.
 */
const KNOWN_WORKBENCH_ACTIONS = [
  'state.set',
  'form.reset',
  'dataSource.reload',
  'navigate',
  'command.execute',
];

/** Capture a single invocation before a confirmation or other asynchronous UI. */
export function prepareSimpleWorkbenchAction(
  runtime: SchemaRuntime,
  config: any,
  onProgress?: (active: boolean) => void,
): () => Promise<any> {
  const resolved = config
    ? { ...config, args: snapshotActionValue(resolveRuntimeValue(runtime, config.args)) }
    : config;
  return () => executePreparedWorkbenchAction(runtime, resolved, onProgress);
}

export async function executeSimpleWorkbenchAction(
  runtime: SchemaRuntime,
  config: any,
): Promise<any> {
  return prepareSimpleWorkbenchAction(runtime, config)();
}

async function executePreparedWorkbenchAction(runtime: SchemaRuntime, config: any, onProgress?: (active: boolean) => void): Promise<any> {
  if (!config) return;
  if (!KNOWN_WORKBENCH_ACTIONS.includes(config.action)) {
    // An unrecognized action used to fall through every branch below and return
    // silently: a wrong-dialect object action ({ type: 'api', ... }), an invented
    // verb ('api'), or a typo'd arg key produced a DEAD BUTTON with zero signal —
    // no console log, no toast, no audit row. That is the exact footgun that shipped
    // to a golden-green page (ENT#784 CS 坐席台). Fail loudly instead, so real-browser
    // golden verification and the console point straight at the offending action.
    // The static gate catches these before runtime; this is the backstop for
    // anything it does not model.
    const shape =
      config.action && typeof config.action === 'object'
        ? 'an object — a workbench action is a string verb + args, not the ' +
          'ActionRegistry { type, ... } shape used by table rowActions'
        : JSON.stringify(config.action);
    const message =
      `[workbench] unknown action ${shape}. ` +
      `Legal verbs: ${KNOWN_WORKBENCH_ACTIONS.join(' | ')}. ` +
      'A backend write must be modeled as command.execute — there is no "api" action here.';
    console.error(message, config);
    showCommandFeedback(runtime, {}, 'unknownAction', 'error', message);
    throw new Error(message);
  }
  if (config.action !== 'command.execute') onProgress?.(true);
  if (config.action === 'state.set' && config.args && typeof config.args === 'object') {
    Object.entries(config.args).forEach(([key, value]) => {
      writeRuntimeState(runtime, key, value);
    });
    return;
  }

  if (config.action === 'form.reset') {
    const stateManager = runtime.getStateManager?.();
    const scopeId = runtime.getScopeId?.();
    if (!stateManager || !scopeId || !stateManager.getScope(scopeId)) {
      throw new Error('[workbench] form.reset requires an active scoped form');
    }
    // Resolve explicit targets before clearing the current form's input values.
    const args = resolveRuntimeValue(runtime, config.args);
    stateManager.resetForm(scopeId);
    await reloadDataSources(runtime, resolveReloadIds(args));
    return;
  }

  if (config.action === 'dataSource.reload') {
    const args = config.args;
    await reloadDataSources(runtime, resolveReloadIds(args));
    return;
  }

  if (config.action === 'navigate') {
    const args = config.args || {};
    const path = resolveWorkbenchNavigatePath(args);
    if (!path) {
      throw new Error('[workbench] navigate requires args.path or args.to');
    }
    runtime.navigateTo(appendRouteContext(path, args.context));
    return;
  }

  if (config.action === 'command.execute') {
    const args = config.args || {};
    const command = args.command ?? args.commandCode;
    if (!command) {
      throw new Error('[workbench] command.execute requires args.command');
    }
    const feedback = resolveFeedback(args);

    // inputFields sugar: pop a FormDialog, collect fields, merge into the command payload.
    // Same capability as ActionRegistry's command.execute. workbench-action-bar buttons run
    // THIS path (not ActionRegistry), so the platform inputFields feature must be wired here
    // too — otherwise a detail-page action with inputFields silently skips the form and fails
    // (the cr_account "导入凭据" gate-gap, caught by the credential golden).
    mergeCommandInputPayload(args.payload || {}, {}, args.inputFieldsPayloadKey);
    // Existing DMS reload may resolve after retaining an error/cache; no strict read capability here.
    const submissionFeedback = createPromptSubmissionFeedback({
      t: runtime.getContext().t,
      locale: runtime.getContext().locale,
    });
    let collectedInputs: Record<string, any> = {};
    let inputFields = args.inputFields,
      commandPayload = args.payload || {},
      inputSignal: AbortSignal | undefined;
    const remoteInput = args.inputFieldsSource !== undefined;
    const inputContext = remoteInput
      ? snapshotActionValue(runtime.getContext())
      : runtime.getContext();
    try {
      if (remoteInput) {
        // Fetching the authoritative form and submitting it are separate requests.
        // Keep the action locked, but clear progress while the user edits.
        onProgress?.(true);
        const loaded = await loadCommandInputSource(
          args.inputFieldsSource,
          commandPayload,
          fetchResult,
          {
            staticFields: args.inputFields,
            t: inputContext.t,
            locale: inputContext.locale,
          },
        );
        onProgress?.(false);
        inputFields = loaded.fields;
        commandPayload = loaded.payload;
        inputSignal = loaded.signal;
        mergeCommandInputPayload(commandPayload, {}, args.inputFieldsPayloadKey);
      }
      if (Array.isArray(inputFields) && inputFields.length > 0) {
        const { promptInputForm } = await import('~/framework/meta/runtime/actions/ActionRegistry');
        collectedInputs = await promptInputForm(
          inputFields,
          args.inputFieldsTitle,
          fetchResult,
          args.inputFieldsSubmitLabel,
          inputContext,
          { t: inputContext.t, locale: inputContext.locale },
          args.inputFieldsPresentation,
          inputSignal,
          submissionFeedback,
          { bindingsResolved: true },
        );
      }
    } catch (error) {
      submissionFeedback.dispose();
      if (error instanceof ActionCancelledError) return;
      if (remoteInput)
        showCommandFeedback(
          runtime,
          feedback,
          'errorMessage',
          'error',
          error instanceof Error ? error.message : 'Unable to prepare the form',
        );
      throw error;
    }

    try {
      const targetRecordPid = args.targetRecordPid ?? args.targetRecordId;
      const operationType = args.operationType
        ? String(args.operationType).toUpperCase()
        : undefined;
      const versionInput = args.expectedVersion;
      const expectedVersion =
        versionInput === undefined
          ? undefined
          : typeof versionInput === 'number' ||
              (typeof versionInput === 'string' && versionInput.trim() !== '')
            ? Number(versionInput)
            : Number.NaN;
      if (
        expectedVersion !== undefined &&
        (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)
      ) {
        throw new Error(
          '[workbench] command.execute expectedVersion must be a non-negative integer',
        );
      }
      const params: Record<string, any> = {
        expectedVersion,
        targetRecordPid,
        operationType,
        payload: mergeCommandInputPayload(
          commandPayload,
          collectedInputs,
          args.inputFieldsPayloadKey,
        ),
      };
      if (args.idempotent === true) params.clientRequestId = crypto.randomUUID();
      // Upload only after the form and command preflight succeed. Reuse the platform
      // multipart bridge; browser authentication stays in the same-origin BFF session.
      // Neither File bytes nor a DSL-supplied upload URL belong in command JSON.
      if (args.promptUpload) {
        const promptUpload = args.promptUpload;
        const file =
          resolvePromptUploadFile(promptUpload, params.payload) ??
          (await pickFile(resolvePromptUploadAccept(promptUpload)));
        if (!file) return;
        try {
          const fileId = await uploadCommandFile(file);
          params.payload = {
            ...params.payload,
            ...resolvePromptUploadReviewPayload(promptUpload, params.payload),
            [resolvePromptUploadKey(promptUpload)]: fileId,
            [resolvePromptUploadFilenameKey(promptUpload)]: file.name,
          };
        } catch (error) {
          showCommandFeedback(
            runtime,
            feedback,
            'errorMessage',
            'error',
            error instanceof Error ? error.message : `${command} failed`,
          );
          throw error;
        }
      }
      if (targetRecordPid) {
        params.targetRecordPid = targetRecordPid;
      }
      // Strict CAS contract (#1752): existing-target mutations must carry the
      // expectedVersion observed by the caller. Workbench drawers confirm rows
      // resolved from list data, so when the caller passed no version we send the
      // command once; a CAS_VERSION_REQUIRED conflict names the target model, and
      // we complete the version handshake with its current row_version.
      Object.keys(params).forEach((key) => {
        if (params[key] === undefined) delete params[key];
      });

      const sendCommand = () =>
        fetchResult(`/api/meta/commands/execute/${command}`, {
          method: 'post',
          params,
        });
      onProgress?.(true);
      let result = await sendCommand();
      if (
        !isSuccessResult(result) &&
        (result as any)?.context?.errorCode === 'CAS_VERSION_REQUIRED' &&
        targetRecordPid
      ) {
        const conflictModel = (result as any)?.context?.modelCode || String(command).split(':')[0];
        const recordResult = await fetchResult(
          `/api/dynamic/${encodeURIComponent(conflictModel)}/${encodeURIComponent(targetRecordPid)}`,
          { method: 'get' },
        );
        if (isSuccessResult(recordResult)) {
          const record = (recordResult as any)?.data?.data ?? (recordResult as any)?.data;
          const version = Number(record?.row_version ?? record?.rowVersion);
          if (Number.isFinite(version)) {
            params.expectedVersion = version;
            result = await sendCommand();
          }
        }
      }
      if (result?.code === 'OFFLINE_QUEUED') {
        // Device capture confirms neither a posting nor a rejection. Only replay
        // can refresh the affected views; skip success actions and error reloads.
        submissionFeedback.completeResult(result);
        if (submissionFeedback.requestId === undefined) {
          const message = deviceCaptureMessage(runtime.getContext().locale);
          showCommandFeedback(runtime, {}, 'pendingMessage', 'info', message);
        }
        return;
      }
      if (!isSuccessResult(result)) {
        // B-002 (DR-20260715-B-002): a business-rejected command puts the real,
        // localized reason in context.detail; message/desc are the generic envelope.
        // Use the shared extractor so the workbench toast shows the reason (not
        // "Business error"), matching useActionHandler / FormPageContent (OSS #1212).
        throw commandExecutionError(
          result,
          command,
          runtime.getContext().t,
          runtime.getContext().locale,
        );
      }

      const reloadIds = resolveReloadIds(args.reload);
      const dispatch = unwrapCommandData(result);
      const asyncDispatched = isAsyncDispatch(dispatch);
      if (isAsyncDispatch(dispatch)) {
        result = await pollWorkbenchAsyncTask(
          runtime,
          dispatch.taskCode,
          reloadIds,
          args,
          (status, task) => {
            const outcome = unwrapCommandData(task.resultData ?? {});
            if (status === 'completed' && !isBusinessRejected(outcome))
              submissionFeedback.completeResult(outcome, true);
            else
              submissionFeedback.fail(
                new Error(
                  status === 'completed'
                    ? String(outcome.message || outcome.reason || 'Command rejected')
                    : task.errorMessage ||
                        task.message ||
                        (status === 'cancelled' ? 'Task cancelled' : 'Async task failed'),
                ),
              );
          },
        );
      }

      const resultData = unwrapCommandData(result);
      if (isBusinessRejected(resultData))
        submissionFeedback.fail(
          new Error(String(resultData.message || resultData.reason || 'Command rejected')),
        );
      else submissionFeedback.completeResult(resultData, true);
      if (!asyncDispatched) {
        await reloadDataSources(runtime, reloadIds);
      }
      const { downloadBase64CommandArtifact } =
        await import('~/framework/meta/runtime/actions/ActionRegistry');
      downloadBase64CommandArtifact(resultData);
      if (isBusinessRejected(resultData)) {
        showCommandFeedback(
          runtime,
          feedback,
          'rejectedMessage',
          'warning',
          resultData.message || resultData.reason,
          Boolean(resultData.message),
        );
      } else {
        const downloadUrl = resolveDownloadUrl(result, args.download);
        if (args.download?.fileIdField && !downloadUrl) {
          const key = 'command.download.fileUnavailable';
          const fallback =
            'The record does not provide an accessible file. Ask an administrator to check access.';
          const message = runtime.getContext?.().t?.(key);
          throw new Error(!message || message === key ? fallback : message);
        }
        if (downloadUrl) {
          await downloadWithAuth(
            downloadUrl,
            args.download?.fileIdField
              ? { requireAttachment: true, requireNonEmpty: true }
              : undefined,
          );
        }
        showCommandFeedback(runtime, feedback, 'successMessage', 'success');
      }
      return resultData;
    } catch (error) {
      submissionFeedback.fail(error);
      const reloadOnErrorIds = resolveReloadIds(args.reloadOnError);
      if (
        typeof reloadOnErrorIds === 'string' ||
        (Array.isArray(reloadOnErrorIds) && reloadOnErrorIds.length > 0)
      ) {
        try {
          await reloadDataSources(runtime, reloadOnErrorIds);
        } catch (reloadError) {
          console.error('[workbench] command error-state reload failed:', reloadError);
        }
      }
      showCommandFeedback(
        runtime,
        feedback,
        'errorMessage',
        'error',
        error instanceof Error ? error.message : `${command} failed`,
      );
      throw error;
    } finally {
      submissionFeedback.finalize();
    }
  }
}
