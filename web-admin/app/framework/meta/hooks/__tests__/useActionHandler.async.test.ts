/**
 * useActionHandler.async.test.ts
 *
 * Pins the handlerParams.async contract on the client: a command that returns
 * { async:true, taskCode } must be polled to completion via the async-task
 * status endpoint (no single long request), and the list reloaded on success.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const fetchResultMock = vi.fn();
const confirmMock = vi.hoisted(() => vi.fn());
vi.mock('~/utils/confirmDialog', () => ({ confirmDialog: confirmMock }));
vi.mock('~/shared/services/http-client', () => ({
  fetchResult: (...args: unknown[]) => fetchResultMock(...args),
}));

import { useActionHandler } from '~/framework/meta/hooks/useActionHandler';
import * as confirmations from '~/utils/confirmDialog';
import * as promptUpload from '~/framework/meta/utils/promptUpload';
import * as actionRegistry from '~/framework/meta/runtime/actions/ActionRegistry';
import type { ButtonConfig } from '~/framework/meta/schemas/types';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';

function makeRuntime(overrides: Record<string, unknown> = {}): SchemaRuntime {
  const context: Record<string, unknown> = {
    locale: 'zh-CN',
    t: (k: string) => k,
    form: {},
    global: {},
    state: {},
    ...overrides,
  };
  return {
    executeHandler: vi.fn(),
    getContext: () => context,
    getShowToast: () => undefined,
    getEvaluator: () => ({ evaluateCondition: () => true, evaluateTemplate: (t: string) => t }),
    getSchema: () => ({ id: 'test', modelCode: 'bom_material_master' }),
    getDataSourceManager: () => ({ getData: () => [], has: () => false, register: vi.fn() }),
    getFlowRunner: () => null,
  } as unknown as SchemaRuntime;
}

describe('useActionHandler - offboarding action propagation', () => {
  it.each(['suspend', 'deactivate', 'remove'])(
    'uses the same %s action for impact and recipient lookup',
    async (action) => {
      fetchResultMock.mockReset();
      fetchResultMock.mockResolvedValue({
        code: '0',
        data: { transferRequired: true, ownedResourceCount: 1 },
      });
      const input = vi
        .spyOn(actionRegistry, 'promptInputForm')
        .mockRejectedValue(new Error('cancelled'));
      try {
        const { result } = renderHook(() =>
          useActionHandler({
            runtime: makeRuntime(),
            navigate: vi.fn() as any,
            tableName: 'tenant_member',
            locale: 'en-US',
            t: (key) => key,
          }),
        );
        await act(async () => {
          await result.current.handleAction(
            {
              code: 'member-offboarding',
              action: {
                type: 'command',
                command: 'admin:suspend_member',
                offboardingAction: action,
              },
            } as unknown as ButtonConfig,
            { pid: 'MEMBER-1' },
          );
        });
        expect(fetchResultMock).toHaveBeenCalledWith(
          '/api/tenant/members/MEMBER-1/offboarding-impact',
          expect.objectContaining({ method: 'get', params: { action } }),
        );
        expect(input).toHaveBeenCalledWith(
          expect.arrayContaining([
            expect.objectContaining({
              field: 'targetMemberPid',
              dataSource: expect.objectContaining({
                endpoint: `/api/tenant/members/\${record.pid}/offboarding-candidates?action=${action}`,
              }),
            }),
          ]),
          expect.anything(),
          expect.anything(),
          undefined,
          expect.anything(),
          expect.objectContaining({ locale: 'en-US' }),
          undefined,
          expect.any(AbortSignal),
          expect.objectContaining({
            completeResult: expect.any(Function),
            fail: expect.any(Function),
          }),
        );
        expect(fetchResultMock).toHaveBeenCalledTimes(1);
      } finally {
        input.mockRestore();
      }
    },
  );
});

describe('useActionHandler - explicit command payload', () => {
  beforeEach(() => {
    fetchResultMock.mockReset();
  });

  it('reports an offline row command as pending without running success or failure handlers', async () => {
    fetchResultMock.mockResolvedValue({ code: 'OFFLINE_QUEUED', message: 'Saved on this device', httpStatus: 503 });
    const showToast = vi.fn();
    const onError = vi.fn();
    const runtime = makeRuntime({ state: {}, form: {} });
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any, showToast,
      tableName: 'example', locale: 'zh-CN', t: ((key: string) => key) as any, onError }));
    await act(async () => result.current.handleAction({ code: 'pick', action: {
      type: 'command', command: 'inv:record_issue_pick', operationType: 'update', payload: { quantity: 1 },
    } } as unknown as ButtonConfig, { pid: 'line', row_version: 7 }));
    expect(result.current.error).toBeNull();
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('请勿重复提交'), 'info');
    expect(onError).not.toHaveBeenCalled();
  });

  it('projects rich selected rows through the canonical sandbox without leaking display fields', async () => {
    fetchResultMock.mockResolvedValue({ code: '0', data: {} });
    const selected = [{ applicationPid: 'app-A', revisionPid: 'rev-A', sourceSnapshotPid: 'source-A', templatePid: 'template-A', applicationName: 'Private display', tupleKey: 'row-key' }];
    const runtime = makeRuntime({ state: { selected }, form: { enabled: false, quantity: '0.000000000000001' } });
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    await act(async () => result.current.handleAction({ code: 'freeze', action: {
      type: 'command', command: 'example:freeze', operationType: 'update', includeRecordPayload: false,
      payload: {
        selections: '${fn.PROJECT_ROWS(state.selected, {applicationPid:"applicationPid", revisionPid:"revisionPid", sourceSnapshotPid:"sourceSnapshotPid", templatePid:"templatePid"}, "applicationPid")}',
        nested: { enabled: '${form.enabled}', quantities: ['${form.quantity}'] },
      },
    } } as unknown as ButtonConfig, { pid: 'root', row_version: 7 }));
    expect(result.current.error).toBeNull();
    expect(fetchResultMock).toHaveBeenCalledOnce();
    expect(fetchResultMock.mock.calls[0][1].params).toEqual({ targetRecordPid: 'root', operationType: 'UPDATE', expectedVersion: 7,
      payload: { selections: [{ applicationPid: 'app-A', revisionPid: 'rev-A', sourceSnapshotPid: 'source-A', templatePid: 'template-A' }],
        nested: { enabled: false, quantities: ['0.000000000000001'] } } });
    expect(selected[0].applicationName).toBe('Private display');
  });

  it('keeps optional paths, typed literals and record text without evaluating returned strings', async () => {
    fetchResultMock.mockResolvedValue({ code: '0', data: {} });
    const when = new Date('2026-10-29T00:00:00Z');
    const runtime = makeRuntime({ form: { zero: 0, enabled: false, name: 'Name', userText: '${window.location}' } });
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    await act(async () => result.current.handleAction({ code: 'save', action: {
      type: 'command', command: 'example:save', operationType: 'update', includeRecordPayload: false,
      payload: { zero: '${form.zero}', enabled: '${form.enabled}', optional: '${form.optional}',
        text: '${form.userText}', caption: '  Before ${form.name} After  ', when },
    } } as unknown as ButtonConfig, { pid: 'root', row_version: 7 }));
    expect(result.current.error).toBeNull();
    expect(fetchResultMock).toHaveBeenCalledOnce();
    expect(fetchResultMock.mock.calls[0][1].params.payload).toEqual({ zero: 0, enabled: false,
      optional: undefined, text: '${window.location}', caption: '  Before Name After  ', when });
  });

  it.each([
    '${fn.PROJECT_ROWS(state.selected, {applicationPid:"missing"}, "applicationPid")}',
    '${fn.PROJECT_ROWS(state.selected, {applicationPid:"constructor.name"}, "applicationPid")}',
    '${window.location}',
  ])('rejects invalid or forbidden computed payloads before transport: %s', async (expression) => {
    const runtime = makeRuntime({ state: { selected: [{ applicationPid: 'app-A' }] } });
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    await act(async () => result.current.handleAction({ code: 'freeze', action: {
      type: 'command', command: 'example:freeze', operationType: 'update', includeRecordPayload: false,
      payload: { selections: expression },
    } } as unknown as ButtonConfig, { pid: 'root', row_version: 7 }));
    expect(fetchResultMock).not.toHaveBeenCalled();
    expect(result.current.error).toBeTruthy();
    expect(result.current.error).not.toContain('PROJECT_ROWS');
    expect(result.current.error).not.toContain('window.location');
  });

  it('retains the reviewed version and exact request identity after an uncertain reply', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: 'NETWORK_ERROR', message: 'Reply lost' });
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: {} });
    const runtime = makeRuntime({ state: { selected: [{ applicationPid: 'a' }] } });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:freeze': { idempotent: true, versionField: 'row_version', payloadFields: ['selections'] },
    } } }) as any;
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    const action = { code: 'freeze', action: { type: 'command', command: 'example:freeze', operationType: 'update', includeRecordPayload: false,
      payload: { selections: '${fn.PROJECT_ROWS(state.selected, {applicationPid:"applicationPid"}, "applicationPid")}' } } } as unknown as ButtonConfig;
    const reviewed = { pid: 'root', row_version: 7 };
    await act(async () => result.current.handleAction(action, reviewed));
    await act(async () => result.current.handleAction(action, reviewed));
    expect(fetchResultMock).toHaveBeenCalledTimes(2);
    const first = fetchResultMock.mock.calls[0][1].params, second = fetchResultMock.mock.calls[1][1].params;
    expect(first.expectedVersion).toBe(7); expect(second.expectedVersion).toBe(7);
    expect(first.clientRequestId).toEqual(expect.any(String));
    expect(second.clientRequestId).toBe(first.clientRequestId);
    expect(second.payload).toEqual({ selections: [{ applicationPid: 'a' }] });
    expect(fetchResultMock.mock.calls.every(([url]) => url === '/api/meta/commands/execute/example:freeze')).toBe(true);
  });

  it.each([{}, { includeRecordPayload: true }, { includeRecordPayload: false }])(
    'separates configured payload from ambient records: %j',
    async (option) => {
      fetchResultMock.mockResolvedValue({ code: '0', data: {} });
      const record = {
        pid: 'receipt-1',
        row_version: 7,
        status: 'draft',
        price: 'forbidden ambient value',
      };
      const { result } = renderHook(() =>
        useActionHandler({
          runtime: makeRuntime(),
          navigate: vi.fn() as any,
          tableName: 'receipt',
          locale: 'en-US',
          t: ((key: string) => key) as any,
        }),
      );
      await act(async () => {
        await result.current.handleAction(
          {
            code: 'add_line',
            action: {
              type: 'command',
              command: 'receipt:add_line',
              operationType: 'update',
              payload: { quantity: '0.1' },
              ...option,
            },
          } as ButtonConfig,
          record,
        );
      });
      expect(result.current.error).toBeNull();
      expect(fetchResultMock).toHaveBeenCalledOnce();
      expect(fetchResultMock.mock.calls[0][1].params).toEqual({
        targetRecordPid: 'receipt-1',
        operationType: 'UPDATE',
        expectedVersion: 7,
        payload:
          option.includeRecordPayload === false
            ? { quantity: '0.1' }
            : { ...record, quantity: '0.1' },
      });
    },
  );

  it.each(['false', 0, null])(
    'rejects malformed includeRecordPayload before dispatch: %j',
    async (includeRecordPayload) => {
      const { result } = renderHook(() =>
        useActionHandler({
          runtime: makeRuntime(),
          navigate: vi.fn() as any,
          tableName: 'receipt',
          locale: 'en-US',
          t: ((key: string) => key) as any,
        }),
      );
      await act(async () => {
        await result.current.handleAction(
          {
            code: 'add_line',
            action: {
              type: 'command',
              command: 'receipt:add_line',
              operationType: 'update',
              includeRecordPayload,
            },
          } as unknown as ButtonConfig,
          { pid: 'receipt-1', row_version: 7 },
        );
      });
      expect(fetchResultMock).not.toHaveBeenCalled();
      expect(result.current.error).toBeTruthy();
    },
  );

  it('merges prompted fields into an isolated payload while preserving record expressions and CAS', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: { pid: 'receipt-1', row_version: 8, status: 'draft' },
    });
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: {} });
    const prompt = vi
      .spyOn(actionRegistry, 'promptInputForm')
      .mockResolvedValue({ orderLinePid: 'line-1', quantity: '0.1' });
    const errors: Error[] = [];
    try {
      const { result } = renderHook(() =>
        useActionHandler({
          runtime: makeRuntime(),
          navigate: vi.fn() as any,
          tableName: 'receipt',
          locale: 'en-US',
          t: ((key: string) => key) as any,
          onError: (error) => errors.push(error),
        }),
      );
      await act(async () => {
        await result.current.handleAction(
          {
            code: 'add_line',
            action: {
              type: 'command',
              command: 'receipt:add_line',
              operationType: 'update',
              includeRecordPayload: false,
              payload: {},
              inputFields: [{ field: 'quantity', type: 'text' }],
            },
          } as unknown as ButtonConfig,
          { pid: 'receipt-1', row_version: 7, status: 'draft' },
        );
      });
      expect(errors).toEqual([]);
      expect(result.current.error).toBeNull();
      expect(fetchResultMock.mock.calls[1][1].params).toEqual({
        targetRecordPid: 'receipt-1',
        operationType: 'UPDATE',
        expectedVersion: 8,
        payload: { orderLinePid: 'line-1', quantity: '0.1' },
      });
      expect(prompt.mock.calls[0][4]).toMatchObject({
        record: { pid: 'receipt-1', row_version: 8 },
      });
    } finally {
      prompt.mockRestore();
    }
  });
});

describe('useActionHandler - handlerParams.async polling', () => {
  beforeEach(() => {
    fetchResultMock.mockReset();
    confirmMock.mockReset();
  });

  it.each([
    [{}, 'default'],
    [{ confirmVariant: 'default' }, 'default'],
    [{ danger: true }, 'danger'],
    [{ variant: 'danger' }, 'danger'],
  ] as const)(
    'uses the declared confirmation intent and cancels before dispatch: %j',
    async (intent, expectedVariant) => {
      confirmMock.mockResolvedValue(false);
      const { result } = renderHook(() =>
        useActionHandler({
          runtime: makeRuntime(),
          navigate: vi.fn() as any,
          tableName: 'inv_arrival_notice',
          locale: 'zh-CN',
          t: ((key: string, _params?: any, fallback?: string) => fallback ?? key) as any,
        }),
      );
      await act(async () => {
        await result.current.handleAction(
          {
            code: 'convert_to_inbound',
            confirm: 'Generate a draft receipt?',
            ...intent,
            action: { type: 'command', command: 'inv:convert_notice_to_inbound' },
          } as unknown as ButtonConfig,
          { pid: 'notice-1' },
        );
      });
      expect(confirmMock).toHaveBeenCalledWith(
        expect.objectContaining({ variant: expectedVariant }),
      );
      expect(fetchResultMock).not.toHaveBeenCalled();
      expect(result.current.loading).toBe(false);
    },
  );

  it('normalizes rejected HTTP command errors before displaying detail feedback', async () => {
    fetchResultMock.mockRejectedValue(
      new Error(
        'Plugin handler execution failed: Insufficient stock for product [01SECRET-PID] at the line location: required 5.00, available 2.00',
      ),
    );
    const showToast = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'inv_outbound',
        locale: 'zh-CN',
        t: ((key: string) => key) as any,
        showToast,
      }),
    );
    await act(async () => {
      await result.current.handleAction(
        {
          code: 'confirm_other_out',
          action: { type: 'command', command: 'inv:confirm_other_out' },
        } as unknown as ButtonConfig,
        { pid: 'issue-1', row_version: 1 },
      );
    });
    expect(result.current.error).toBe(
      '所选库位库存不足：需要 5.00，可用 2.00。请调整数量或选择其他库位。',
    );
    expect(showToast).toHaveBeenCalledWith(result.current.error, 'error');
    expect(result.current.loading).toBe(false);
  });

  it('keeps the action loading until the post-command detail refresh settles', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: { commandCode: 'inv:record_shipment_tracking', phaseReached: 'completed' },
    });
    let resolveRefresh!: () => void;
    const loadData = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'inv_shipment',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { loadData } as any,
      }),
    );
    const button = {
      code: 'tracking',
      action: {
        type: 'command',
        command: 'inv:record_shipment_tracking',
        operationType: 'update',
      },
    } as unknown as ButtonConfig;

    let actionPromise!: Promise<void>;
    act(() => {
      actionPromise = result.current.handleAction(button, { pid: 'shipment-1', row_version: 5 });
    });
    await waitFor(() => expect(loadData).toHaveBeenCalledTimes(1));
    expect(result.current.loading).toBe(true);

    resolveRefresh();
    await act(async () => actionPromise);
    expect(result.current.loading).toBe(false);
    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/inv:record_shipment_tracking',
      expect.objectContaining({
        params: expect.objectContaining({
          targetRecordPid: 'shipment-1',
          expectedVersion: 5,
        }),
      }),
    );
  });

  it('polls the async task to completion and reloads, instead of treating the immediate ack as the result', async () => {
    // 1) command execute → immediate async ack; 2) task poll → completed.
    fetchResultMock
      // Command engine wraps the handler ack one level deep (result.data.data).
      .mockResolvedValueOnce({
        code: '0',
        data: {
          commandCode: 'c',
          phaseReached: 'completed',
          data: { async: true, taskCode: 'T1', taskType: 'command-handler' },
        },
      })
      .mockResolvedValueOnce({
        code: '0',
        data: {
          status: 'completed',
          inputParams: {
            handlerParams: {
              taskPresentation: {
                title: { 'zh-CN': '物料导入' },
                metrics: [{ field: 'importedRows', label: { 'zh-CN': '导入行数' } }],
              },
            },
          },
          resultData: { importedRows: 35924 },
        },
      });

    const loadData = vi.fn().mockResolvedValue(undefined);
    const showToast = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'bom_material_master',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        showToast,
        context: { loadData } as any,
      }),
    );

    const button = {
      code: 'import_current_library',
      label: 'Import',
      action: { type: 'command', command: 'bom:import_material_library' },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    // Polled the async-task status endpoint (not just the execute call).
    const urls = fetchResultMock.mock.calls.map((c) => String(c[0]));
    expect(
      urls.some((u) => u.includes('/api/meta/commands/execute/bom:import_material_library')),
    ).toBe(true);
    expect(urls.some((u) => u.includes('/api/async-tasks/T1'))).toBe(true);
    // Success path reloaded the list.
    expect(loadData).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('后台处理'), 'info');
    // Modal state was populated and polled through to the terminal task, so the
    // host can render <AsyncTaskProgressModal task={activeTask}/> with the final
    // summary (not just a fire-and-forget toast).
    expect(result.current.activeTask).not.toBeNull();
    expect(result.current.activeTask?.status).toBe('completed');
    expect(result.current.activeTask?.taskLabel).toBe('Import');
    expect(result.current.activeTask?.resultData).toEqual({ importedRows: 35924 });
    expect(result.current.activeTask?.presentation).toEqual({
      title: { 'zh-CN': '物料导入' },
      metrics: [{ field: 'importedRows', label: { 'zh-CN': '导入行数' } }],
    });
    // Dismissing clears the modal.
    act(() => result.current.clearActiveTask());
    expect(result.current.activeTask).toBeNull();
  });

  it('downloads a base64 command artifact from a regular DSL command button', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: {
        fileName: 'crm-customer-pool-import-template.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        contentBase64: 'UEsDBAo=',
      },
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:customer-pool-template'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
    let downloadedName = '';
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function captureDownload(this: HTMLAnchorElement) {
        downloadedName = this.download;
      });
    const loadData = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'crm_customer_pool_common',
        locale: 'zh-CN',
        t: ((key: string, _params?: any, fallback?: string) => fallback ?? key) as any,
        context: { loadData } as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction(
        {
          code: 'download_import_template',
          action: {
            type: 'command',
            command: 'crm:download_customer_pool_import_template',
            operationType: 'UPDATE',
          },
        } as unknown as ButtonConfig,
        { pid: 'POOL-1' },
      );
    });

    expect(clickSpy).toHaveBeenCalledOnce();
    expect(downloadedName).toBe('crm-customer-pool-import-template.xlsx');
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    clickSpy.mockRestore();
  });

  it('surfaces temporary passwords returned by administrator reset commands', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: {
        commandCode: 'admin:reset_member_password',
        phaseReached: 'completed',
        data: { action: 'reset_password', tempPassword: 'TempPass1!', adminManaged: true },
      },
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const showToast = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'tenant_member',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        showToast,
      }),
    );

    await act(async () => {
      await result.current.handleAction(
        {
          code: 'reset-password',
          label: 'Reset Password',
          action: { type: 'command', command: 'admin:reset_member_password' },
        } as unknown as ButtonConfig,
        { pid: 'mbr-1' },
      );
    });

    expect(writeText).toHaveBeenCalledWith('TempPass1!');
    expect(showToast).toHaveBeenCalledWith(
      'Temporary password generated and copied when permitted',
      'success',
    );
  });

  it.each([0, '7', null, '', false, -1, 1.5, 'abc', Number.MAX_SAFE_INTEGER + 1])(
    'uses the reviewed version of a projected target without a raw read (%s)',
    async (version) => {
      const row = { orderId: 'order-1', version };
      const valid = version === 0 || version === '7';
      const listener = vi.fn((event: Event) => {
        row.version = 42;
        (event as CustomEvent).detail.onSubmit({ quantity: 1 });
      });
      window.addEventListener('dialog:form', listener);
      fetchResultMock.mockResolvedValueOnce({ code: '0', data: { success: true } });
      const { result } = renderHook(() =>
        useActionHandler({
          runtime: makeRuntime({}),
          navigate: vi.fn() as any,
          tableName: 'notice',
          locale: 'en-US',
          t: ((k: string) => k) as any,
          context: { loadData: vi.fn() } as any,
        }),
      );
      try {
        await act(async () =>
          result.current.handleAction(
            {
              code: 'send',
              action: {
                type: 'command',
                command: 'test:send',
                operationType: 'update',
                targetRecordPid: '${row.orderId}',
                expectedVersion: '${row.version}',
                includeRecordPayload: false,
                inputFields: [{ field: 'quantity', type: 'number', label: 'Quantity' }],
              },
            } as unknown as ButtonConfig,
            row,
          ),
        );
        expect(listener).toHaveBeenCalledTimes(valid ? 1 : 0);
        expect(fetchResultMock).toHaveBeenCalledTimes(valid ? 1 : 0);
        if (valid) {
          expect(fetchResultMock).toHaveBeenCalledWith(
            '/api/meta/commands/execute/test:send',
            expect.objectContaining({
              params: expect.objectContaining({
                expectedVersion: Number(version),
                targetRecordPid: 'order-1',
                payload: { quantity: 1 },
              }),
            }),
          );
        } else {
          expect(result.current.error).toBeTruthy();
        }
      } finally {
        window.removeEventListener('dialog:form', listener);
      }
    },
  );

  it('refreshes a versioned record before opening command inputs and pins that version through submit', async () => {
    const oldRecord = { pid: 'quote-1', row_version: 2, count: 1 };
    const freshRecord = { pid: 'quote-1', row_version: 4, count: 3 };
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: freshRecord });
    fetchResultMock.mockResolvedValueOnce({ code: '41001', message: 'Version conflict' });
    let defaults: Record<string, unknown> = {};
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      defaults = detail.defaults;
      expect(detail.title).toBe('Adjust · quote-1');
      expect(
        detail.presentation.summary.items.map((item: { value: string }) => item.value),
      ).toEqual(['quote-1', '3']);
      oldRecord.row_version = 9;
      oldRecord.count = 99;
      // A concurrent writer after the dialog opens must still cause a conflict;
      // never fetch a newer version at submit or replay the command automatically.
      detail.onSubmit({ count: 5 });
    });
    window.addEventListener('dialog:form', listener);
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime({ form: oldRecord }),
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'en-US',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { data: oldRecord, loadData: vi.fn() } as any,
      }),
    );
    try {
      await act(async () =>
        result.current.handleAction({
          code: 'edit',
          action: {
            type: 'command',
            command: 'qo_quote_common:recompute_quantities',
            inputFieldsTitle: 'Adjust · ${record.pid}',
            inputFieldsPresentation: {
              width: 600,
              showClose: true,
              summary: { columns: 2, fields: [{ field: 'pid' }, { field: 'count' }] },
            },
            inputFields: [
              { field: 'count', type: 'number', label: 'Count', defaultValue: '${form.count}' },
            ],
          },
        } as unknown as ButtonConfig),
      );
      expect(listener).toHaveBeenCalledOnce();
      expect(defaults.count).toBe(3);
      expect(fetchResultMock).toHaveBeenNthCalledWith(
        1,
        '/api/dynamic/qo_quote_common/quote-1',
        expect.anything(),
      );
      expect(fetchResultMock).toHaveBeenNthCalledWith(
        2,
        '/api/meta/commands/execute/qo_quote_common:recompute_quantities',
        expect.objectContaining({
          params: expect.objectContaining({
            expectedVersion: 4,
            payload: expect.objectContaining({ count: 5 }),
          }),
        }),
      );
      expect(fetchResultMock).toHaveBeenCalledTimes(2);
      expect(result.current.error).toBeTruthy();
    } finally {
      window.removeEventListener('dialog:form', listener);
    }
  });

  it('refreshes an unconfirmed page action after a background write without retrying conflicts', async () => {
    const oldRecord = { pid: 'quote-1', row_version: 1 };
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { ...oldRecord, row_version: 2 } });
    fetchResultMock.mockResolvedValueOnce({ code: '41001', message: 'Version conflict' });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime({ form: oldRecord }),
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'en-US',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { data: oldRecord, loadData: vi.fn() } as any,
      }),
    );
    await act(async () =>
      result.current.handleAction({
        code: 'recompute',
        action: {
          type: 'command',
          command: 'qo_quote_common:compute_process_fee',
        },
      } as unknown as ButtonConfig),
    );
    expect(fetchResultMock).toHaveBeenNthCalledWith(
      1,
      '/api/dynamic/qo_quote_common/quote-1',
      expect.anything(),
    );
    expect(fetchResultMock).toHaveBeenNthCalledWith(
      2,
      '/api/meta/commands/execute/qo_quote_common:compute_process_fee',
      expect.objectContaining({ params: expect.objectContaining({ expectedVersion: 2 }) }),
    );
    expect(fetchResultMock).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeTruthy();
  });

  it('collects command inputFields and merges them into the command payload', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: {
        commandCode: 'admin:provision_member_from_employee',
        phaseReached: 'completed',
        data: {
          action: 'provision_member_from_employee',
          employeePid: 'emp-001',
          memberPid: 'member-001',
          userName: 'emp_emp001',
          tempPassword: 'TempPass1!',
        },
      },
    });

    const formListener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.onSubmit({ employeePid: 'emp-001' });
    });
    window.addEventListener('dialog:form', formListener);
    const showToast = vi.fn();
    const loadData = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'tenant_member',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        showToast,
        context: { loadData } as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction({
        code: 'provision-from-employee',
        label: '从人员开通账号',
        action: {
          type: 'command',
          command: 'admin:provision_member_from_employee',
          operationType: 'create',
          inputFieldsTitle: { 'zh-CN': '从人员开通账号', 'en-US': 'Provision from employee' },
          inputFields: [
            {
              field: 'employeePid',
              label: { 'zh-CN': '人员 PID', 'en-US': 'Employee PID' },
              type: 'text',
              required: true,
            },
          ],
        },
      } as unknown as ButtonConfig);
    });

    window.removeEventListener('dialog:form', formListener);

    expect(formListener).toHaveBeenCalled();
    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/admin:provision_member_from_employee',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          operationType: 'CREATE',
          payload: expect.objectContaining({
            employeePid: 'emp-001',
          }),
        }),
      }),
    );
    expect(loadData).toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith(
      'Login name: emp_emp001\nTemporary password: TempPass1!',
    );
    expect(showToast).toHaveBeenCalledWith(
      'Account credentials generated and copied when permitted',
      'success',
    );
  });

  it('collects state-transition inputFields before executing the exact target command', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: { commandCode: 'crm:lose_opportunity', phaseReached: 'completed' },
    });
    const formListener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.onSubmit({
        crm_opp_lost_reason_code: 'competitor',
        crm_opp_competitor: 'Parity competitor',
      });
    });
    window.addEventListener('dialog:form', formListener);
    const loadData = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'crm_opportunity_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { loadData, data: { pid: 'opp-001' } } as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction(
        {
          code: 'lose',
          action: {
            type: 'state_transition',
            command: 'crm:lose_opportunity',
            inputFieldsTitle: 'Record loss',
            inputFields: [
              {
                field: 'crm_opp_lost_reason_code',
                type: 'enum',
                required: true,
              },
              { field: 'crm_opp_competitor', type: 'text' },
            ],
          },
        } as unknown as ButtonConfig,
        { pid: 'opp-001' },
      );
    });
    window.removeEventListener('dialog:form', formListener);

    expect(formListener).toHaveBeenCalled();
    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/crm:lose_opportunity',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          targetRecordPid: 'opp-001',
          operationType: 'UPDATE',
          payload: {
            crm_opp_lost_reason_code: 'competitor',
            crm_opp_competitor: 'Parity competitor',
          },
        }),
      }),
    );
    expect(loadData).toHaveBeenCalled();
  });

  it('surfaces a failed async task in the modal instead of throwing to the page', async () => {
    fetchResultMock
      .mockResolvedValueOnce({
        code: '0',
        data: {
          commandCode: 'c',
          phaseReached: 'completed',
          data: { async: true, taskCode: 'T2' },
        },
      })
      .mockResolvedValueOnce({
        code: '0',
        data: { status: 'failed', errorMessage: 'source_file_id is required' },
      });

    const loadData = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'bom_material_master',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        onError,
        context: { loadData } as any,
      }),
    );

    const button = {
      code: 'import_current_library',
      label: 'Import',
      action: { type: 'command', command: 'bom:import_material_library' },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    // Failed task → modal shows the failed state; NOT thrown to onError/page
    // error boundary (which would replace the page with a generic error).
    expect(onError).not.toHaveBeenCalled();
    expect(result.current.activeTask?.status).toBe('failed');
    expect(result.current.activeTask?.errorMessage).toContain('source_file_id is required');
  });

  it('refreshes detail data sources when an async task fails so status banners can surface the failure', async () => {
    fetchResultMock
      .mockResolvedValueOnce({
        code: '0',
        data: {
          commandCode: 'c',
          phaseReached: 'completed',
          data: { async: true, taskCode: 'T-FAILED' },
        },
      })
      .mockResolvedValueOnce({
        code: '0',
        data: {
          status: 'failed',
          errorMessage: 'Corrected BOM missing required header row',
        },
      });

    const loadData = vi.fn().mockResolvedValue(undefined);
    const reload = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({ form: { pid: 'QUOTE-123' } });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        dataSourceManager: { reload } as any,
        context: { loadData } as any,
      }),
    );

    const button = {
      code: 'upload_corrected_bom',
      label: 'Upload Corrected BOM',
      action: {
        type: 'command',
        command: 'qo_quote_common:import_corrected_bom',
        targetRecordPid: '${form.pid}',
        refresh: ['quoteRecomputeStatus', 'lines', 'quoteBomImports'],
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    expect(result.current.activeTask?.status).toBe('failed');
    expect(loadData).toHaveBeenCalled();
    expect(reload).toHaveBeenCalledWith(['quoteRecomputeStatus', 'lines', 'quoteBomImports']);
  });

  it('prefers command context.detail over generic HTTP error text', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '35000',
      desc: 'Bad parameter',
      message: 'Bad parameter',
      data: null,
      context: {
        detail:
          'Plugin handler execution failed: Quote readiness gate failed: BOM_PRICE_MISSING: E2E-MISSING-PRICE',
      },
    });

    const loadData = vi.fn();
    const showToast = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        showToast,
        onError,
        context: { loadData } as any,
      }),
    );

    const button = {
      code: 'submit_approval',
      label: 'Submit Approval',
      action: { type: 'command', command: 'qo_quote_common:submit_approval' },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button, {
        pid: '01KTYHZX80DQ0HWWDXTY5JTZEB',
      });
    });

    expect(loadData).not.toHaveBeenCalled();
    expect(result.current.error).toContain('BOM_PRICE_MISSING');
    expect(result.current.error).not.toBe('Bad parameter');
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('BOM_PRICE_MISSING'), 'error');
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as Error).message).toContain('BOM_PRICE_MISSING');
  });

  it('uses an explicit command targetRecordPid template from runtime context for nested toolbar actions', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { updated: 1 } });

    const loadData = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({ form: { pid: 'QUOTE-123' } });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { loadData } as any,
      }),
    );

    const button = {
      code: 'compute_process_fee',
      label: 'Compute Process Fee',
      action: {
        type: 'command',
        command: 'qo_quote_common:compute_process_fee',
        targetRecordPid: '${form.pid}',
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/qo_quote_common:compute_process_fee',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          targetRecordPid: 'QUOTE-123',
          operationType: 'UPDATE',
        }),
      }),
    );
    expect(loadData).toHaveBeenCalled();
  });

  it('sends the current target row version through the command concurrency boundary', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { released: true } });

    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'crm_customer_request',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
      }),
    );

    const button = {
      code: 'release_qdp',
      label: 'Release QDP',
      action: { type: 'command', command: 'crm:release_qdp' },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button, {
        pid: 'REQUEST-1',
        row_version: 8,
      });
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/crm:release_qdp',
      expect.objectContaining({
        params: expect.objectContaining({
          targetRecordPid: 'REQUEST-1',
          expectedVersion: 8,
        }),
      }),
    );
  });

  it('does not reuse a sidecar version for a command targeting another record', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { released: true } });
    const runtime = makeRuntime({ form: { pid: 'REQUEST-1' } });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: vi.fn() as any,
        tableName: 'pcba_rfq',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
      }),
    );

    const button = {
      code: 'release_parent_qdp',
      label: 'Release Parent QDP',
      action: {
        type: 'command',
        command: 'crm:release_qdp',
        targetRecordPid: '${form.pid}',
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button, {
        pid: 'SIDECAR-1',
        row_version: 3,
      });
    });

    const commandBody = fetchResultMock.mock.calls[0][1].params;
    expect(commandBody.targetRecordPid).toBe('REQUEST-1');
    expect(commandBody).not.toHaveProperty('expectedVersion');
  });

  it('reloads explicit data sources for nested toolbar commands instead of navigating away', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { updated: 1 } });

    const navigate = vi.fn();
    const reload = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({ form: { pid: 'QUOTE-123' } });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: navigate as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        dataSourceManager: { reload } as any,
        context: {} as any,
      }),
    );

    const button = {
      code: 'compute_process_fee',
      label: 'Compute Process Fee',
      action: {
        type: 'command',
        command: 'qo_quote_common:compute_process_fee',
        targetRecordPid: '${form.pid}',
        refresh: ['processCostItems', 'lines', 'quoteSummary'],
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/qo_quote_common:compute_process_fee',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          targetRecordPid: 'QUOTE-123',
          operationType: 'UPDATE',
        }),
      }),
    );
    expect(reload).toHaveBeenCalledWith(['processCostItems', 'lines', 'quoteSummary']);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('uses a hard browser navigation when navigate actions opt into hardReload', async () => {
    const navigate = vi.fn();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: navigate as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: {} as any,
      }),
    );

    const button = {
      code: 'open_bom_workbench',
      label: 'Open BOM Workbench',
      action: {
        type: 'navigate',
        to: '/p/bom_conversion_task_pcba_workbench/view/{pid}',
        hardReload: true,
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button, { pid: 'TASK-123' });
    });

    expect(openSpy).toHaveBeenCalledWith(
      '/p/bom_conversion_task_pcba_workbench/view/TASK-123',
      '_self',
    );
    expect(navigate).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('resolves a static card route without requiring a record PID', async () => {
    const navigate = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime({ record: { pid: 'PARENT-1' } }),
        navigate: navigate as any,
        tableName: 'settings',
        locale: 'en-US',
        t: (key) => key,
      }),
    );
    await act(async () => {
      await result.current.handleAction(
        {
          code: 'open',
          action: { type: 'navigate', to: '{target}' },
        } as unknown as ButtonConfig,
        { title: 'Providers', target: '/aurabot/providers' },
      );
    });
    expect(navigate).toHaveBeenCalledWith('/aurabot/providers');
  });

  it('opens a contextual command form in create mode and carries the source record pid', async () => {
    const navigate = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: navigate as any,
        tableName: 'crm_opportunity_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: {} as any,
      }),
    );

    const button = {
      code: 'log_activity',
      label: 'Log Activity',
      action: {
        type: 'navigate',
        to: 'crm_activity_common_form',
        command: 'crm:log_opp_activity',
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button, { pid: 'OPP-123' });
    });

    expect(navigate).toHaveBeenCalledWith(
      '/p/crm_activity_common/new?commandCode=crm%3Alog_opp_activity&sourceRecordPid=OPP-123',
    );
  });

  it('uses detail-page context for contextual create actions rendered inside tabs', async () => {
    const navigate = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: navigate as any,
        tableName: 'crm_opportunity_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: {
          data: {
            pid: 'OPP-CONTEXT',
            crm_opp_account_id: 'ACCOUNT-CONTEXT',
          },
        } as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction({
        code: 'create_plan_task',
        action: {
          type: 'navigate',
          to: 'crm_activity_common_form',
          command: 'crm:create_opp_task',
        },
      } as unknown as ButtonConfig);
    });
    expect(navigate).toHaveBeenLastCalledWith(
      '/p/crm_activity_common/new?commandCode=crm%3Acreate_opp_task&sourceRecordPid=OPP-CONTEXT',
    );

    await act(async () => {
      await result.current.handleAction({
        code: 'create_quote_summary',
        action: {
          type: 'navigate',
          to: '/p/crm_quote_summary_common/new?dv.crm_qs_opportunity_id={pid}&dv.crm_qs_account_id={crm_opp_account_id}',
          command: 'crm:create_quote_summary',
        },
      } as unknown as ButtonConfig);
    });
    expect(navigate).toHaveBeenLastCalledWith(
      '/p/crm_quote_summary_common/new?dv.crm_qs_opportunity_id=OPP-CONTEXT&dv.crm_qs_account_id=ACCOUNT-CONTEXT&commandCode=crm%3Acreate_quote_summary&sourceRecordPid=OPP-CONTEXT',
    );
  });

  it('ignores an early empty form and resolves the live detail record at click time', async () => {
    const navigate = vi.fn();
    const runtime = makeRuntime({
      record: {
        pid: 'OPP-LIVE',
        crm_opp_account_id: 'ACCOUNT-LIVE',
      },
      $page: { recordPid: 'OPP-LIVE' },
    });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: navigate as any,
        tableName: 'crm_opportunity_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { record: {} } as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction({
        code: 'create_quote_summary',
        action: {
          type: 'navigate',
          to: '/p/crm_quote_summary_common/new?dv.crm_qs_opportunity_id={pid}&dv.crm_qs_account_id={crm_opp_account_id}',
          command: 'crm:create_quote_summary',
        },
      } as unknown as ButtonConfig);
    });

    expect(navigate).toHaveBeenCalledWith(
      '/p/crm_quote_summary_common/new?dv.crm_qs_opportunity_id=OPP-LIVE&dv.crm_qs_account_id=ACCOUNT-LIVE&commandCode=crm%3Acreate_quote_summary&sourceRecordPid=OPP-LIVE',
    );
  });

  it('falls back to the detail route pid when the record has not synchronized yet', async () => {
    const navigate = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime({ $page: { recordPid: 'OPP-PAGE' } }),
        navigate: navigate as any,
        tableName: 'crm_opportunity_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { record: {} } as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction({
        code: 'create_plan_task',
        action: {
          type: 'navigate',
          to: 'crm_activity_common_form',
          command: 'crm:create_opp_task',
        },
      } as unknown as ButtonConfig);
    });

    expect(navigate).toHaveBeenCalledWith(
      '/p/crm_activity_common/new?commandCode=crm%3Acreate_opp_task&sourceRecordPid=OPP-PAGE',
    );
  });

  it('injects the original filename alongside promptUpload file ids', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { importId: 'BOM-IMPORT-1' } });
    const pickFileSpy = vi
      .spyOn(promptUpload, 'pickFile')
      .mockResolvedValueOnce(
        new File(['mpn,qty\nRC0603FR-0710KL,2'], 'corrected-bom-ui-upload.xlsx'),
      );
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-123');

    const reload = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({ form: { pid: 'QUOTE-123' } });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        dataSourceManager: { reload } as any,
        context: {} as any,
      }),
    );

    const button = {
      code: 'import_corrected_bom',
      label: 'Upload Corrected BOM',
      promptUpload: { key: 'corrected_bom_file_id', accept: '.xlsx,.xls,.csv' },
      action: {
        type: 'command',
        command: 'qo_quote_common:import_corrected_bom',
        targetRecordPid: '${form.pid}',
        refresh: ['lines', 'quoteSummary'],
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/qo_quote_common:import_corrected_bom',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          targetRecordPid: 'QUOTE-123',
          operationType: 'UPDATE',
          payload: expect.objectContaining({
            corrected_bom_file_id: 'FILE-123',
            corrected_bom_filename: 'corrected-bom-ui-upload.xlsx',
          }),
        }),
      }),
    );
    expect(pickFileSpy).toHaveBeenCalledWith('.xlsx,.xls,.csv');
    expect(reload).toHaveBeenCalledWith(['lines', 'quoteSummary']);
  });

  it('uploads the file collected inside inputFields without opening a second picker', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { validRows: 12 } });
    const file = new File(['xlsx-bytes'], 'customer-pool.xlsx');
    const formListener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.onSubmit({
        importType: 'ADD',
        importFileId: file,
        importFilename: file.name,
      });
    });
    window.addEventListener('dialog:form', formListener);
    const pickFileSpy = vi.spyOn(promptUpload, 'pickFile');
    pickFileSpy.mockClear();
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-CUSTOMER-1');

    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'crm_customer_pool_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: {} as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction({
        code: 'precheck_import',
        promptUpload: { key: 'importFileId', accept: '.xlsx', feedbackMode: 'panel' },
        action: {
          type: 'command',
          command: 'crm:precheck_customer_pool_import',
          inputFields: [
            { field: 'importType', type: 'segmented' },
            { field: 'importFileId', type: 'file', fileValueMode: 'file' },
          ],
        },
      } as unknown as ButtonConfig);
    });
    window.removeEventListener('dialog:form', formListener);

    expect(formListener).toHaveBeenCalledOnce();
    expect(pickFileSpy).not.toHaveBeenCalled();
    expect(promptUpload.uploadCommandFile).toHaveBeenCalledWith(file, undefined);
    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/crm:precheck_customer_pool_import',
      expect.objectContaining({
        params: expect.objectContaining({
          payload: expect.objectContaining({
            importType: 'ADD',
            importFileId: 'FILE-CUSTOMER-1',
            importFilename: 'customer-pool.xlsx',
          }),
        }),
      }),
    );
  });

  it('uploads a reviewed BOM once and merges its selected-column projection into the command', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { importId: 'BOM-IMPORT-2' } });
    const file = new File(['mpn,qty\nRC0603FR-0710KL,2'], 'reviewed-bom.xlsx');
    let dialogSubmitLabel: unknown;
    const formListener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      dialogSubmitLabel = detail.submitLabel;
      detail.onSubmit({
        corrected_bom_file_id: {
          file,
          valid: true,
          payload: {
            bom_sheet_name: 'Sheet1',
            bom_header_row_index: 0,
            bom_selected_columns: [
              { index: 0, header: 'mpn', role: 'mpn' },
              { index: 1, header: 'qty', role: 'quantity' },
            ],
          },
        },
      });
    });
    window.addEventListener('dialog:form', formListener);
    const pickFileSpy = vi.spyOn(promptUpload, 'pickFile');
    pickFileSpy.mockClear();
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-BOM-2');

    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime({ form: { pid: 'QUOTE-2' } }),
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: {} as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction({
        code: 'import_corrected_bom',
        promptUpload: { key: 'corrected_bom_file_id', accept: '.xlsx,.xls,.csv' },
        action: {
          type: 'command',
          command: 'qo_quote_common:import_corrected_bom',
          targetRecordPid: '${form.pid}',
          inputFieldsSubmitLabel: '按所选列上传并查价',
          inputFields: [
            {
              field: 'corrected_bom_file_id',
              type: 'bom-upload-review',
              required: true,
            },
          ],
        },
      } as unknown as ButtonConfig);
    });
    window.removeEventListener('dialog:form', formListener);

    expect(dialogSubmitLabel).toBe('按所选列上传并查价');
    expect(pickFileSpy).not.toHaveBeenCalled();
    expect(promptUpload.uploadCommandFile).toHaveBeenCalledWith(file, undefined);
    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/qo_quote_common:import_corrected_bom',
      expect.objectContaining({
        params: expect.objectContaining({
          targetRecordPid: 'QUOTE-2',
          payload: expect.objectContaining({
            corrected_bom_file_id: 'FILE-BOM-2',
            corrected_bom_filename: 'reviewed-bom.xlsx',
            bom_sheet_name: 'Sheet1',
            bom_header_row_index: 0,
            bom_selected_columns: [
              { index: 0, header: 'mpn', role: 'mpn' },
              { index: 1, header: 'qty', role: 'quantity' },
            ],
          }),
        }),
      }),
    );
  });

  it('refreshes detail data sources and shows completion feedback after promptUpload commands', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { importId: 'BOM-IMPORT-1' } });
    vi.spyOn(promptUpload, 'pickFile').mockResolvedValueOnce(
      new File(['mpn,qty\nRC0603FR-0710KL,2'], 'corrected-bom-ui-upload.xlsx'),
    );
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-123');

    const loadData = vi.fn().mockResolvedValue(undefined);
    const reload = vi.fn().mockResolvedValue(undefined);
    const showToast = vi.fn();
    const runtime = makeRuntime({ form: { pid: 'QUOTE-123' } });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        dataSourceManager: { reload } as any,
        context: { loadData } as any,
        showToast,
      }),
    );

    const button = {
      code: 'upload_corrected_bom',
      label: { 'zh-CN': '上传修正BOM', 'en-US': 'Upload Corrected BOM' },
      promptUpload: { key: 'corrected_bom_file_id', accept: '.xlsx,.xls,.csv' },
      action: {
        type: 'command',
        command: 'qo_quote_common:import_corrected_bom',
        targetRecordPid: '${form.pid}',
        refresh: ['lines', 'quoteBomImports', 'quoteSummary'],
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    expect(loadData).toHaveBeenCalled();
    expect(reload).toHaveBeenCalledWith(['lines', 'quoteBomImports', 'quoteSummary']);
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('已选择 corrected-bom-ui-upload.xlsx'),
      'info',
    );
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('corrected-bom-ui-upload.xlsx 已上传'),
      'info',
    );
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('corrected-bom-ui-upload.xlsx 已处理完成'),
      'success',
    );
  });

  it('uses panel feedback for promptUpload async commands without duplicating process toasts', async () => {
    fetchResultMock
      .mockResolvedValueOnce({
        code: '0',
        data: {
          commandCode: 'qo_offline_material_price_common:import_excel',
          phaseReached: 'completed',
          data: { async: true, taskCode: 'PRICE-IMPORT-1' },
        },
      })
      .mockResolvedValueOnce({
        code: '0',
        data: {
          status: 'completed',
          progress: 100,
          resultData: { importedRows: 42 },
        },
      });
    vi.spyOn(promptUpload, 'pickFile').mockResolvedValueOnce(
      new File(['mpn,price\nRC0603,0.01'], '采购价格分析表_20260616.xlsx'),
    );
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-PRICE-1');

    const reload = vi.fn().mockResolvedValue(undefined);
    const showToast = vi.fn();
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'qo_offline_material_price_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        dataSourceManager: { reload } as any,
        context: {} as any,
        showToast,
      }),
    );

    const button = {
      code: 'import_purchase_price_analysis',
      label: { 'zh-CN': '导入采购价格分析表', en: 'Import Purchase Price Analysis' },
      promptUpload: {
        key: 'material_price_file_id',
        accept: '.xlsx,.xls',
        feedbackMode: 'panel',
      },
      action: {
        type: 'command',
        command: 'qo_offline_material_price_common:import_excel',
        refresh: ['qo_offline_material_price_table'],
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/qo_offline_material_price_common:import_excel',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          payload: expect.objectContaining({
            material_price_file_id: 'FILE-PRICE-1',
            material_price_filename: '采购价格分析表_20260616.xlsx',
          }),
        }),
      }),
    );
    expect(reload).toHaveBeenCalledWith(['qo_offline_material_price_table']);
    expect(result.current.activeTask?.status).toBe('completed');
    expect(result.current.activeTask?.resultData).toEqual({ importedRows: 42 });
    expect(showToast).not.toHaveBeenCalled();
  });

  it('uses the runtime toast bridge for promptUpload feedback when block renderers do not pass showToast', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: {
        commandCode: 'qo_quote_common:import_process_fee_rules',
        phaseReached: 'completed',
        data: {
          ruleSetId: 'RULE-SET-1',
          ruleVersion: 'PFR-20260615113614',
          importedLines: 10,
          status: 'draft',
        },
      },
    });
    vi.spyOn(promptUpload, 'pickFile').mockResolvedValueOnce(
      new File(['stage,points\nSMT,48'], 'process-fee-rules.xlsx'),
    );
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-RULES-1');

    const runtimeToast = vi.fn();
    const reload = vi.fn().mockResolvedValue(undefined);
    const runtime = {
      ...makeRuntime({ form: { pid: 'QUOTE-123' } }),
      getShowToast: () => runtimeToast,
    } as unknown as SchemaRuntime;

    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: vi.fn() as any,
        tableName: 'qo_quote_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        dataSourceManager: { reload } as any,
        context: {} as any,
      }),
    );

    const button = {
      code: 'reimport_process_fee_rules',
      label: { 'zh-CN': '重新导入规则 Excel', en: 'Re-import Rule Excel' },
      promptUpload: 'process_rule_file_id',
      action: {
        type: 'command',
        command: 'qo_quote_common:import_process_fee_rules',
        targetRecordPid: '${form.pid}',
        refresh: ['processFeeMetrics', 'processFeeRuleHits', 'quoteSummary'],
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    expect(reload).toHaveBeenCalledWith([
      'processFeeMetrics',
      'processFeeRuleHits',
      'quoteSummary',
    ]);
    expect(runtimeToast).toHaveBeenCalledWith(
      expect.stringContaining('已选择 process-fee-rules.xlsx'),
      'info',
    );
    expect(runtimeToast).toHaveBeenCalledWith(
      expect.stringContaining('process-fee-rules.xlsx 已上传'),
      'info',
    );
    expect(runtimeToast).toHaveBeenCalledWith(
      expect.stringContaining(
        'process-fee-rules.xlsx 已导入为草稿 PFR-20260615113614，共 10 行；发布后生效',
      ),
      'success',
    );
  });

  it('falls back to global toast events for promptUpload feedback when no toast bridge is provided', async () => {
    fetchResultMock.mockResolvedValueOnce({
      code: '0',
      data: {
        commandCode: 'qo_quote_common:import_process_fee_rules',
        phaseReached: 'completed',
        data: {
          ruleVersion: 'PFR-20260615120000',
          importedLines: 10,
          status: 'draft',
        },
      },
    });
    vi.spyOn(promptUpload, 'pickFile').mockResolvedValueOnce(
      new File(['stage,points\nSMT,48'], 'process-fee-rules.xlsx'),
    );
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-RULES-2');

    const toastEvents: CustomEvent[] = [];
    const onToast = (event: Event) => toastEvents.push(event as CustomEvent);
    window.addEventListener('aura:toast', onToast);

    try {
      const reload = vi.fn().mockResolvedValue(undefined);
      const runtime = makeRuntime({ form: { pid: 'QUOTE-123' } });
      const { result } = renderHook(() =>
        useActionHandler({
          runtime,
          navigate: vi.fn() as any,
          tableName: 'qo_quote_common',
          locale: 'zh-CN',
          t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
          dataSourceManager: { reload } as any,
          context: {} as any,
        }),
      );

      const button = {
        code: 'reimport_process_fee_rules',
        label: { 'zh-CN': '重新导入规则 Excel', en: 'Re-import Rule Excel' },
        promptUpload: 'process_rule_file_id',
        action: {
          type: 'command',
          command: 'qo_quote_common:import_process_fee_rules',
          targetRecordPid: '${form.pid}',
          refresh: ['processFeeMetrics', 'processFeeRuleHits', 'quoteSummary'],
        },
      } as unknown as ButtonConfig;

      await act(async () => {
        await result.current.handleAction(button);
      });

      expect(reload).toHaveBeenCalledWith([
        'processFeeMetrics',
        'processFeeRuleHits',
        'quoteSummary',
      ]);
      expect(toastEvents.map((event) => event.detail)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining('已选择 process-fee-rules.xlsx'),
            variant: 'info',
          }),
          expect.objectContaining({
            message: expect.stringContaining('process-fee-rules.xlsx 已上传'),
            variant: 'info',
          }),
          expect.objectContaining({
            message: expect.stringContaining(
              'process-fee-rules.xlsx 已导入为草稿 PFR-20260615120000，共 10 行；发布后生效',
            ),
            variant: 'success',
          }),
        ]),
      );
    } finally {
      window.removeEventListener('aura:toast', onToast);
    }
  });

  it('merges action payload with promptUpload file ids for command buttons', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { attachmentId: 'ATT-1' } });
    vi.spyOn(promptUpload, 'pickFile').mockResolvedValueOnce(
      new File(['refdes,mpn\nR1,RC0603'], 'raw-bom.xlsx'),
    );
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-RFQ-1');

    const reload = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({ form: { pid: 'RFQ-123' } });
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: vi.fn() as any,
        tableName: 'crm_customer_request_pcba_rfq',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        dataSourceManager: { reload } as any,
        context: {} as any,
      }),
    );

    const button = {
      code: 'upload_raw_bom',
      label: 'Upload Raw BOM',
      promptUpload: { key: 'source_file_id', accept: '.xlsx,.xls,.csv' },
      action: {
        type: 'command',
        command: 'crm_customer_request_pcba_rfq:upload_source_attachment',
        targetRecordPid: '${form.pid}',
        payload: {
          attachment_type: 'raw_bom',
        },
        refresh: ['rfqSourceAttachments'],
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button);
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/crm_customer_request_pcba_rfq:upload_source_attachment',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          targetRecordPid: 'RFQ-123',
          operationType: 'UPDATE',
          payload: expect.objectContaining({
            attachment_type: 'raw_bom',
            source_file_id: 'FILE-RFQ-1',
            source_filename: 'raw-bom.xlsx',
          }),
        }),
      }),
    );
    expect(reload).toHaveBeenCalledWith(['rfqSourceAttachments']);
  });

  it('resolves promptUpload payload templates from the clicked detail record', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { qdpRevisionId: 'QDP-3' } });
    vi.spyOn(promptUpload, 'pickFile').mockResolvedValueOnce(
      new File(['item,revision\nqdp,true-stack'], 'qdp-release.csv'),
    );
    vi.spyOn(promptUpload, 'uploadCommandFile').mockResolvedValueOnce('FILE-QDP-1');

    const loadData = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'crm_customer_request_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { loadData } as any,
      }),
    );

    const button = {
      code: 'release_qdp',
      label: 'Release QDP',
      promptUpload: { key: 'crm_qdp_primary_file_id', accept: '.csv' },
      action: {
        type: 'command',
        command: 'crm:release_qdp',
        operationType: 'update',
        targetRecordPid: '${record.pid}',
        payload: {
          crm_qdp_customer_request_id: '${record.pid}',
        },
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button, {
        pid: 'REQUEST-1',
        row_version: 4,
      });
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/crm:release_qdp',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          targetRecordPid: 'REQUEST-1',
          expectedVersion: 4,
          operationType: 'UPDATE',
          payload: expect.objectContaining({
            crm_qdp_customer_request_id: 'REQUEST-1',
            crm_qdp_primary_file_id: 'FILE-QDP-1',
            crm_qdp_primary_filename: 'qdp-release.csv',
          }),
        }),
      }),
    );
    expect(loadData).toHaveBeenCalled();
  });

  it('infers DELETE operation for row command actions with delete semantics', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { deleted: 1 } });

    const reload = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useActionHandler({
        runtime: makeRuntime(),
        navigate: vi.fn() as any,
        tableName: 'qo_rfq_source_attachment_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        dataSourceManager: { reload } as any,
        context: {} as any,
      }),
    );

    const button = {
      code: 'delete_source_attachment',
      label: 'Delete',
      action: {
        type: 'command',
        command: 'qo_rfq_source_attachment_common:delete',
        refresh: ['rfqSourceAttachments'],
      },
    } as unknown as ButtonConfig;

    await act(async () => {
      await result.current.handleAction(button, { pid: 'ATTACHMENT-ROW-1' });
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/qo_rfq_source_attachment_common:delete',
      expect.objectContaining({
        method: 'post',
        params: expect.objectContaining({
          targetRecordPid: 'ATTACHMENT-ROW-1',
          operationType: 'DELETE',
        }),
      }),
    );
    expect(reload).toHaveBeenCalledWith(['rfqSourceAttachments']);
  });

  it('resolves an uppercase DELETE operation through the lowercase convention command map', async () => {
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { deleted: 1 } });
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'getSchema').mockReturnValue({
      id: 'lead-list',
      modelCode: 'crm_lead_common',
      commands: { delete: 'crm:delete_lead' },
    } as any);
    const { result } = renderHook(() =>
      useActionHandler({
        runtime,
        navigate: vi.fn() as any,
        tableName: 'crm_lead_common',
        locale: 'zh-CN',
        t: ((k: string, _p?: any, fb?: string) => fb ?? k) as any,
        context: { loadData: vi.fn().mockResolvedValue(undefined) } as any,
      }),
    );

    await act(async () => {
      await result.current.handleAction(
        {
          code: 'delete',
          action: { type: 'command', operationType: 'DELETE' },
        } as unknown as ButtonConfig,
        { pid: 'LEAD-1' },
      );
    });

    expect(fetchResultMock).toHaveBeenCalledWith(
      '/api/meta/commands/execute/crm:delete_lead',
      expect.objectContaining({
        params: expect.objectContaining({
          targetRecordPid: 'LEAD-1',
          operationType: 'DELETE',
        }),
      }),
    );
  });
});

describe('useActionHandler - explicit confirmation style', () => {
  it.each([
    [{}, 'default'],
    [{ confirmVariant: 'default' }, 'default'],
    [{ confirmVariant: 'danger' }, 'danger'],
    [{ danger: true }, 'danger'],
    [{ variant: 'danger' }, 'danger'],
    [{ danger: true, confirmVariant: 'default' }, 'default'],
    [{ variant: 'default', confirmVariant: 'danger' }, 'danger'],
  ] as const)(
    'uses %j confirmation intent and preserves cancellation',
    async (intent, expected) => {
      fetchResultMock.mockReset();
      const confirm = vi.spyOn(confirmations, 'confirmDialog').mockResolvedValue(false);
      try {
        const { result } = renderHook(() =>
          useActionHandler({
            runtime: makeRuntime(),
            navigate: vi.fn() as any,
            tableName: 'tenant_member',
            locale: 'en-US',
            t: (key) => key,
          }),
        );
        await act(async () => {
          await result.current.handleAction(
            {
              code: 'restore',
              confirm: 'Restore this member?',
              ...intent,
              action: { type: 'command', command: 'admin:restore_member' },
            } as unknown as ButtonConfig,
            { pid: 'MEMBER-1' },
          );
        });
        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: expected }));
        expect(fetchResultMock).not.toHaveBeenCalled();
      } finally {
        confirm.mockRestore();
      }
    },
  );
});

describe('useActionHandler invalid confirmation configuration', () => {
  it.each(['invalid', 'DEFAULT'])(
    'rejects invalid style %s before confirmation or dispatch',
    async (confirmVariant) => {
      fetchResultMock.mockReset();
      confirmMock.mockReset();
      confirmMock.mockResolvedValue(false);
      const showToast = vi.fn();
      const { result } = renderHook(() =>
        useActionHandler({
          runtime: makeRuntime(),
          navigate: vi.fn() as any,
          tableName: 'tenant_member',
          locale: 'en-US',
          t: ((key: string, _params?: any, fallback?: string) => fallback ?? key) as any,
          showToast,
        }),
      );
      await act(async () => {
        await result.current.handleAction(
          {
            code: 'restore',
            confirm: 'Restore this member?',
            confirmVariant,
            action: { type: 'command', command: 'admin:restore_member' },
          } as unknown as ButtonConfig,
          { pid: 'MEMBER-1' },
        );
      });
      expect(result.current.error).toBe('Operation failed');
      expect(showToast).toHaveBeenCalledWith('Operation failed', 'error');
      expect(confirmMock).not.toHaveBeenCalled();
      expect(fetchResultMock).not.toHaveBeenCalled();
      expect(result.current.loading).toBe(false);
    },
  );
});

describe('useActionHandler dynamic choices fail before submission', () => {
  const field = {
    field: 'selection',
    type: 'select',
    required: true,
    dataSource: { type: 'api', endpoint: '/api/example/choices' },
  };
  it.each(['command', 'state_transition'])(
    'reports a rejected choice read for %s without executing the command',
    async (type) => {
      fetchResultMock.mockReset();
      if (type === 'command')
        fetchResultMock.mockResolvedValueOnce({
          code: '0',
          data: { pid: 'example-1', row_version: 1 },
        });
      fetchResultMock.mockResolvedValue({
        code: '35000',
        httpStatus: 400,
        context: {
          exception: 'BusinessException',
          detail: 'Review the classification before continuing.',
        },
        data: null,
      });
      const showToast = vi.fn();
      const { result } = renderHook(() =>
        useActionHandler({
          runtime: makeRuntime(),
          navigate: vi.fn() as any,
          tableName: 'example',
          locale: 'en-US',
          t: (key) => key,
          showToast,
        }),
      );
      const dialog = vi.fn((event: Event) => (event as CustomEvent).detail.onCancel());
      window.addEventListener('dialog:form', dialog);
      try {
        await act(async () => {
          await result.current.handleAction(
            {
              code: 'example-update',
              action: { type, command: 'example:update', inputFields: [field] },
            } as unknown as ButtonConfig,
            { pid: 'example-1', row_version: 1 },
          );
        });
        expect(result.current.error).toBe('Review the classification before continuing.');
        expect(showToast).toHaveBeenCalledWith(
          'Review the classification before continuing.',
          'error',
        );
        expect(dialog).not.toHaveBeenCalled();
        expect(fetchResultMock).toHaveBeenCalledTimes(type === 'command' ? 2 : 1);
        expect(fetchResultMock.mock.calls.at(-1)?.[0]).toBe('/api/example/choices');
        expect(result.current.loading).toBe(false);
      } finally {
        window.removeEventListener('dialog:form', dialog);
      }
    },
  );
  it.each(['command', 'state_transition'])(
    'keeps actual dialog cancellation silent for %s',
    async (type) => {
      fetchResultMock.mockReset();
      if (type === 'command')
        fetchResultMock.mockResolvedValueOnce({
          code: '0',
          data: { pid: 'example-1', row_version: 1 },
        });
      fetchResultMock.mockResolvedValue({ code: '0', data: [] });
      const showToast = vi.fn();
      const { result } = renderHook(() =>
        useActionHandler({
          runtime: makeRuntime(),
          navigate: vi.fn() as any,
          tableName: 'example',
          locale: 'en-US',
          t: (key) => key,
          showToast,
        }),
      );
      const cancel = (event: Event) => (event as CustomEvent).detail.onCancel();
      window.addEventListener('dialog:form', cancel);
      try {
        await act(async () => {
          await result.current.handleAction(
            {
              code: 'example-update',
              action: { type, command: 'example:update', inputFields: [field] },
            } as unknown as ButtonConfig,
            { pid: 'example-1', row_version: 1 },
          );
        });
        expect(result.current.error).toBeNull();
        expect(showToast).not.toHaveBeenCalled();
        expect(fetchResultMock).toHaveBeenCalledTimes(type === 'command' ? 2 : 1);
        expect(result.current.loading).toBe(false);
      } finally {
        window.removeEventListener('dialog:form', cancel);
      }
    },
  );

  it.each([false, true])('never rebases a keyed write on CAS_VERSION_REQUIRED after network loss %s', async (lost) => {
    fetchResultMock.mockReset();
    if (lost) fetchResultMock.mockResolvedValueOnce({ code: 'network_error' });
    fetchResultMock.mockResolvedValueOnce({ code: '40900', context: { errorCode: 'CAS_VERSION_REQUIRED', modelCode: 'example' } });
    fetchResultMock.mockResolvedValue({ code: '200', data: { row_version: 9 } });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:start': { idempotent: true, retryOnceOnNetworkError: true },
    } } }) as any;
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    const action = { code: 'start', action: { type: 'command', command: 'example:start',
      includeRecordPayload: false } } as unknown as ButtonConfig;
    await act(async () => result.current.handleAction(action, { pid: 'original' }));
    expect(fetchResultMock).toHaveBeenCalledTimes(lost ? 2 : 1);
    const first = fetchResultMock.mock.calls[0][1].params;
    expect(first.clientRequestId).toBeTruthy();
    expect(first).not.toHaveProperty('expectedVersion');
    for (const [path, options] of fetchResultMock.mock.calls) {
      expect(path).toBe('/api/meta/commands/execute/example:start');
      expect(options.params).toEqual(first);
    }
  });

  it.each([
    ['network_error', true, true, 2],
    ['NETWORK_ERROR', false, true, 1],
    ['NETWORK_ERROR', true, false, 1],
    ['403', true, true, 1],
    ['40900', true, true, 1],
    ['35000', true, true, 1],
  ] as const)('bounds transport retry for %s, opt-in %s, idempotent %s', async (code, retryOnceOnNetworkError, idempotent, calls) => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValue({ code, message: 'Not confirmed' });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:start': { idempotent, retryOnceOnNetworkError },
    } } }) as any;
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    const action = { code: 'start', action: { type: 'command', command: 'example:start',
      includeRecordPayload: false, payload: { quantity: 6 } } } as unknown as ButtonConfig;
    await act(async () => result.current.handleAction(action, { pid: 'original', row_version: 7 }));
    expect(fetchResultMock).toHaveBeenCalledTimes(calls);
    if (calls === 2) {
      const body = fetchResultMock.mock.calls[0][1].params;
      expect(body.clientRequestId).toBeTruthy();
      expect(body.expectedVersion).toBe(7);
      expect(fetchResultMock.mock.calls[1][1].params).toEqual(body);
    }
  });

  it.each([
    ['403', true, 1], ['41001', true, 1], ['403', false, 0], ['NETWORK_ERROR', true, 0],
  ] as const)('refreshes a rejected target without resending %s (opt-in %s)', async (code, enabled, reads) => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValue({ code, context: 'Access denied: you do not have permission to view this record' });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:start': { refreshOnTargetRejection: enabled },
    } } }) as any;
    const loadData = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      context: { loadData } as any, tableName: 'example', locale: 'zh-CN', t: ((key: string) => key) as any }));
    const action = { code: 'start', action: { type: 'command', command: 'example:start',
      includeRecordPayload: false } } as unknown as ButtonConfig;
    await act(async () => result.current.handleAction(action, { pid: 'target', row_version: 2 }));
    expect(fetchResultMock).toHaveBeenCalledTimes(1);
    expect(loadData).toHaveBeenCalledTimes(reads);
    if (code === '403') expect(result.current.error).toContain('本次操作未生效');
  });

  it.each([true, false])('uses the strict detail read for inline conflicts (read fails %s)', async (failed) => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValue({ code: '41001', message: 'Conflict' });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:start': { refreshOnTargetRejection: true },
    } } }) as any;
    const loadData = vi.fn();
    const loadDataForReview = vi.fn(async () => {
      if (failed) throw new Error('offline');
    });
    const showToast = vi.fn();
    const { result } = renderHook(() => useActionHandler({
      runtime, navigate: vi.fn() as any, showToast, inlineRejectionFeedback: true,
      context: { loadData, loadDataForReview }, tableName: 'example', locale: 'zh-CN', t: ((key: string) => key) as any,
    }));
    const action = { code: 'start', action: { type: 'command', command: 'example:start',
      includeRecordPayload: false } } as unknown as ButtonConfig;
    await act(async () => result.current.handleAction(action, { pid: 'target', row_version: 2 }));
    expect(fetchResultMock).toHaveBeenCalledTimes(1);
    expect(loadDataForReview).toHaveBeenCalledTimes(1);
    expect(loadData).not.toHaveBeenCalled();
    expect(result.current.error).toContain(failed ? '刷新失败' : '已刷新');
    expect(showToast).not.toHaveBeenCalled();
  });

  it.each([
    ['41001', true, 1], ['41001', false, 0], ['403', true, 0], ['NETWORK_ERROR', true, 0],
  ] as const)('reloads pinned reviews once without replaying %s (opt-in %s)', async (code, enabled, reads) => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValue({ code, message: 'Review rejected' });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:review': { refreshOnReviewConflict: enabled },
    } } }) as any;
    const loadData = vi.fn().mockResolvedValue(undefined);
    const prompt = vi.spyOn(actionRegistry, 'promptInputForm').mockResolvedValue({ reason: 'ok' });
    try {
      const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
        context: { loadData } as any, tableName: 'example', locale: 'zh-CN', t: ((key: string) => key) as any }));
      const action = { code: 'review', action: { type: 'command', command: 'example:review',
        inputFields: [{ field: 'reason', type: 'textarea' }], expectedVersion: 4,
        includeRecordPayload: false } } as unknown as ButtonConfig;
      await act(async () => result.current.handleAction(action, { pid: 'target', row_version: 4, oldData: 'private' }));
      expect(fetchResultMock).toHaveBeenCalledTimes(1);
      expect(fetchResultMock.mock.calls[0][1].params).toMatchObject({ expectedVersion: 4, payload: { reason: 'ok' } });
      expect(fetchResultMock.mock.calls[0][1].params.payload).not.toHaveProperty('oldData');
      expect(loadData).toHaveBeenCalledTimes(reads);
      if (reads) expect(result.current.error).toContain('已刷新');
      else expect(result.current.error).not.toContain('已刷新');
      expect(result.current.error).toBeTruthy();
    } finally {
      prompt.mockRestore();
    }
  });

  it.each([true, false])('checks the table read result after a stale review (failed %s)', async (failed) => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValue({ code: '41001', message: 'Review rejected' });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:review': { refreshOnReviewConflict: true },
    } } }) as any;
    const reload = vi.fn().mockResolvedValue(undefined);
    const prompt = vi.spyOn(actionRegistry, 'promptInputForm').mockResolvedValue({ reason: 'ok' });
    try {
      const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
        dataSourceManager: { reload, getState: () => ({ error: failed ? 'offline' : null }) } as any,
        context: {} as any, tableName: 'example', locale: 'zh-CN', t: ((key: string) => key) as any }));
      const action = { code: 'review', action: { type: 'command', command: 'example:review',
        inputFields: [{ field: 'reason', type: 'textarea' }], expectedVersion: 4, refresh: ['queue', 'counts'],
        includeRecordPayload: false } } as unknown as ButtonConfig;
      await act(async () => result.current.handleAction(action, { pid: 'target', row_version: 4 }));
      expect(fetchResultMock).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledWith(['queue', 'counts']);
      expect(result.current.error).toContain(failed ? '刷新失败' : '已刷新');
    } finally {
      prompt.mockRestore();
    }
  });

  it('keeps the rejection visible when the follow-up read fails', async () => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValue({ code: '403', message: 'Access forbidden' });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:start': { refreshOnTargetRejection: true },
    } } }) as any;
    const loadData = vi.fn().mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      context: { loadData } as any, tableName: 'example', locale: 'zh-CN', t: ((key: string) => key) as any }));
    const action = { code: 'start', action: { type: 'command', command: 'example:start',
      includeRecordPayload: false } } as unknown as ButtonConfig;
    await act(async () => result.current.handleAction(action, { pid: 'target', row_version: 2 }));
    expect(fetchResultMock).toHaveBeenCalledTimes(1);
    expect(loadData).toHaveBeenCalledTimes(1);
    expect(result.current.error).toContain('记录刷新失败');
  });

  it('does not retry a lost reply after the initiating page has unmounted', async () => {
    let settle!: (reply: unknown) => void;
    fetchResultMock.mockReset();
    fetchResultMock.mockImplementation(() => new Promise(resolve => { settle = resolve; }));
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:start': { idempotent: true, retryOnceOnNetworkError: true },
    } } }) as any;
    const { result, unmount } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    const action = { code: 'start', action: { type: 'command', command: 'example:start',
      includeRecordPayload: false, payload: { quantity: 6 } } } as unknown as ButtonConfig;
    const pending = result.current.handleAction(action, { pid: 'original', row_version: 7 });
    await waitFor(() => expect(fetchResultMock).toHaveBeenCalledTimes(1));
    unmount();
    settle({ code: 'network_error', message: 'Reply lost' });
    await pending;
    expect(fetchResultMock).toHaveBeenCalledTimes(1);
  });

  it('opens a new opted-in intent after a confirmed completed reply while retaining an uncertain attempt', async () => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValueOnce({ code: 'NETWORK_ERROR', message: 'Reply lost' });
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { phaseReached: 'completed', data: { runPid: 'original' } } });
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: { phaseReached: 'completed', data: { runPid: 'next' } } });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:start': { idempotent: true, payloadFields: ['reason'], newIntentAfterSuccess: true },
    } } }) as any;
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    const action = { code: 'start', action: { type: 'command', command: 'example:start', includeRecordPayload: false,
      payload: { reason: 'Same reason' } } } as unknown as ButtonConfig;
    for (let index = 0; index < 3; index++) await act(async () => result.current.handleAction(action, { pid: 'same-plan', row_version: 1 }));
    expect(fetchResultMock).toHaveBeenCalledTimes(3);
    const requests = fetchResultMock.mock.calls.map(call => call[1].params);
    expect(requests[1].clientRequestId).toBe(requests[0].clientRequestId);
    expect(requests[2].clientRequestId).not.toBe(requests[1].clientRequestId);
    expect(requests.every(request => request.targetRecordPid === 'same-plan')).toBe(true);
  });

  it.each([
    { phaseReached: 'accepted' },
    { phaseReached: 'completed', data: { applied: false, reason: 'Not applied' } },
  ])('retains the opted-in key when completion is not successful: %j', async (reply) => {
    fetchResultMock.mockReset();
    fetchResultMock.mockResolvedValue({ code: '0', data: reply });
    const runtime = makeRuntime({ state: {} });
    runtime.getSchema = () => ({ modelCode: 'example', extension: { commandRequestByCommand: {
      'example:start': { idempotent: true, payloadFields: ['reason'], newIntentAfterSuccess: true },
    } } }) as any;
    const { result } = renderHook(() => useActionHandler({ runtime, navigate: vi.fn() as any,
      tableName: 'example', locale: 'en-US', t: ((key: string) => key) as any }));
    const action = { code: 'start', action: { type: 'command', command: 'example:start', includeRecordPayload: false,
      payload: { reason: 'Same reason' } } } as unknown as ButtonConfig;
    for (let index = 0; index < 2; index++) await act(async () => result.current.handleAction(action, { pid: 'same-plan', row_version: 1 }));
    expect(fetchResultMock.mock.calls[1][1].params.clientRequestId).toBe(fetchResultMock.mock.calls[0][1].params.clientRequestId);
  });
});
