import { describe, expect, it } from 'vitest';
import {
  buildFormCommandPayload,
  buildDynamicCrudFormPayload,
  collectAttachmentRelationIds,
  getBomUploadReviewError,
  canRenderFormButton,
  isFormAuthoringDenied,
  collectFormFieldDataTypes,
  getJsonFormValueError,
  getFormFieldValueWithAlias,
  isFormButtonDisabled,
  mergeLoadedRecordWithDirtyFields,
  normalizeCommandPayloadValue,
  normalizeLoadedRecordResponseForForm,
  normalizeLoadedFormValue,
  normalizeLoadedRecordForForm,
  resolveAfterSubmitRedirect,
  resolveAsyncCommandDispatch,
  resolveEditRecordEndpoint,
  resolveFormBackLink,
  resolveValidationToastMessage,
  resolveFormSubmitEndpoint,
  resolveDynamicCrudFormOperation,
  resolveCreateSubTableEmptyState,
  resolveSubmitCommandCode,
  shouldBypassFormSubmit,
  shouldLoadMainRecordForForm,
  unwrapJsonLikeValue,
} from '../FormPageContent';

describe('isFormButtonDisabled', () => {
  it('keeps cancel available while required-field metadata is still loading', () => {
    expect(isFormButtonDisabled({ code: 'submit', primary: true }, false, false, false)).toBe(true);
    expect(isFormButtonDisabled({ code: 'cancel' }, false, false, false)).toBe(false);
  });

  it('disables every form action during an active submission', () => {
    expect(isFormButtonDisabled({ code: 'cancel' }, false, true, true)).toBe(true);
    expect(isFormButtonDisabled({ code: 'refresh' }, true, false, true)).toBe(true);
  });
});

describe('isFormAuthoringDenied', () => {
  it('denies a declared write action even when unrestricted cancel remains available', () => {
    expect(isFormAuthoringDenied([
      { primary: true, permissionCode: 'bom.rule.manage' },
      { primary: false },
    ], () => false)).toBe(true);
  });

  it('permits a granted primary action and preserves legacy forms without declarations', () => {
    expect(isFormAuthoringDenied([{ primary: true, permissionCode: 'bom.rule.manage' }], () => true)).toBe(false);
    expect(isFormAuthoringDenied([{ primary: true }], () => false)).toBe(false);
    expect(isFormAuthoringDenied([], () => false)).toBe(false);
  });

  it('does not deny a form with another available primary action', () => {
    expect(isFormAuthoringDenied([
      { primary: true, permissionCode: 'bom.rule.manage' },
      { primary: true, permissionCode: 'bom.rule.request' },
    ], (code) => code === 'bom.rule.request')).toBe(false);
  });
});

describe('canRenderFormButton', () => {
  it('fails closed when a DSL form action requires a permission the user lacks', () => {
    expect(canRenderFormButton({ permissionCode: 'qtr.impact.compute' }, () => false)).toBe(false);
  });

  it('keeps unrestricted navigation actions and granted commands visible', () => {
    expect(canRenderFormButton({}, () => false)).toBe(true);
    expect(canRenderFormButton({ permissionCode: 'qtr.case.create' }, () => true)).toBe(true);
  });
});

describe('resolveValidationToastMessage', () => {
  it('keeps field validation inline instead of creating a stale global toast', () => {
    expect(
      resolveValidationToastMessage({
        fieldErrors: { account_id: 'Please select an account' },
        summaryErrors: [],
      }),
    ).toBeNull();
  });

  it('preserves cross-field summary feedback that has no single field anchor', () => {
    expect(
      resolveValidationToastMessage({
        fieldErrors: {},
        summaryErrors: ['End date must follow start date'],
      }),
    ).toBe('End date must follow start date');
  });
});

describe('resolveCreateSubTableEmptyState', () => {
  const t = (key: string) => key;

  it('uses localized DSL copy for business-specific create-form guidance', () => {
    expect(
      resolveCreateSubTableEmptyState(
        {
          emptyState: {
            title: { 'zh-CN': '保存草稿后添加退料明细', en: 'Add return lines after save' },
            description: {
              'zh-CN': '保存后进入详情页，逐批登记退料数量与现场状态。',
              en: 'Save first, then capture each returned lot on the detail page.',
            },
          },
        },
        'zh-CN',
        t,
      ),
    ).toEqual({
      title: '保存草稿后添加退料明细',
      description: '保存后进入详情页，逐批登记退料数量与现场状态。',
    });
  });

  it('uses a localized fallback instead of leaking the English-only placeholder', () => {
    expect(resolveCreateSubTableEmptyState(undefined, 'zh-CN', t)).toEqual({
      title: '明细将在保存后登记',
      description: '请先保存当前单据，再到详情页添加业务明细。',
    });
  });
});

describe('resolveSubmitCommandCode (convention over configuration)', () => {
  const crud = {
    create: 'sc:create_showcase',
    update: 'sc:update_showcase',
    delete: 'sc:delete_showcase',
  };

  it('falls back to the model create command in new mode when no explicit command', () => {
    expect(resolveSubmitCommandCode(null, crud, false)).toBe('sc:create_showcase');
  });

  it('falls back to the model update command in edit mode when no explicit command', () => {
    expect(resolveSubmitCommandCode(null, crud, true)).toBe('sc:update_showcase');
  });

  it('lets an explicit command override the convention map (create mode)', () => {
    expect(resolveSubmitCommandCode('sc:register_showcase', crud, false)).toBe(
      'sc:register_showcase',
    );
  });

  it('lets an explicit command override the convention map (edit mode)', () => {
    expect(resolveSubmitCommandCode('custom:amend', crud, true)).toBe('custom:amend');
  });

  it('returns null for a pure-CRUD model so the caller uses the dynamic CRUD API', () => {
    expect(resolveSubmitCommandCode(null, undefined, false)).toBeNull();
    expect(resolveSubmitCommandCode(null, {}, true)).toBeNull();
  });

  it('returns null when the map lacks the needed operation (update missing in edit mode)', () => {
    expect(resolveSubmitCommandCode(null, { create: 'sc:create_showcase' }, true)).toBeNull();
  });
});

describe('shouldLoadMainRecordForForm', () => {
  it('loads singleton edit forms even when the route has no record pid', () => {
    expect(
      shouldLoadMainRecordForForm('', {
        recordSource: {
          mode: 'singleton',
          endpoint: '/api/tenant/info',
        },
      }),
    ).toBe(true);
  });

  it('keeps create forms without a record pid unloaded', () => {
    expect(shouldLoadMainRecordForForm('', {})).toBe(false);
  });
});

describe('mergeLoadedRecordWithDirtyFields', () => {
  it('keeps user-edited fields when a late edit-record fetch resolves', () => {
    const loadedRecord = {
      pid: 'record-1',
      templateVersion: 'REV-1',
      structureRule: '{"root":"PCBA"}',
      enabled: true,
    };
    const currentData = {
      pid: 'record-1',
      templateVersion: 'REV-2',
      structureRule: '{"root":"PCBA"}',
      enabled: true,
    };

    expect(
      mergeLoadedRecordWithDirtyFields(loadedRecord, currentData, new Set(['templateVersion'])),
    ).toEqual({
      pid: 'record-1',
      templateVersion: 'REV-2',
      structureRule: '{"root":"PCBA"}',
      enabled: true,
    });
  });

  it('uses loaded data unchanged when no field has been edited', () => {
    const loadedRecord = { pid: 'record-1', revision: 'A0' };

    expect(mergeLoadedRecordWithDirtyFields(loadedRecord, { revision: 'A1' }, new Set())).toBe(
      loadedRecord,
    );
  });
});

describe('getFormFieldValueWithAlias', () => {
  it('reads camelCase backend fields for snake_case DSL value fields', () => {
    expect(
      getFormFieldValueWithAlias({ ruleBinding: { bindingKind: 'DECISION_REF' } }, 'rule_binding'),
    ).toEqual({
      bindingKind: 'DECISION_REF',
    });
  });

  it('keeps the exact field value when both exact and alias keys exist', () => {
    expect(
      getFormFieldValueWithAlias(
        {
          ruleBinding: { bindingKind: 'ALIAS' },
          rule_binding: { bindingKind: 'EXACT' },
        },
        'rule_binding',
      ),
    ).toEqual({ bindingKind: 'EXACT' });
  });
});

describe('shouldBypassFormSubmit', () => {
  it('treats refresh as a non-submit form button action', () => {
    expect(shouldBypassFormSubmit({ code: 'refresh' }, '')).toBe(true);
    expect(shouldBypassFormSubmit({ code: 'reload', action: 'refresh' }, 'refresh')).toBe(true);
  });
});

describe('collectFormFieldDataTypes', () => {
  it('keeps schema-declared fields even before async model metadata provides data types', () => {
    expect(
      collectFormFieldDataTypes(
        [
          {
            blockType: 'form-section',
            fields: [{ field: 'process_name' }, { field: 'process_key' }, { field: 'deployed_at' }],
          },
        ],
        {
          status: { dataType: 'string' },
          version: { dataType: 'integer' },
        },
      ),
    ).toEqual({
      process_name: '',
      process_key: '',
      deployed_at: '',
      status: 'string',
      version: 'integer',
    });
  });
});

describe('buildFormCommandPayload', () => {
  it('preserves only explicitly cleared model fields and omits unknown or undefined values', () => {
    const payload = buildFormCommandPayload(
      { source_type: null, source_id: null, untouched: null, absent: undefined, unknown: null, notes: 'Keep' },
      { source_type: { dataType: 'string' }, source_id: { dataType: 'reference' },
        untouched: { dataType: 'string' }, absent: { dataType: 'string' }, notes: { dataType: 'string' } },
      [], new Set(['source_type', 'source_id', 'unknown', 'absent']),
    );
    expect(payload).toEqual({ source_type: null, source_id: null, notes: 'Keep' });
  });

  it('keeps null defaults omitted when no explicit update clear is declared', () => {
    expect(buildFormCommandPayload({ source_type: null, notes: 'Keep' },
      { source_type: { dataType: 'string' }, notes: { dataType: 'string' } }))
      .toEqual({ notes: 'Keep' });
  });

  it('preserves explicit null with absent metadata without submitting reserved identity fields', () => {
    expect(buildFormCommandPayload({ source_type: null, pid: null, untouched: null, absent: undefined },
      {}, [], new Set(['source_type', 'pid', 'absent'])))
      .toEqual({ source_type: null });
  });

  it('keeps ordinary command payloads limited to model-backed fields', () => {
    const payload = buildFormCommandPayload(
      {
        qo_quote_crm_account_id: 'ACC1',
        unknown_upload_slot: 'FILE-1',
      },
      {
        qo_quote_crm_account_id: { dataType: 'reference' },
      },
      [
        {
          blockType: 'form-section',
          fields: [
            { field: 'qo_quote_crm_account_id' },
            { field: 'unknown_upload_slot', dataType: 'file' },
          ],
        },
      ],
    );

    expect(payload).toEqual({ qo_quote_crm_account_id: 'ACC1' });
  });

  it('includes transient submitPayload fields using their raw DSL data type', () => {
    const fileValue = [
      {
        name: 'customer-gerber.zip',
        status: 'done',
        response: { fileId: 'FILE-GERBER-1' },
        size: 1024,
        type: 'application/zip',
      },
    ];

    const payload = buildFormCommandPayload(
      {
        qo_quote_crm_account_id: 'ACC1',
        gerber_source_file: fileValue,
        cpl_source_file: [],
        local_only_note: 'not submitted',
      },
      {
        qo_quote_crm_account_id: { dataType: 'reference' },
      },
      [
        {
          blockType: 'form-section',
          fields: [
            { field: 'qo_quote_crm_account_id' },
            { field: 'gerber_source_file', dataType: 'file', transient: true, submitPayload: true },
            { field: 'cpl_source_file', dataType: 'file', transient: true, submitPayload: true },
            { field: 'local_only_note', dataType: 'string', transient: true },
          ],
        },
      ],
    );

    expect(payload.qo_quote_crm_account_id).toBe('ACC1');
    expect(JSON.parse(payload.gerber_source_file)).toEqual([
      expect.objectContaining({
        name: 'customer-gerber.zip',
        fileId: 'FILE-GERBER-1',
      }),
    ]);
    expect(payload).not.toHaveProperty('cpl_source_file');
    expect(payload).not.toHaveProperty('local_only_note');
  });
});

describe('datetime form values', () => {
  it('submits native datetime-local values with a local timezone offset', () => {
    const payload = normalizeCommandPayloadValue('2026-06-01T00:00', 'datetime');

    expect(payload).toMatch(/^2026-06-01T00:00:00[+-]\d{2}:\d{2}$/);
  });

  it('keeps offset-aware datetime payloads unchanged', () => {
    expect(normalizeCommandPayloadValue('2026-06-01T00:00:00+08:00', 'datetime')).toBe(
      '2026-06-01T00:00:00+08:00',
    );
    expect(normalizeCommandPayloadValue('2026-05-31T16:00:00Z', 'datetime')).toBe(
      '2026-05-31T16:00:00Z',
    );
  });

  it('loads offset-aware datetimes as browser-compatible datetime-local values', () => {
    const source = '2026-06-01T00:00:30+08:00';
    const parsed = new Date(source);
    const pad = (value: number, size = 2) => String(value).padStart(size, '0');
    const expected =
      `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}` +
      `T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:${pad(parsed.getSeconds())}`;

    expect(normalizeLoadedFormValue(source, 'datetime')).toBe(expected);
  });
});

describe('resolveAsyncCommandDispatch', () => {
  it('lets a configured detail page poll an admitted task, but waits for incomplete acknowledgements', () => {
    const admitted = { data: { async: true, queued: true, taskCode: 'A1', taskId: 'B1' } };
    expect(resolveAsyncCommandDispatch(admitted, 'redirect')).toBeNull();
    expect(resolveAsyncCommandDispatch(admitted)).toEqual({ taskCode: 'A1' });
    expect(resolveAsyncCommandDispatch({ data: { ...admitted.data, taskId: '' } }, 'redirect'))
      .toEqual({ taskCode: 'A1' });
    expect(resolveAsyncCommandDispatch({ data: { ...admitted.data, queued: false } }, 'redirect'))
      .toEqual({ taskCode: 'A1' });
  });
  it('detects command-engine async dispatch payloads nested under data', () => {
    expect(
      resolveAsyncCommandDispatch({
        commandCode: 'qo_quote_common:create',
        data: {
          async: true,
          taskCode: ' TASK-1 ',
        },
      }),
    ).toEqual({ taskCode: 'TASK-1' });
  });

  it('ignores regular synchronous command results', () => {
    expect(
      resolveAsyncCommandDispatch({
        commandCode: 'qo_quote_common:create',
        data: {
          recordPid: 'Q1',
        },
      }),
    ).toBeNull();
    expect(resolveAsyncCommandDispatch({ recordPid: 'Q1' })).toBeNull();
  });
});

describe('resolveAfterSubmitRedirect', () => {
  it('returns standalone designer forms to the bound model list', () => {
    const schema = { modelCode: 'customer', extension: { designerRootId: 'root' } };
    expect(resolveAfterSubmitRedirect(schema, 'intake', {}, null)).toBe('/p/customer');
    expect(resolveFormBackLink(schema, 'intake')).toBe('/p/customer');
  });

  it('uses async task final result data for task workbench redirects', () => {
    expect(
      resolveAfterSubmitRedirect(
        {
          extension: {
            afterSubmitRedirect: '/p/bom_conversion_task_pcba_workbench/view/{taskId}',
          },
        },
        'bom_start_conversion',
        {
          taskId: 'TASK-START-1',
          status: 'COMPLETED',
        },
        undefined,
      ),
    ).toBe('/p/bom_conversion_task_pcba_workbench/view/TASK-START-1');
  });

  it('keeps recordPid compatibility for immediate command responses', () => {
    expect(
      resolveAfterSubmitRedirect(
        {
          extension: {
            afterSubmitRedirect: '/p/bom_conversion_task_pcba_workbench/view/{recordPid}',
          },
        },
        'bom_start_conversion',
        {
          data: {
            recordPid: 'TASK-LEGACY-1',
          },
        },
        undefined,
      ),
    ).toBe('/p/bom_conversion_task_pcba_workbench/view/TASK-LEGACY-1');
  });
});

describe('resolveFormBackLink', () => {
  it('falls back to the model list page when the schema declares no back target', () => {
    expect(resolveFormBackLink({}, 'crm_account_common')).toBe('/p/crm_account_common');
  });

  it('sends a command-entry form back to the pageKey it declares', () => {
    // Regression: /p/bom_start_conversion/new linked back to /p/bom_start_conversion,
    // which derives the pageKey bom_start_conversion_list — a page that does not exist,
    // so the back link rendered an error instead of the conversion workbench.
    expect(
      resolveFormBackLink(
        { extension: { backTo: 'bom_conversion_task_pcba_workbench_list' } },
        'bom_start_conversion',
      ),
    ).toBe('/p/bom_conversion_task_pcba_workbench');
  });

  it('accepts an absolute path back target', () => {
    expect(resolveFormBackLink({ extension: { backTo: '/p/c/quote_console' } }, 'anything')).toBe(
      '/p/c/quote_console',
    );
  });

  it('drops the back link when the page declares it has nowhere to go back to', () => {
    // A singleton settings form reached straight from a top-level menu has no
    // parent page; rendering a link to a derived list page invents a dead end.
    expect(resolveFormBackLink({ extension: { backTo: 'none' } }, 'system_preferences_form')).toBe(
      null,
    );
  });

  it('ignores a blank back target', () => {
    expect(resolveFormBackLink({ extension: { backTo: '   ' } }, 'crm_account_common')).toBe(
      '/p/crm_account_common',
    );
  });
});

describe('JSON-like form values', () => {
  it('formats jsonb envelopes when loading an edit form', () => {
    const loaded = normalizeLoadedFormValue(
      {
        type: 'jsonb',
        value: '{"X-Codex-QA":"true"}',
        null: false,
      },
      'jsonb',
    );

    expect(loaded).toBe('{\n  "X-Codex-QA": "true"\n}');
  });

  it('unwraps nested jsonb envelopes created by older edit submissions', () => {
    const nestedEnvelope = {
      type: 'jsonb',
      value: '{"null": false, "type": "jsonb", "value": "{\\"maxRetries\\": 2}"}',
      null: false,
    };

    expect(unwrapJsonLikeValue(nestedEnvelope)).toEqual({ maxRetries: 2 });
    expect(normalizeLoadedFormValue(nestedEnvelope, 'jsonb')).toBe('{\n  "maxRetries": 2\n}');
  });

  it('submits jsonb envelopes as business JSON instead of wrapper objects', () => {
    const payload = normalizeCommandPayloadValue(
      {
        type: 'jsonb',
        value: '{"null": false, "type": "jsonb", "value": "{\\"X-Codex-QA\\": \\"true\\"}"}',
        null: false,
      },
      'jsonb',
    );

    expect(JSON.parse(payload)).toEqual({ 'X-Codex-QA': 'true' });
    expect(payload).not.toContain('"type":"jsonb"');
  });

  it('blocks json/jsonb form values that are not valid objects or arrays', () => {
    expect(getJsonFormValueError('{"yellow":50}', 'json', 'Alarm Thresholds')).toBeNull();
    expect(getJsonFormValueError('[{"code":"temp"}]', 'jsonb', 'TSL Schema')).toBeNull();
    expect(getJsonFormValueError('"scalar"', 'json', 'TSL Schema')).toBe(
      'TSL Schema must be a valid JSON object or array',
    );
    expect(getJsonFormValueError('{"yellow":', 'json', 'Alarm Thresholds')).toBe(
      'Alarm Thresholds must be a valid JSON object or array',
    );
  });

  it('normalizes loaded records with json and jsonb field metadata', () => {
    const loadedRecord = normalizeLoadedRecordForForm(
      {
        pid: 'record-1',
        default_headers: {
          type: 'jsonb',
          value: '{"X-Codex-QA":"true"}',
          null: false,
        },
        retry_policy: '{"maxRetries":2}',
      },
      {
        default_headers: 'jsonb',
        retry_policy: 'json',
      },
    );

    expect(loadedRecord).toMatchObject({
      pid: 'record-1',
      default_headers: '{\n  "X-Codex-QA": "true"\n}',
      retry_policy: '{\n  "maxRetries": 2\n}',
    });
  });

  it('adds snake_case aliases for declared form fields when custom APIs return camelCase DTOs', () => {
    const loadedRecord = normalizeLoadedRecordForForm(
      {
        pid: 'process-1',
        processName: '长假审批',
        processKey: 'wd_leave_approval',
        deployedAt: '2026-07-05T10:30:00',
      },
      {
        process_name: 'string',
        process_key: 'string',
        deployed_at: 'datetime',
      },
    );

    expect(loadedRecord).toMatchObject({
      pid: 'process-1',
      processName: '长假审批',
      processKey: 'wd_leave_approval',
      deployedAt: '2026-07-05T10:30:00',
      process_name: '长假审批',
      process_key: 'wd_leave_approval',
      deployed_at: '2026-07-05T10:30:00',
    });
  });

  it('unwraps ApiResponse.data for singleton recordSource forms', () => {
    const loadedRecord = normalizeLoadedRecordResponseForForm(
      {
        code: '0',
        message: 'OK',
        data: {
          datetimeFormat: 'YYYY-MM-DD HH:mm:ss',
          timezone: 'Asia/Shanghai',
          timezoneStatusText: '尚未配置租户默认时区，保存后将作为租户默认值。',
        },
      },
      {},
    );

    expect(loadedRecord).toMatchObject({
      datetimeFormat: 'YYYY-MM-DD HH:mm:ss',
      timezone: 'Asia/Shanghai',
      timezoneStatusText: '尚未配置租户默认时区，保存后将作为租户默认值。',
    });
    expect(loadedRecord).not.toHaveProperty('code');
    expect(loadedRecord).not.toHaveProperty('message');
  });
});

describe('resolveEditRecordEndpoint', () => {
  it('defaults to the generic dynamic endpoint when no recordSource', () => {
    expect(resolveEditRecordEndpoint(undefined, 'crm_lead', 'r1')).toBe('/api/dynamic/crm_lead/r1');
    expect(resolveEditRecordEndpoint({}, 'crm_lead', 'r1')).toBe('/api/dynamic/crm_lead/r1');
  });
  it('routes page-registry records to the page-manager resource', () => {
    expect(
      resolveEditRecordEndpoint({ modelCode: 'page_schema' }, 'page_schema', '01M4PID'),
    ).toBe('/api/pages/01M4PID');
  });
  it('prefers schema.modelCode when the route table name is only a page alias', () => {
    expect(
      resolveEditRecordEndpoint(
        { modelCode: 'crm_customer_pool_common' },
        'crm_customer_pool',
        'pool-1',
      ),
    ).toBe('/api/dynamic/crm_customer_pool_common/pool-1');
    expect(
      resolveEditRecordEndpoint({ modelCode: 'crm_customer_pool_common' }, 'crm_customer_pool'),
    ).toBe('/api/dynamic/crm_customer_pool_common');
  });
  it('uses the custom endpoint and interpolates public pid placeholders', () => {
    expect(
      resolveEditRecordEndpoint(
        { recordSource: { endpoint: '/api/qr/{recordPid}' } },
        'qr_code',
        'abc',
      ),
    ).toBe('/api/qr/abc');
    expect(
      resolveEditRecordEndpoint(
        { recordSource: { endpoint: '/api/qr/${recordPid}' } },
        'qr_code',
        'abc',
      ),
    ).toBe('/api/qr/abc');
    expect(
      resolveEditRecordEndpoint({ recordSource: { endpoint: '/api/qr/{pid}' } }, 'qr_code', 'abc'),
    ).toBe('/api/qr/abc');
  });
  it('keeps legacy recordPid placeholder compatibility', () => {
    expect(
      resolveEditRecordEndpoint(
        { recordSource: { endpoint: '/api/qr/{recordPid}' } },
        'qr_code',
        'abc',
      ),
    ).toBe('/api/qr/abc');
    expect(
      resolveEditRecordEndpoint(
        { recordSource: { endpoint: '/api/qr/${recordPid}' } },
        'qr_code',
        'abc',
      ),
    ).toBe('/api/qr/abc');
  });
  it('url-encodes the public record pid', () => {
    expect(
      resolveEditRecordEndpoint(
        { recordSource: { endpoint: '/api/qr/{recordPid}' } },
        'qr_code',
        'a/b',
      ),
    ).toBe('/api/qr/a%2Fb');
  });

  it('allows singleton custom endpoints without a route record pid', () => {
    expect(
      resolveEditRecordEndpoint(
        { recordSource: { endpoint: '/api/tenant/info' } },
        'tenant_profile',
      ),
    ).toBe('/api/tenant/info');
  });

  it('allows extension recordSource endpoints when the import DTO drops top-level fields', () => {
    expect(
      resolveEditRecordEndpoint(
        { extension: { recordSource: { endpoint: '/api/tenant/info' } } },
        'tenant_profile',
      ),
    ).toBe('/api/tenant/info');
  });

  it('supports recordSource stored under extension for imported singleton pages', () => {
    expect(
      resolveEditRecordEndpoint(
        { extension: { recordSource: { endpoint: '/api/admin/system-preferences' } } },
        'system_preferences_form',
      ),
    ).toBe('/api/admin/system-preferences');
  });

  it('supports BPM process definition edit forms backed by the BPM API', () => {
    expect(
      resolveEditRecordEndpoint(
        {
          extension: {
            recordSource: {
              endpoint: '/api/extensions/workflow/process-definitions/{pid}',
              method: 'get',
            },
          },
        },
        'bpm_process_management',
        'process-1',
      ),
    ).toBe('/api/extensions/workflow/process-definitions/process-1');
  });
});

describe('resolveFormSubmitEndpoint', () => {
  it('uses a configured API submit endpoint and resolves pid from loaded form data', () => {
    expect(
      resolveFormSubmitEndpoint(
        {
          extension: {
            submitEndpoint: { type: 'api', method: 'put', endpoint: '/api/tenant/{pid}' },
          },
        },
        null,
        { pid: 'tenant-1' },
      ),
    ).toEqual({ endpoint: '/api/tenant/tenant-1', method: 'put' });
  });

  it('url-encodes route record pids for submit endpoints', () => {
    expect(
      resolveFormSubmitEndpoint(
        {
          extension: {
            submitEndpoint: { type: 'api', method: 'patch', endpoint: '/api/custom/${recordPid}' },
          },
        },
        'a/b',
        {},
      ),
    ).toEqual({ endpoint: '/api/custom/a%2Fb', method: 'patch' });
  });
});

describe('BOM review submission validation', () => {
  const review = (valid: boolean, roles: string[]) => ({
    file: new File(['bom'], 'bom.csv'),
    valid,
    validationMessage: valid ? '' : 'Choose one quantity column',
    payload: { bom_selected_columns: roles.map((role, index) => ({ role, index })) },
  });
  it('rejects an ambiguous ERP quantity projection before upload or command dispatch', () => {
    expect(
      getBomUploadReviewError(review(false, ['quantity', 'mpn', 'quantity']), 'Invalid BOM'),
    ).toBe('Choose one quantity column');
    expect(getBomUploadReviewError(review(true, ['quantity', 'quantity']), 'Invalid BOM')).toBe(
      'Invalid BOM',
    );
    expect(getBomUploadReviewError(review(true, ['mpn']), 'Invalid BOM')).toBe('Invalid BOM');
  });
  it('accepts a reviewed single-quantity projection and leaves ordinary fields alone', () => {
    expect(getBomUploadReviewError(review(true, ['mpn', 'quantity']), 'Invalid BOM')).toBeNull();
    expect(getBomUploadReviewError(null, 'Invalid BOM')).toBeNull();
    expect(getBomUploadReviewError('file-id', 'Invalid BOM')).toBeNull();
  });
});


describe('attachment sharing serialization contract', () => {
  it('uses public file identifiers from either native or serialized JSON collections', () => {
    const files = [{ name: 'notes.txt', fileId: 'public-file-1' }];
    expect(collectAttachmentRelationIds(files)).toEqual(['public-file-1']);
    expect(collectAttachmentRelationIds(JSON.stringify(files))).toEqual(['public-file-1']);
  });
  it('preserves identifiers supplied directly by an uploaded attachment through command serialization and relation sharing', () => {
    const files = [{ name: '政策附件.txt', fileId: 'public-file-1', url: '/api/file/download/public-file-1', size: 56, type: 'text/plain' }];
    const normalized = normalizeCommandPayloadValue(files, 'file');
    expect(JSON.parse(normalized)).toEqual(files);
    expect(collectAttachmentRelationIds(normalized)).toEqual(['public-file-1']);
  });
  it('allows an explicit empty collection to clear record relations', () => {
    expect(collectAttachmentRelationIds('[]')).toEqual([]);
  });
  it('rejects missing identifiers and malformed collections rather than skipping sharing', () => {
    expect(() => collectAttachmentRelationIds('[{"name":"unlinked.txt"}]')).toThrow();
    expect(() => collectAttachmentRelationIds('{}')).toThrow();
  });
});

describe('resolveDynamicCrudFormOperation', () => {
  it.each(['save', 'submit'])('persists %s as create when no public record PID exists', action => {
    expect(resolveDynamicCrudFormOperation(action, null)).toBe('create');
    expect(resolveDynamicCrudFormOperation(action, undefined)).toBe('create');
  });
  it.each(['save', 'submit'])('persists %s as update only when editing a public record', action => {
    expect(resolveDynamicCrudFormOperation(action, '01M4YQEBRTMX5TE0X9N9BS38NG')).toBe('update');
  });
  it('retains explicit create and update semantics', () => {
    expect(resolveDynamicCrudFormOperation('create', '01M4YQEBRTMX5TE0X9N9BS38NG')).toBe('create');
    expect(resolveDynamicCrudFormOperation('update', null)).toBe('update');
  });
  it.each(['command', 'navigate', 'cancel', 'reset', 'delete', ''])('does not route %s through dynamic CRUD', action => {
    expect(resolveDynamicCrudFormOperation(action, '01M4YQEBRTMX5TE0X9N9BS38NG')).toBeNull();
  });
});

describe('buildDynamicCrudFormPayload', () => {
  const meta = {
    customer: { dataType: 'string' }, amount: { dataType: 'integer' },
    notes: { dataType: 'string' }, created_at: { dataType: 'datetime' },
    updated_at: { dataType: 'datetime' }, row_version: { dataType: 'integer' },
  };
  const loaded = {
    pid: '01M4YQEBRTMX5TE0X9N9BS38NG', customer: '华辰制造', amount: '68000',
    created_at: '2026-10-15T11:35:02.887+08:00',
    updated_at: '2026-10-15T11:35:02.887+08:00', row_version: 1,
  };
  it('updates only edited business fields, excluding loaded audit dates even if dirty', () => {
    expect(buildDynamicCrudFormPayload(loaded, meta, new Set(['amount', 'updated_at']), 'update'))
      .toEqual({ amount: '68000' });
  });
  it('preserves an explicit null clear and does not resubmit unchanged customer data', () => {
    expect(buildDynamicCrudFormPayload({ ...loaded, notes: null }, meta, new Set(['notes']), 'update'))
      .toEqual({ notes: null });
  });
  it('preserves the dynamic JSON payload representation and excludes unknown fields', () => {
    expect(buildDynamicCrudFormPayload({ config: { theme: 'blue' }, unknown: 'no' },
      { config: { dataType: 'json' } }, new Set(['config', 'unknown']), 'update'))
      .toEqual({ config: { theme: 'blue' } });
  });
  it('does not send anything for an unchanged edit', () => {
    expect(buildDynamicCrudFormPayload(loaded, meta, new Set(), 'update')).toEqual({});
  });
  it('creates business fields while excluding audit and public identity fields', () => {
    expect(buildDynamicCrudFormPayload(loaded, meta, new Set(), 'create'))
      .toEqual({ customer: '华辰制造', amount: '68000' });
  });
});
