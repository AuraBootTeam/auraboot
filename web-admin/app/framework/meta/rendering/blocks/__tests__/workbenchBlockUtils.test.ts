import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExpressionEvaluator } from '~/framework/meta/runtime/expression/evaluator';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import { ScopedStateManager } from '~/framework/meta/runtime/state/scoped-state';

const { fetchResultMock } = vi.hoisted(() => ({
  fetchResultMock: vi.fn(),
}));

vi.mock('~/shared/services/http-client', () => ({
  fetchResult: fetchResultMock,
}));

import { executeSimpleWorkbenchAction, readPath, writeRuntimeState } from '../workbenchBlockUtils';

function makeRuntime(overrides: Partial<any> = {}): SchemaRuntime {
  const context: Record<string, any> = {
    locale: 'en-US',
    t: (k: string) => k,
    form: {},
    global: {},
    state: {
      selectedLine: { pid: 'LINE-1' },
      selectedCandidate: { materialCode: 'MAT-001' },
    },
  };
  const updateState = vi.fn((scopeId: string, key: string, value: any) => {
    context.state[key] = value;
  });
  const reload = vi.fn().mockResolvedValue(undefined);
  const notifyStateChanged = vi.fn().mockResolvedValue(undefined);
  const stub = {
    getContext: () => context,
    getEvaluator: () => ({
      evaluateCondition: () => true,
      evaluateTemplate: (tpl: string) => tpl,
      evaluateObject: (obj: any) => obj,
    }),
    getDataSourceManager: () => ({
      reload,
      notifyStateChanged,
    }),
    getStateManager: () => ({
      updateState,
      getContext: () => context,
    }),
    getScopeId: () => 'scope-1',
    __reload: reload,
    __updateState: updateState,
    __notifyStateChanged: notifyStateChanged,
    ...overrides,
  };
  return stub as unknown as SchemaRuntime;
}

describe('workbenchBlockUtils action runner', () => {
  it('preserves the legacy version handshake for an unkeyed action with no prior version', async () => {
    fetchResultMock.mockReset();
    fetchResultMock
      .mockResolvedValueOnce({ code: '40900', context: { errorCode: 'CAS_VERSION_REQUIRED', modelCode: 'catalog' } })
      .mockResolvedValueOnce({ code: '0', data: { row_version: 0 } })
      .mockResolvedValueOnce({ code: '0', data: {} });
    await executeSimpleWorkbenchAction(makeRuntime(), {
      action: 'command.execute',
      args: { command: 'catalog:edit_media', targetRecordPid: 'catalog-1' },
    });
    expect(fetchResultMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/meta/commands/execute/catalog:edit_media',
      '/api/dynamic/catalog/catalog-1',
      '/api/meta/commands/execute/catalog:edit_media',
    ]);
    expect(fetchResultMock.mock.calls[2][1].params.expectedVersion).toBe(0);
  });

  it.each([{ expectedVersion: 0 }, { expectedVersion: 7 }, { idempotent: true }])(
    'does not rebase a reviewed or keyed write %j',
    async (options) => {
      fetchResultMock.mockReset();
      fetchResultMock.mockResolvedValueOnce({
        code: '40900',
        context: { errorCode: 'CAS_VERSION_REQUIRED', modelCode: 'catalog' },
      });
      await expect(executeSimpleWorkbenchAction(makeRuntime(), {
        action: 'command.execute',
        args: { command: 'catalog:edit_media', targetRecordPid: 'catalog-1', ...options },
      })).rejects.toThrow();
      expect(fetchResultMock).toHaveBeenCalledTimes(1);
      const sent = fetchResultMock.mock.calls[0][1].params;
      if ('expectedVersion' in options) expect(sent.expectedVersion).toBe(options.expectedVersion);
      else expect(sent.clientRequestId).toBeTruthy();
    },
  );

  it.each([['zh-CN', '请勿重复提交。联网后用原账号核对作业状态'], ['en-US', 'Do not submit again. Reconnect with the same account']])(
    'keeps device captures pending without running success or failure actions in %s',
    async (locale, text) => {
      const toast = vi.fn();
      const runtime = makeRuntime({ getShowToast: () => toast }) as any;
      runtime.getContext().locale = locale;
      fetchResultMock.mockResolvedValueOnce({ code: 'OFFLINE_QUEUED', message: 'Gateway error' });
      await executeSimpleWorkbenchAction(runtime, {
        action: 'command.execute',
        args: {
          command: 'inv:confirm_warehouse_in', reload: ['receipts'], reloadOnError: ['exceptions'],
          feedback: { successMessage: 'Posted', errorMessage: 'Rejected' },
        },
      });
      expect(toast).toHaveBeenCalledTimes(1);
      expect(toast).toHaveBeenCalledWith(expect.stringContaining(text), 'info');
      expect(runtime.__reload).not.toHaveBeenCalled();
    },
  );

  it('does not interpret a resolved business value again when opening an input form', async () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().state.selectedLine.altText = '\$\{state.secret}';
    runtime.getContext().state.secret = 'must-not-replace-business-text';
    let observed: any;
    window.addEventListener(
      'dialog:form',
      ((event: CustomEvent) => {
        observed = event.detail.defaults;
        event.detail.onSubmit(event.detail.defaults);
      }) as EventListener,
      { once: true },
    );
    await executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'catalog:edit_media',
        inputFields: [
          { field: 'altText', type: 'text', defaultValue: '\$\{state.selectedLine.altText}' },
        ],
      },
    });
    expect(observed).toEqual({ altText: '\$\{state.secret}' });
    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/catalog:edit_media',
      expect.objectContaining({
        params: expect.objectContaining({ payload: { altText: '\$\{state.secret}' } }),
      }),
    );
  });

  beforeEach(() => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValue({ code: '0', data: {} });
    vi.unstubAllGlobals();
  });

  it('groups dynamic prompt values under a captured payload key without numeric coercion', async () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().dataSource = {
      form: {
        fields: [{ field: 'value_cost', type: 'text', defaultValue: '1234567890123456.79' }],
      },
    };
    window.addEventListener(
      'dialog:form',
      ((event: CustomEvent) => {
        expect(event.detail.defaults.value_cost).toBe('1234567890123456.79');
        event.detail.onSubmit({
          value_cost: event.detail.defaults.value_cost,
          storePid: 'untrusted-input',
        });
      }) as EventListener,
      { once: true },
    );
    await executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'catalog:edit_attributes',
        payload: { storePid: 'captured-store', revision: 'captured-version' },
        inputFields: '${dataSource.form.fields}',
        inputFieldsPayloadKey: 'formInputs',
        idempotent: true,
      },
    });
    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/catalog:edit_attributes',
      expect.objectContaining({
        params: expect.objectContaining({
          payload: {
            storePid: 'captured-store',
            revision: 'captured-version',
            formInputs: { value_cost: '1234567890123456.79', storePid: 'untrusted-input' },
          },
        }),
      }),
    );
    expect(fetchResultMock.mock.calls[0][1].params.clientRequestId).toMatch(/^[a-f0-9-]{36}$/);
  });

  it('rejects unsafe or colliding prompt groups before opening a dialog or dispatching', async () => {
    const listener = vi.fn();
    window.addEventListener('dialog:form', listener);
    try {
      for (const key of ['__proto__', 'constructor', 'a.b', '', null, 'storePid']) {
        await expect(
          executeSimpleWorkbenchAction(makeRuntime() as any, {
            action: 'command.execute',
            args: {
              command: 'catalog:edit_attributes',
              payload: { storePid: 'captured-store' },
              inputFieldsPayloadKey: key,
              inputFields: [{ field: 'value', type: 'text' }],
            },
          }),
        ).rejects.toThrow('Invalid or conflicting command input payload key');
      }
      expect(listener).not.toHaveBeenCalled();
      expect(fetchResultMock).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('dialog:form', listener);
    }
  });

  it('cancelling a grouped prompt never submits its captured command', async () => {
    window.addEventListener(
      'dialog:form',
      ((event: CustomEvent) => event.detail.onCancel()) as EventListener,
      { once: true },
    );
    await executeSimpleWorkbenchAction(makeRuntime() as any, {
      action: 'command.execute',
      args: {
        command: 'catalog:edit_attributes',
        inputFieldsPayloadKey: 'formInputs',
        inputFields: [{ field: 'value', type: 'text' }],
      },
    });
    expect(fetchResultMock).not.toHaveBeenCalled();
  });

  it('evaluates numeric pagination actions and notifies dependent data sources', async () => {
    const runtime = makeRuntime({ getEvaluator: () => new ExpressionEvaluator() }) as any;
    await executeSimpleWorkbenchAction(runtime, {
      action: 'state.set',
      args: { bomPage: '${(state.bomPage || 1) + 1}' },
    });
    expect(runtime.getContext().state.bomPage).toBe(2);
    await executeSimpleWorkbenchAction(runtime, {
      action: 'state.set',
      args: { bomPage: '${state.bomPage - 1}' },
    });
    expect(runtime.getContext().state.bomPage).toBe(1);
    expect(runtime.__notifyStateChanged).toHaveBeenCalledWith('bomPage');
  });

  it('reloads one or more data sources', async () => {
    const runtime = makeRuntime() as any;

    await executeSimpleWorkbenchAction(runtime, {
      action: 'dataSource.reload',
      args: { ids: ['summary', 'lines'] },
    });

    expect(runtime.__reload).toHaveBeenCalledWith(['summary', 'lines']);
  });

  it('uploads confirmed form bytes before sending only the file identity and filename', async () => {
    const runtime = makeRuntime() as any;
    const file = new File(['actual image bytes'], 'catalog.png', { type: 'image/png' });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: '0', data: { fileId: 'file-owned-1' } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    window.addEventListener(
      'dialog:form',
      ((event: CustomEvent) => {
        expect(fetchMock).not.toHaveBeenCalled();
        expect(fetchResultMock).not.toHaveBeenCalled();
        event.detail.onSubmit({ sourceFileId: file, altText: 'Front view' });
      }) as EventListener,
      { once: true },
    );

    await executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'catalog:attach_media',
        payload: { product: 'product-1' },
        inputFields: [{ field: 'sourceFileId', type: 'file', fileValueMode: 'file' }],
        promptUpload: {
          key: 'sourceFileId',
          accept: 'image/png',
          uploadUrl: 'https://untrusted.invalid/upload',
        },
        reload: ['media'],
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/file/upload');
    expect(request).toMatchObject({ method: 'POST', credentials: 'include', headers: {} });
    const uploaded = request.body.get('file') as File;
    expect(uploaded.name).toBe('catalog.png');
    expect(uploaded.type).toBe('image/png');
    const text = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsText(uploaded);
    });
    expect(text).toBe('actual image bytes');
    expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(
      fetchResultMock.mock.invocationCallOrder[0],
    );
    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/catalog:attach_media',
      {
        method: 'post',
        params: {
          payload: {
            product: 'product-1',
            sourceFileId: 'file-owned-1',
            sourceFilename: 'catalog.png',
            altText: 'Front view',
          },
        },
      },
    );
    expect(runtime.__reload).toHaveBeenCalledWith(['media']);
  });

  it('does not upload or execute a command when the input form is cancelled', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    window.addEventListener(
      'dialog:form',
      ((event: CustomEvent) => {
        event.detail.onCancel();
      }) as EventListener,
      { once: true },
    );
    await executeSimpleWorkbenchAction(makeRuntime(), {
      action: 'command.execute',
      args: {
        command: 'catalog:attach_media',
        promptUpload: true,
        inputFields: [{ field: 'source_file_id', type: 'file', fileValueMode: 'file' }],
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fetchResultMock).not.toHaveBeenCalled();
  });

  it('propagates input option errors instead of treating them as cancellation', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    fetchResultMock.mockRejectedValueOnce(new Error('option request failed'));
    await expect(
      executeSimpleWorkbenchAction(makeRuntime(), {
        action: 'command.execute',
        args: {
          command: 'catalog:attach_media',
          promptUpload: true,
          inputFields: [{ field: 'kind', dictCode: 'media_kind' }],
        },
      }),
    ).rejects.toThrow('Unable to load data. Try again.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fetchResultMock).toHaveBeenCalledTimes(1);
    expect(fetchResultMock.mock.calls[0][0]).toContain('/api/meta/dict/');
  });

  it.each([
    {
      name: 'HTTP rejection',
      response: { ok: false, status: 403, json: async () => ({ message: 'Upload denied' }) },
      error: 'Upload denied',
    },
    {
      name: 'missing file identity',
      response: { ok: true, json: async () => ({ code: '0', data: {} }) },
      error: 'no fileId',
    },
  ])('does not execute or reload after upload $name', async ({ response, error }) => {
    const runtime = makeRuntime() as any;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    window.addEventListener(
      'dialog:form',
      ((event: CustomEvent) => {
        event.detail.onSubmit({ source_file_id: new File(['bytes'], 'asset.png') });
      }) as EventListener,
      { once: true },
    );
    await expect(
      executeSimpleWorkbenchAction(runtime, {
        action: 'command.execute',
        args: {
          command: 'catalog:attach_media',
          promptUpload: true,
          reload: ['media'],
          inputFields: [{ field: 'source_file_id', type: 'file', fileValueMode: 'file' }],
        },
      }),
    ).rejects.toThrow(error);
    expect(fetchResultMock).not.toHaveBeenCalled();
    expect(runtime.__reload).not.toHaveBeenCalled();
  });

  it('rejects invalid command versions before any upload or picker', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      executeSimpleWorkbenchAction(makeRuntime(), {
        action: 'command.execute',
        args: {
          command: 'catalog:attach_media',
          expectedVersion: -1,
          promptUpload: true,
        },
      }),
    ).rejects.toThrow('expectedVersion');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fetchResultMock).not.toHaveBeenCalled();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('stops when the standalone file picker is cancelled', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (
      this: HTMLInputElement,
    ) {
      expect(this.accept).toBe('image/png');
      this.dispatchEvent(new Event('cancel'));
    });
    try {
      await executeSimpleWorkbenchAction(makeRuntime(), {
        action: 'command.execute',
        args: {
          command: 'catalog:attach_media',
          promptUpload: { key: 'sourceFileId', accept: 'image/png' },
        },
      });
      expect(click).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(fetchResultMock).not.toHaveBeenCalled();
      expect(document.querySelector('input[type="file"]')).toBeNull();
    } finally {
      click.mockRestore();
    }
  });

  it('clears the active form before reloading explicit sources and preserves other scopes', async () => {
    const stateManager = new ScopedStateManager(
      {} as ConstructorParameters<typeof ScopedStateManager>[0],
    );
    stateManager.createScope('filters', {
      form: { keyword: 'Selected vessel', status: 'new' },
      state: { selectedRecord: 'CASE-A' },
    });
    stateManager.createScope('other', { form: { note: 'Keep this draft' } });
    const reload = vi.fn(async (ids: string[]) => {
      expect(ids).toEqual(['events']);
      expect(stateManager.getScope('filters')?.form).toEqual({});
    });
    const runtime = makeRuntime({
      getScopeId: () => 'filters',
      getStateManager: () => stateManager,
      getDataSourceManager: () => ({ reload }),
      getContext: () => stateManager.getContext('filters'),
    });

    await executeSimpleWorkbenchAction(runtime, {
      action: 'form.reset',
      args: { ids: ['events'] },
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(stateManager.getScope('filters')?.state).toEqual({ selectedRecord: 'CASE-A' });
    expect(stateManager.getScope('other')?.form).toEqual({ note: 'Keep this draft' });
  });

  it('rejects form reset without an active scope before loading any data', async () => {
    const runtime = makeRuntime({ getScopeId: () => '' }) as any;
    await expect(
      executeSimpleWorkbenchAction(runtime, {
        action: 'form.reset',
        args: { ids: ['events'] },
      }),
    ).rejects.toThrow(/scoped form/);
    expect(runtime.__reload).not.toHaveBeenCalled();
  });

  it('navigates workbench actions to an explicit path or custom page key', async () => {
    const navigateTo = vi.fn();
    const runtime = makeRuntime({ navigateTo }) as any;

    await executeSimpleWorkbenchAction(runtime, {
      action: 'navigate',
      args: { path: '/p/c/iot_alarm_console_workbench' },
    });

    await executeSimpleWorkbenchAction(runtime, {
      action: 'navigate',
      args: { to: 'iot_remote_diagnosis_workbench' },
    });

    expect(navigateTo).toHaveBeenNthCalledWith(1, '/p/c/iot_alarm_console_workbench');
    expect(navigateTo).toHaveBeenNthCalledWith(2, '/p/c/iot_remote_diagnosis_workbench');
  });

  it('interpolates state references embedded in a workbench navigation path', async () => {
    const navigateTo = vi.fn();
    const runtime = makeRuntime({ navigateTo }) as any;

    await executeSimpleWorkbenchAction(runtime, {
      action: 'navigate',
      args: { to: '/p/crm_account_common/view/${state.selectedLine.pid}' },
    });

    expect(navigateTo).toHaveBeenCalledWith('/p/crm_account_common/view/LINE-1');
  });

  it('encodes resolved navigate context as routeContext query state', async () => {
    const navigateTo = vi.fn();
    const runtime = makeRuntime({ navigateTo }) as any;

    await executeSimpleWorkbenchAction(runtime, {
      action: 'navigate',
      args: {
        to: 'iot_remote_diagnosis_workbench',
        context: {
          source: 'FLEET',
          deviceCode: '${state.selectedLine.pid}',
          emptyValue: '',
        },
      },
    });

    const target = new URL(navigateTo.mock.calls[0][0], 'http://auraboot.local');
    expect(target.pathname).toBe('/p/c/iot_remote_diagnosis_workbench');
    expect(JSON.parse(target.searchParams.get('routeContext') || '{}')).toEqual({
      source: 'FLEET',
      deviceCode: 'LINE-1',
    });
  });

  it('notifies data source dependents after writing runtime state', () => {
    const runtime = makeRuntime() as any;

    writeRuntimeState(runtime, 'selectedLine', { pid: 'LINE-2' });

    expect(runtime.__updateState).toHaveBeenCalledWith('scope-1', 'selectedLine', {
      pid: 'LINE-2',
    });
    expect(runtime.__notifyStateChanged).toHaveBeenCalledWith('selectedLine');
  });

  it('passes the version observed by the DSL action without replacing it with a fresh read', async () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().state.selectedLine.version = 7;
    await executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'tpm:update_project',
        targetRecordPid: '${state.selectedLine.pid}',
        expectedVersion: '${state.selectedLine.version}',
        payload: { tpm_pj_next_action: 'Confirm delivery scope' },
      },
    });
    expect(fetchResultMock).toHaveBeenCalledExactlyOnceWith(
      '/api/meta/commands/execute/tpm:update_project',
      {
        method: 'post',
        params: {
          targetRecordPid: 'LINE-1',
          expectedVersion: 7,
          payload: { tpm_pj_next_action: 'Confirm delivery scope' },
        },
      },
    );
  });

  it.each(['invalid', '', null, true, -1, 1.5])(
    'rejects an invalid explicit version %s before sending a mutation',
    async (version) => {
      await expect(
        executeSimpleWorkbenchAction(makeRuntime(), {
          action: 'command.execute',
          args: {
            command: 'tpm:update_project',
            targetRecordPid: 'LINE-1',
            expectedVersion: version,
            payload: {},
          },
        }),
      ).rejects.toThrow(/expectedVersion/);
      expect(fetchResultMock).not.toHaveBeenCalled();
    },
  );

  it('executes a command with resolved state references and reloads dependencies', async () => {
    const runtime = makeRuntime() as any;

    await executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'bom:confirm_candidate',
        targetRecordPid: '${state.selectedLine.pid}',
        operationType: 'update',
        payload: {
          materialCode: '${state.selectedCandidate.materialCode}',
        },
        reload: ['summary', 'lines'],
      },
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/bom:confirm_candidate',
      {
        method: 'post',
        params: {
          targetRecordPid: 'LINE-1',
          operationType: 'UPDATE',
          payload: {
            materialCode: 'MAT-001',
          },
        },
      },
    );
    expect(runtime.__reload).toHaveBeenCalledWith(['summary', 'lines']);
  });

  it('reloads explicitly configured dependencies after a business command conflict', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: 'CUSTOMER_POOL_CONFLICT',
      message: 'Business error',
      context: { detail: 'Pool item already claimed or assigned' },
    });
    const runtime = makeRuntime() as any;

    await expect(
      executeSimpleWorkbenchAction(runtime, {
        action: 'command.execute',
        args: {
          command: 'crm:claim_pool_customer',
          targetRecordPid: 'POOL-ITEM-1',
          reload: ['poolStats', 'poolQueue'],
          reloadOnError: ['poolStats', 'poolQueue'],
        },
      }),
    ).rejects.toThrow(/already claimed or assigned/i);

    expect(runtime.__reload).toHaveBeenCalledOnce();
    expect(runtime.__reload).toHaveBeenCalledWith(['poolStats', 'poolQueue']);
  });

  it('downloads Base64 command artifacts from the workbench action path', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: {
        success: true,
        data: {
          fileName: 'audit.json',
          contentType: 'application/json',
          contentBase64: btoa('{"schema":"v1"}'),
        },
      },
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:workbench-artifact');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    await executeSimpleWorkbenchAction(makeRuntime() as any, {
      action: 'command.execute',
      args: { command: 'iot_dps_batch_onboarding_job:export_audit', targetRecordPid: 'B1' },
    });

    expect(click).toHaveBeenCalledOnce();
  });

  it('accepts targetRecordId alias for command actions', async () => {
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: { pid: 'QUOTE-1' },
        global: {},
        state: {},
      }),
    }) as any;

    await executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'qo_quote_common:deepseek_price_suggestions',
        targetRecordId: '${form.pid}',
        operationType: 'update',
      },
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/qo_quote_common:deepseek_price_suggestions',
      {
        method: 'post',
        params: {
          targetRecordPid: 'QUOTE-1',
          operationType: 'UPDATE',
          payload: {},
        },
      },
    );
  });

  it('polls async command tasks and throttles dependency reloads while the task is running', async () => {
    const runtime = makeRuntime() as any;
    fetchResultMock
      .mockResolvedValueOnce({
        code: '0',
        data: {
          commandCode: 'qo_quote_common:batch_source_prices',
          data: { async: true, taskCode: 'TASK-PRICE-1', taskType: 'command-handler' },
        },
      })
      .mockResolvedValueOnce({
        code: '0',
        data: { status: 'running', progress: 35, progressMessage: 'Processed 2/7 quote lines' },
      })
      .mockResolvedValueOnce({
        code: '0',
        data: { status: 'running', progress: 70, progressMessage: 'Processed 5/7 quote lines' },
      })
      .mockResolvedValueOnce({
        code: '0',
        data: { status: 'completed', resultData: { processedCount: 7, sourcedCount: 5 } },
      });

    await executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'qo_quote_common:batch_source_prices',
        targetRecordPid: 'QUOTE-1',
        operationType: 'update',
        reload: ['bomPriceMetrics', 'bomPriceWaterfall', 'evidence', 'lines'],
        asyncPollIntervalMs: 0,
        asyncReloadIntervalMs: 3000,
      },
    });

    const urls = fetchResultMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toContain('/api/meta/commands/execute/qo_quote_common:batch_source_prices');
    expect(urls).toContain('/api/async-tasks/TASK-PRICE-1');
    expect(runtime.__reload).toHaveBeenCalledTimes(2);
    expect(runtime.__reload).toHaveBeenLastCalledWith([
      'bomPriceMetrics',
      'bomPriceWaterfall',
      'evidence',
      'lines',
    ]);
  });

  it('does not reload data sources when command execution fails', async () => {
    const runtime = makeRuntime() as any;
    fetchResultMock.mockResolvedValue({
      code: '500',
      message: 'candidate is no longer available',
    });

    await expect(
      executeSimpleWorkbenchAction(runtime, {
        action: 'command.execute',
        args: {
          command: 'bom:confirm_candidate',
          targetRecordPid: '${state.selectedLine.pid}',
          operationType: 'update',
          payload: {
            materialCode: '${state.selectedCandidate.materialCode}',
          },
          reload: ['summary', 'lines'],
        },
      }),
    ).rejects.toThrow('candidate is no longer available');

    expect(runtime.__reload).not.toHaveBeenCalled();
  });

  it('B-002: surfaces localized context.detail over the generic message envelope on command reject', async () => {
    // A business-rejected command puts the real reason in context.detail; message/desc
    // are the generic "Business error" envelope. The workbench path (executeSimpleWorkbenchAction)
    // is the third command path (after useActionHandler / FormPageContent, OSS #1212) and
    // must extract the same way. Pre-fix it threw message ('Business error'); this asserts detail.
    const runtime = makeRuntime() as any;
    fetchResultMock.mockResolvedValue({
      code: '500',
      message: 'Business error',
      desc: 'Business error',
      context: { detail: '库存不足,无法确认入库' },
    });

    await expect(
      executeSimpleWorkbenchAction(runtime, {
        action: 'command.execute',
        args: {
          command: 'tinv:confirm_stock_in',
          targetRecordPid: 'SI-1',
          operationType: 'update',
        },
      }),
    ).rejects.toThrow('库存不足,无法确认入库');

    expect(runtime.__reload).not.toHaveBeenCalled();
  });

  it('downloads the returned file with browser auth after executing a command', async () => {
    const runtime = makeRuntime() as any;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: vi.fn().mockResolvedValue(new Blob(['xlsx'])),
      headers: {
        get: vi.fn().mockReturnValue('attachment; filename="standard-bom.xlsx"'),
      },
    });
    const objectUrl = 'blob:http://localhost/export';
    const createObjectURL = vi.fn().mockReturnValue(objectUrl);
    const revokeObjectURL = vi.fn();
    const click = vi.fn();
    const appendChild = vi.spyOn(document.body, 'appendChild');
    const createElement = vi.spyOn(document, 'createElement');
    fetchResultMock.mockResolvedValue({
      code: '0',
      data: {
        fileId: 'export-file-1',
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    window.localStorage.setItem('jwtToken', 'token-1');
    createElement.mockImplementation((tagName: string) => {
      const element = document.createElementNS(
        'http://www.w3.org/1999/xhtml',
        tagName,
      ) as HTMLAnchorElement;
      if (tagName === 'a') {
        element.click = click;
      }
      return element;
    });

    await executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'bom:regenerate_export',
        targetRecordPid: 'TASK-1',
        reload: ['summary'],
        download: {
          fileIdField: 'fileId',
        },
      },
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/bom:regenerate_export',
      {
        method: 'post',
        params: {
          targetRecordPid: 'TASK-1',
          payload: {},
        },
      },
    );
    expect(fetchMock).toHaveBeenCalledWith('/api/file/download/export-file-1', {
      method: 'GET',
      credentials: 'same-origin',
    });
    expect(createObjectURL).toHaveBeenCalled();
    expect(appendChild).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(runtime.__reload).toHaveBeenCalledWith(['summary']);
  });
});

describe('workbenchBlockUtils unknown-action backstop', () => {
  it('throws and logs for an invented string verb instead of silently no-op-ing', async () => {
    const runtime = makeRuntime() as any;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      executeSimpleWorkbenchAction(runtime, {
        action: 'api',
        args: { command: 'cs:go_online', endpoint: '/api/x' },
      }),
    ).rejects.toThrow(/unknown action/);
    expect(errorSpy).toHaveBeenCalled();
    // The fatal footgun was a dead button with no side effect — assert nothing ran.
    expect(runtime.__reload).not.toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('throws for an object-shaped action (the ActionRegistry/rowActions dialect)', async () => {
    const runtime = makeRuntime() as any;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      executeSimpleWorkbenchAction(runtime, {
        action: { type: 'api', endpoint: '/api/x', body: {} },
      }),
    ).rejects.toThrow(/unknown action an object/);

    errorSpy.mockRestore();
  });

  it('still runs the four legal verbs without throwing', async () => {
    const runtime = makeRuntime() as any;
    await expect(
      executeSimpleWorkbenchAction(runtime, { action: 'state.set', args: { statusFilter: [] } }),
    ).resolves.toBeUndefined();
  });
});

describe('workbenchBlockUtils readPath', () => {
  it('reads nested fields from JSON string values', () => {
    expect(
      readPath(
        {
          reasonBreakdown: '{"match_multi_candidate":48,"unrecognized_category":1}',
        },
        'reasonBreakdown.match_multi_candidate',
      ),
    ).toBe(48);
  });
});

it('never substitutes a root record identifier when the configured file reference is absent', async () => {
  const runtime = makeRuntime() as any;
  fetchResultMock.mockResolvedValue({
    code: '0',
    data: { recordPid: 'TASK-1', id: 'TASK-1', pid: 'TASK-1' },
  });
  const downloadFetch = vi.fn();
  vi.stubGlobal('fetch', downloadFetch);
  await expect(
    executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'bom:download_raw',
        targetRecordPid: 'TASK-1',
        download: { fileIdField: 'fileId' },
      },
    }),
  ).rejects.toThrow('The record does not provide an accessible file');
  expect(downloadFetch).not.toHaveBeenCalled();
});

it('propagates a denied file response and never reports command download success', async () => {
  const toast = vi.fn();
  const runtime = makeRuntime({ getShowToast: () => toast }) as any;
  fetchResultMock.mockResolvedValue({ code: '0', data: { fileId: 'protected-file' } });
  const denied = vi.fn().mockResolvedValue({ ok: false, status: 403, statusText: 'Forbidden' });
  vi.stubGlobal('fetch', denied);
  await expect(
    executeSimpleWorkbenchAction(runtime, {
      action: 'command.execute',
      args: {
        command: 'bom:download_raw',
        targetRecordPid: 'TASK-1',
        download: { fileIdField: 'fileId' },
        feedback: { successMessage: 'Downloaded' },
      },
    }),
  ).rejects.toThrow('403');
  expect(denied).toHaveBeenCalledTimes(1);
  expect(toast.mock.calls.some((call) => call[1] === 'success')).toBe(false);
});
