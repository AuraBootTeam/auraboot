import { describe, expect, it } from 'vitest';
import {
  buildDetailRecordEndpoint,
  collectDetailDictCodes,
  enrichDetailField,
  evaluateDetailVisibleWhen,
  extractBlockDataRows,
  getByDataPath,
  injectDetailRecordValueIntoCustomBlock,
  loadDetailRecordRefreshSnapshot,
  mergeDetailDisplayFields,
  readDetailRecordField,
  resolveDetailReturnTarget,
  resolveActiveDetailTab,
  resolveDetailFieldComponent,
  resolveDetailRecordEndpoint,
  resolveDirectSpecializedDetailBlocks,
  resolveHiddenSystemTabKeys,
  resolveSettingsCardDisplayValue,
  resolveSettingsCardField,
  resolveSubTableDataSourceConfig,
  resolveVisibleDetailTabs,
  resolveVisibleDetailTabsFromBlocks,
  resolvePermissionHiddenDataSourceIds,
  resolveVisibleTopLevelDetailBlocks,
  resolvePersistentDetailHeaderBlocks,
  shouldRenderInlineDetailApproval,
  resolveDetailHeaderLayoutClasses,
  resolveDetailPdfFileName,
  shouldRenderDefaultDetailEditAction,
  canRenderDetailToolbarButton,
  unwrapDetailRecord,
  isDetailRecordAccessDenied,
  isDetailRecordNotFound,
  resolveDetailMissingRecordTitle,
} from '../DetailPageContent';

describe('detail record access-denied feedback', () => {
  it('localizes a missing-record title even when the tenant dictionary has no translation', () => {
    const untranslated = (key: string) => key;
    expect(resolveDetailMissingRecordTitle('zh-CN', untranslated)).toBe('记录不存在');
    expect(resolveDetailMissingRecordTitle('en-US', untranslated)).toBe('Record not found');
  });
  it('uses the HTTP status even when the backend supplies a semantic error code', () => {
    expect(isDetailRecordAccessDenied({ httpStatus: 403, code: 'ACCESS_FORBIDDEN' })).toBe(true);
    expect(isDetailRecordAccessDenied({ code: '403' })).toBe(true);
  });

  it('does not classify a missing record or a network failure as access denial', () => {
    expect(isDetailRecordAccessDenied({ httpStatus: 404, code: '403' })).toBe(false);
    expect(isDetailRecordAccessDenied({ code: 'NETWORK_ERROR' })).toBe(false);
  });

  it('localizes only confirmed missing records and preserves HTTP-status precedence', () => {
    expect(isDetailRecordNotFound({ httpStatus: 404, code: 'NOT_FOUND' })).toBe(true);
    expect(isDetailRecordNotFound({ code: '404' })).toBe(true);
    expect(isDetailRecordNotFound({ httpStatus: 403, code: '404' })).toBe(false);
    expect(isDetailRecordNotFound({ code: 'NETWORK_ERROR' })).toBe(false);
    expect(isDetailRecordNotFound({ httpStatus: 500 })).toBe(false);
  });
});

describe('loadDetailRecordRefreshSnapshot', () => {
  it('does not settle until the post-command record and display enrichment are both fresh', async () => {
    let resolveFetch!: (value: any) => void;
    let resolveEnrichment!: (value: Record<string, unknown>) => void;
    const fetchRecord = () =>
      new Promise<any>((resolve) => {
        resolveFetch = resolve;
      });
    const enrichRecord = () =>
      new Promise<Record<string, unknown>>((resolve) => {
        resolveEnrichment = resolve;
      });

    let settled = false;
    const pending = loadDetailRecordRefreshSnapshot(
      fetchRecord,
      undefined,
      'inv_shipment',
      'shipment-1',
      undefined,
      enrichRecord as any,
    ).then((value) => {
      settled = true;
      return value;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    resolveFetch({ code: 0, data: { pid: 'shipment-1', row_version: 6 } });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveEnrichment({ pid: 'shipment-1', row_version: 6, carrier_display: '顺丰速运' });

    await expect(pending).resolves.toEqual({
      rawData: { pid: 'shipment-1', row_version: 6 },
      recordData: {
        pid: 'shipment-1',
        row_version: 6,
        carrier_display: '顺丰速运',
      },
    });
  });
});

describe('resolveDetailReturnTarget', () => {
  it('returns to an internal workbench while carrying its route context', () => {
    const search = `?routeContext=${encodeURIComponent(
      JSON.stringify({
        returnTo: '/p/c/crm_opportunity_workspace',
        state: { searchKeyword: '华东智造云' },
      }),
    )}`;
    expect(resolveDetailReturnTarget(search)).toBe(`/p/c/crm_opportunity_workspace${search}`);
  });

  it('rejects external return targets', () => {
    const search = `?routeContext=${encodeURIComponent(
      JSON.stringify({ returnTo: '//example.com' }),
    )}`;
    expect(resolveDetailReturnTarget(search)).toBeNull();
  });
});

describe('buildDetailRecordEndpoint', () => {
  it('builds the direct record endpoint used by detail pages', () => {
    expect(buildDetailRecordEndpoint('showcase_all_fields', '01KPTMPKJEAC6QHW08PE9JE62W')).toBe(
      '/api/dynamic/showcase_all_fields/01KPTMPKJEAC6QHW08PE9JE62W',
    );
  });

  it('builds API data source detail endpoints from a template', () => {
    expect(
      buildDetailRecordEndpoint('decision_rollout_policy', '01KTPDRQ6TD9JAXRCPZ2KY3ZS7', {
        dataSource: {
          type: 'api',
          endpoint: '/api/decision/rollouts',
          detailEndpoint: '/api/decision/rollouts/{pid}',
        },
      } as any),
    ).toBe('/api/decision/rollouts/01KTPDRQ6TD9JAXRCPZ2KY3ZS7');
  });

  it('prefers recordPid placeholders for API data source detail endpoint templates', () => {
    expect(
      buildDetailRecordEndpoint('decision_rollout_policy', '01KTPDRQ6TD9JAXRCPZ2KY3ZS7', {
        dataSource: {
          type: 'api',
          detailEndpoint: '/api/decision/rollouts/{recordPid}',
        },
      } as any),
    ).toBe('/api/decision/rollouts/01KTPDRQ6TD9JAXRCPZ2KY3ZS7');
  });

  it('falls back to appending the record id to an API data source endpoint', () => {
    expect(
      buildDetailRecordEndpoint('decision_rollout_policy', 'rollout-pid', {
        dataSource: {
          type: 'api',
          endpoint: '/api/decision/rollouts/',
        },
      } as any),
    ).toBe('/api/decision/rollouts/rollout-pid');
  });
});

describe('mergeDetailDisplayFields', () => {
  it('adds reference display fields returned by the list endpoint without overwriting raw values', () => {
    expect(
      mergeDetailDisplayFields(
        {
          pid: 'lead-1',
          crm_lead_assigned_to: 'user-pid-1',
          crm_lead_company: 'ACME',
        },
        {
          pid: 'lead-1',
          crm_lead_assigned_to: 'user-pid-1',
          crm_lead_assigned_to_display: 'e2e-operator',
          crm_lead_company: 'ACME from list',
        },
      ),
    ).toEqual({
      pid: 'lead-1',
      crm_lead_assigned_to: 'user-pid-1',
      crm_lead_assigned_to_display: 'e2e-operator',
      crm_lead_company: 'ACME',
    });
  });
});

describe('shouldRenderDefaultDetailEditAction', () => {
  it('keeps the default edit action visible when the schema does not opt out', () => {
    expect(shouldRenderDefaultDetailEditAction({ extension: {} })).toBe(true);
    expect(shouldRenderDefaultDetailEditAction(null)).toBe(true);
  });

  it('hides the default edit action when extension.showEdit is false', () => {
    expect(shouldRenderDefaultDetailEditAction({ extension: { showEdit: false } })).toBe(false);
  });
});

describe('canRenderDetailToolbarButton', () => {
  it('keeps buttons without a permission code visible', () => {
    expect(canRenderDetailToolbarButton({}, () => false)).toBe(true);
  });

  it('hides a permission-bound button when the current user lacks the permission', () => {
    expect(
      canRenderDetailToolbarButton(
        { permissionCode: 'model.supplier_management_supplier.update' },
        () => false,
      ),
    ).toBe(false);
  });

  it('shows a permission-bound button when the current user has the permission', () => {
    expect(
      canRenderDetailToolbarButton(
        { permissionCode: 'model.supplier_management_supplier.update' },
        (code) => code === 'model.supplier_management_supplier.update',
      ),
    ).toBe(true);
  });
});

describe('injectDetailRecordValueIntoCustomBlock', () => {
  it('reads camelCase API values for snake_case detail field codes', () => {
    const record = {
      targetKey: 'task_manager_approve',
      targetKeyDisplay: '主管审批节点',
    };

    expect(readDetailRecordField(record, 'target_key')).toBe('task_manager_approve');
    expect(readDetailRecordField(record, 'target_key_display')).toBe('主管审批节点');
  });

  it('passes a detail record valueField into custom block props', () => {
    const block = {
      id: 'sla_rule_binding',
      blockType: 'custom',
      component: 'DecisionRuleBindingBlock',
      props: {
        valueField: 'rule_binding',
        variant: 'summary',
      },
    } as any;
    const ruleBinding = {
      type: 'jsonb',
      value:
        '{"bindingKind":"DECISION_REF","decisionBinding":{"decisionCode":"complaint_sla_deadline","inputMappings":[{"input":"priority","source":{"kind":"FIELD","scope":"record","path":"data.priority"}}],"outputMappings":[],"versionPolicy":"LATEST_PUBLISHED","fallbackPolicy":{"mode":"FAIL_CLOSED"},"traceMode":"SAMPLED","enabled":true},"enabled":true}',
      null: false,
    };

    const injected = injectDetailRecordValueIntoCustomBlock(block, {
      pid: 'record-1',
      rule_binding: ruleBinding,
    });

    expect((injected as any).props.value).toBe(ruleBinding);
    expect((injected as any).props.valueField).toBe('rule_binding');
    expect((injected as any).props.record.pid).toBe('record-1');
  });

  it('does not overwrite an explicit custom block value', () => {
    const explicit = { bindingKind: 'DECISION_REF' };
    const block = {
      id: 'sla_rule_binding',
      blockType: 'custom',
      component: 'DecisionRuleBindingBlock',
      props: {
        valueField: 'rule_binding',
        value: explicit,
      },
    } as any;

    const injected = injectDetailRecordValueIntoCustomBlock(block, {
      rule_binding: { bindingKind: 'OTHER' },
    });

    expect((injected as any).props.value).toBe(explicit);
    expect((injected as any).props.record.rule_binding.bindingKind).toBe('OTHER');
  });

  it('passes the detail record into custom blocks without valueField', () => {
    const block = {
      id: 'sla_action_policy',
      blockType: 'custom',
      component: 'DecisionActionPlanBlock',
      props: {
        logsUrl: '/p/decisionops_execution_logs?callerRef={name}',
      },
    } as any;

    const injected = injectDetailRecordValueIntoCustomBlock(block, {
      name: { value: 'Manager Approval SLA' },
    });

    expect((injected as any).props.record.name.value).toBe('Manager Approval SLA');
  });
});

describe('resolveHiddenSystemTabKeys', () => {
  it('normalizes hidden system tab keys from array and comma-separated config', () => {
    expect([
      ...resolveHiddenSystemTabKeys({
        extension: { hiddenSystemTabs: ['__approval_comments__', ' __field_history__ '] },
      }),
    ]).toEqual(['__approval_comments__', '__field_history__']);

    expect([
      ...resolveHiddenSystemTabKeys({
        extension: { hideSystemTabs: '__approval_comments__, __field_history__' },
      }),
    ]).toEqual(['__approval_comments__', '__field_history__']);
  });
});

describe('resolveDetailFieldComponent', () => {
  it('maps json dataType to jsonviewer for read-only detail rendering', () => {
    expect(resolveDetailFieldComponent({ dataType: 'json' })).toBe('jsonviewer');
    expect(resolveDetailFieldComponent({ dataType: 'jsonb' })).toBe('jsonviewer');
  });

  it('maps file dataType to fileattachment for read-only detail rendering', () => {
    expect(resolveDetailFieldComponent({ dataType: 'file' })).toBe('fileattachment');
  });

  it('prefers explicit renderComponent over dataType defaults', () => {
    expect(
      resolveDetailFieldComponent({
        dataType: 'json',
        extension: { renderComponent: 'richtext' },
      }),
    ).toBe('richtext');
  });

  it('keeps existing primitive mappings for dates', () => {
    expect(resolveDetailFieldComponent({ dataType: 'date' })).toBe('date');
    expect(resolveDetailFieldComponent({ dataType: 'datetime' })).toBe('datetime');
  });

  it('maps sys_user reference metadata to userselect for read-only labels', () => {
    expect(
      resolveDetailFieldComponent({
        dataType: 'reference',
        extension: {
          refTarget: {
            targetModel: 'sys_user',
            targetField: 'username',
          },
        },
      }),
    ).toBe('userselect');
  });
});

describe('enrichDetailField', () => {
  it('uses jsonviewer for JSON field codes even when field-meta is unavailable', () => {
    expect(
      enrichDetailField({ field: 'bom_sfp_llm_policy_json', label: 'LLM 策略 JSON' } as any),
    ).toMatchObject({
      field: 'bom_sfp_llm_policy_json',
      component: 'jsonviewer',
    });
  });

  it('uses jsonviewer for field codes that explicitly store JSON strings', () => {
    expect(
      enrichDetailField({ field: 'bom_sfp_header_rule_json', label: '表头规则 JSON' } as any, {
        code: 'bom_sfp_header_rule_json',
        dataType: 'string',
      }),
    ).toMatchObject({
      field: 'bom_sfp_header_rule_json',
      component: 'jsonviewer',
    });
  });

  it('uses extension dictCode, renderComponent, and displayName from field-meta', () => {
    expect(
      enrichDetailField({ field: 'sc_cascade_category', label: 'SC_CASCADE_CATEGORY' } as any, {
        code: 'sc_cascade_category',
        dataType: 'string',
        extension: {
          dictCode: 'sc_cascade_category_dict',
          renderComponent: 'cascadeselect',
          displayName: '级联分类',
        },
      }),
    ).toMatchObject({
      field: 'sc_cascade_category',
      label: '级联分类',
      dictCode: 'sc_cascade_category_dict',
      component: 'cascadeselect',
      props: {
        dictCode: 'sc_cascade_category_dict',
      },
    });
  });
});

describe('settings-card field presentation', () => {
  it('enriches fallback field codes with business display names', () => {
    const field = resolveSettingsCardField(
      { field: 'inv_in_source_type' } as any,
      (fieldCode) => fieldCode,
      (candidate) => enrichDetailField(candidate, { displayName: '来源类型' }),
    );

    expect(field.label).toBe('来源类型');
  });

  it('prefers reference display values and resolves dictionary labels', () => {
    expect(
      resolveSettingsCardDisplayValue('warehouse-pid', '生产仓', { field: 'warehouse' } as any),
    ).toBe('生产仓');
    expect(
      resolveSettingsCardDisplayValue(
        'draft',
        'draft',
        { field: 'status', dictCode: 'receipt_status' } as any,
        () => [{ value: 'draft', label: '草稿' }],
      ),
    ).toBe('草稿');
  });

  it('formats settings-card datetimes in the effective business timezone', () => {
    expect(
      resolveSettingsCardDisplayValue(
        '2026-08-12T19:58:15.058+00:00',
        undefined,
        { field: 'started_at', dataType: 'datetime' } as any,
        undefined,
        'Asia/Shanghai',
        { datetime: 'YYYY-MM-DD HH:mm:ss' },
      ),
    ).toBe('2026-08-13 03:58:15');
  });
});

describe('collectDetailDictCodes', () => {
  it('collects dictionary dependencies of a workflow panel read-only fallback', () => {
    expect(collectDetailDictCodes({ blocks: [{
      id: 'approval', blockType: 'workflow-panel', fields: [{ field: 'risk', dictCode: 'risk_levels' }],
    }] }, new Map())).toEqual(['risk_levels']);
  });

  it('preloads the explicit header dictionary for an API projection without model metadata', () => {
    expect(collectDetailDictCodes({ blocks: [], extension: { headerStatusField: 'progress', headerStatusDictCode: 'business_status' } }, new Map())).toEqual(['business_status']);
  });

  it('loads dictionary dependencies used by nested read-only sub-table columns without model metadata', () => {
    expect(
      collectDetailDictCodes(
        {
          blocks: [
            {
              id: 'shipment_batches',
              blockType: 'sub-table',
              dataPath: 'shipments',
              columns: [{ field: 'state', dictCode: 'shipment_status', renderType: 'tag' }],
            },
          ],
        },
        new Map(),
      ),
    ).toEqual(['shipment_status']);
  });

  it('collects table column dictionaries inside tabs and deduplicates field dependencies', () => {
    expect(
      collectDetailDictCodes(
        {
          blocks: [
            {
              id: 'detail_tabs',
              blockType: 'tabs',
              tabs: [
                {
                  key: 'batches',
                  label: 'Batches',
                  blocks: [
                    {
                      id: 'batches',
                      blockType: 'table',
                      table: {
                        columns: [
                          { field: 'state', dictCode: 'shipment_status' },
                          { field: 'source', dictCode: 'shipment_source' },
                        ],
                      },
                    },
                    {
                      id: 'summary',
                      blockType: 'detail-section',
                      fields: [{ field: 'state', dictCode: 'shipment_status' }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        new Map(),
      ),
    ).toEqual(['shipment_status', 'shipment_source']);
  });

  it('collects dict codes declared by settings-card detail sections', () => {
    expect(
      collectDetailDictCodes(
        {
          blocks: [
            {
              id: 'receipt-summary',
              blockType: 'detail-section',
              extension: { displayVariant: 'settings-card' },
              fields: [
                { field: 'receipt_type', dictCode: 'receipt_type' },
                { field: 'status', dictCode: 'receipt_status' },
              ],
            },
          ],
        },
        new Map(),
      ),
    ).toEqual(['receipt_type', 'receipt_status']);
  });

  it('collects dict codes declared inside field-meta extension props', () => {
    const modelFieldMap = new Map<string, any>([
      [
        'sc_tree_node',
        {
          code: 'sc_tree_node',
          extension: { dictCode: 'sc_tree_dept_dict' },
        },
      ],
    ]);

    expect(
      collectDetailDictCodes(
        {
          blocks: [
            {
              id: 'tabs-main',
              blockType: 'tabs',
              tabs: [
                {
                  key: 'main',
                  label: 'Main',
                  blocks: [
                    {
                      id: 'tab-form-section',
                      blockType: 'form-section',
                      fields: [{ field: 'sc_tree_node' }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        modelFieldMap,
      ),
    ).toEqual(['sc_tree_dept_dict']);
  });
});

describe('resolveSubTableDataSourceConfig', () => {
  it('resolves canonical block dataSource IDs from schema dataSources before rendering sub-tables', () => {
    const config = {
      id: 'subtable_ds_dataSource',
      type: 'api' as const,
      endpoint: '/api/dynamic/showcase_all_fields/list',
      params: {
        pageNum: '1',
        pageSize: '5',
      },
    };

    expect(
      resolveSubTableDataSourceConfig('subtable_ds_dataSource', {
        subtable_ds_dataSource: config,
      }),
    ).toEqual(config);
  });
});

describe('resolveActiveDetailTab', () => {
  const tabs = [
    { key: 'overview', label: 'Overview', blocks: [] },
    { key: 'review', label: 'Review', blocks: [] },
  ] as any;

  it('returns only the requested active tab', () => {
    expect(resolveActiveDetailTab(tabs, 1)).toMatchObject({
      index: 1,
      tab: { key: 'review' },
    });
  });

  it('falls back to the first tab when the active index is out of range', () => {
    expect(resolveActiveDetailTab(tabs, 99)).toMatchObject({
      index: 0,
      tab: { key: 'overview' },
    });
  });

  it('returns null when no tabs are configured', () => {
    expect(resolveActiveDetailTab([], 0)).toBeNull();
  });
});

describe('resolveVisibleDetailTabs', () => {
  const tabs = [
    { key: 'overview', label: 'Overview', blocks: [] },
    { key: '__comments__', label: 'Comments', system: true, blocks: [] },
    { key: '__approval_comments__', label: 'Approval Comments', system: true, blocks: [] },
    { key: '__field_history__', label: 'Field History', system: true, blocks: [] },
  ] as any;

  it('hides all system tabs while creating a new record', () => {
    expect(
      resolveVisibleDetailTabs(tabs, undefined, { extension: {} }).map((tab) => tab.key),
    ).toEqual(['overview']);
  });

  it('hides only configured system tabs for an existing record', () => {
    expect(
      resolveVisibleDetailTabs(tabs, '01KTEST', {
        extension: { hiddenSystemTabs: ['__approval_comments__', '__field_history__'] },
      }).map((tab) => tab.key),
    ).toEqual(['overview', '__comments__']);
  });
});

describe('resolveVisibleDetailTabsFromBlocks', () => {
  const tabBlock = (
    id: string,
    key: string,
    visibleWhen?: string,
    detailTabOrder?: number,
    permissionCode?: string,
  ) =>
    ({
      id,
      blockType: 'tabs',
      visibleWhen,
      detailTabOrder,
      tabs: [{ key, label: key, blocks: [], permissionCode }],
    }) as any;

  it('composes all visible tab groups and does not let a hidden first group mask later groups', () => {
    const blocks = [
      tabBlock('draft-tabs', 'draft', "form.status == 'draft'"),
      { id: 'summary', blockType: 'description' },
      tabBlock('completed-tabs', 'completed', "form.status == 'completed'"),
    ] as any;

    expect(
      resolveVisibleDetailTabsFromBlocks(
        blocks,
        (expression) => expression === "form.status == 'completed'",
      ).map((tab) => tab.key),
    ).toEqual(['completed']);
  });

  it('orders simultaneously visible groups by detailTabOrder before source order', () => {
    const blocks = [
      tabBlock('import-tabs', 'field-sources', undefined, 10),
      tabBlock('workbench-tabs', 'overview', undefined, 0),
      tabBlock('exports-tabs', 'exports', undefined, 0),
    ] as any;

    expect(resolveVisibleDetailTabsFromBlocks(blocks, () => true).map((tab) => tab.key)).toEqual([
      'overview',
      'exports',
      'field-sources',
    ]);
  });

  it('filters individual permission-gated tabs while preserving visible groups', () => {
    const blocks = [
      tabBlock('public-tabs', 'overview'),
      tabBlock('price-tabs', 'bom_price', undefined, undefined, 'qo.quote.bom_price.read'),
      tabBlock('fee-tabs', 'process_fee', undefined, undefined, 'qo.quote.process_fee.read'),
    ] as any;

    expect(
      resolveVisibleDetailTabsFromBlocks(
        blocks,
        () => true,
        (code) => code !== 'qo.quote.process_fee.read',
      ).map((tab) => tab.key),
    ).toEqual(['overview', 'bom_price']);
  });

  it('fails closed when a tab declares a permission but no permission checker is supplied', () => {
    const blocks = [
      tabBlock('public-tabs', 'overview'),
      tabBlock('price-tabs', 'bom_price', undefined, undefined, 'qo.quote.bom_price.read'),
    ] as any;

    expect(resolveVisibleDetailTabsFromBlocks(blocks, () => true).map((tab) => tab.key)).toEqual([
      'overview',
    ]);
  });
});

describe('resolveVisibleTopLevelDetailBlocks', () => {
  it('preserves an explicit body toolbar after the detail content without rendering the header toolbar twice', () => {
    const blocks = [{ id: 'header', blockType: 'toolbar' },{ id: 'body', blockType: 'detail-section' },
      { id: 'after-reading', blockType: 'toolbar', detailPlacement: 'body' }] as any;
    expect(resolveVisibleTopLevelDetailBlocks(blocks, () => true).map(block => block.id)).toEqual(['body','after-reading']);
  });
  it('keeps visible content blocks that sit beside tabs in source order', () => {
    const blocks = [
      { id: 'toolbar', blockType: 'toolbar' },
      { id: 'metrics', blockType: 'metric-strip', detailPlacement: 'header' },
      { id: 'tabs', blockType: 'tabs', tabs: [] },
      { id: 'profile-fields', blockType: 'form-section' },
      { id: 'audit', blockType: 'description' },
    ] as any;

    expect(resolveVisibleTopLevelDetailBlocks(blocks, () => true).map((block) => block.id)).toEqual(
      ['profile-fields', 'audit'],
    );
  });

  it('removes hidden top-level blocks without dropping later visible blocks', () => {
    const blocks = [
      {
        id: 'candidate-only',
        blockType: 'form-section',
        visibleWhen: "form.status == 'candidate'",
      },
      { id: 'always', blockType: 'form-section' },
    ] as any;

    expect(
      resolveVisibleTopLevelDetailBlocks(blocks, () => false).map((block) => block.id),
    ).toEqual(['always']);
  });
});

describe('resolveDirectSpecializedDetailBlocks', () => {
  it('keeps specialized live blocks on a detail page without tabs in source order', () => {
    const blocks = [
      { id: 'fields', blockType: 'form-section' },
      { id: 'timeline', blockType: 'activity-timeline' },
      { id: 'comments', blockType: 'record-comments' },
      { id: 'history', blockType: 'field-history' },
      { id: 'approval', blockType: 'workflow-panel' },
      { id: 'chart', blockType: 'chart' },
    ] as any;

    expect(resolveDirectSpecializedDetailBlocks(blocks).map((block) => block.id)).toEqual([
      'timeline',
      'comments',
      'history',
      'approval',
    ]);
  });
});

describe('evaluateDetailVisibleWhen', () => {
  it('evaluates top-level detail visibility against reactive runtime state', () => {
    const record = { status: 'completed' };

    expect(
      evaluateDetailVisibleWhen('state.showImportEvidence === true', record, {
        state: { showImportEvidence: true },
      }),
    ).toBe(true);
    expect(
      evaluateDetailVisibleWhen('state.showImportEvidence === true', record, {
        state: { showImportEvidence: false },
      }),
    ).toBe(false);
    expect(evaluateDetailVisibleWhen("form.status == 'completed'", record)).toBe(true);
  });

  it('keeps interactive form inputs visible while loaded record values remain authoritative', () => {
    const record = { pid: 'loaded-record', status: 'draft', row_version: 7 };
    const runtimeContext = {
      record: { pid: 'stale-record', status: 'closed', row_version: 99 },
      row: { pid: 'stale-record' },
      form: { status: 'closed', row_version: 99, picker: 'source', selectedInput: { name: 'Retained input' } },
      state: { selectedRows: [] },
    };
    expect(evaluateDetailVisibleWhen("form.picker === 'source' && form.selectedInput.name === 'Retained input'", record, runtimeContext)).toBe(true);
    expect(evaluateDetailVisibleWhen("form.status === 'draft' && form.row_version === 7 && record.pid === 'loaded-record' && row.pid === 'loaded-record'", record, runtimeContext)).toBe(true);
    expect(evaluateDetailVisibleWhen("form.status === 'closed' || form.row_version === 99 || record.pid === 'stale-record'", record, runtimeContext)).toBe(false);
    for (const cleared of [null, undefined]) {
      expect(evaluateDetailVisibleWhen("form.picker === 'source'", record, { form: { picker: cleared } })).toBe(false);
    }
    expect(evaluateDetailVisibleWhen("form.picker === 'source'", record)).toBe(false);
  });

  it('preserves runtime user permissions for top-level detail visibility', () => {
    const runtimeContext = {
      global: {
        locale: 'zh-CN',
        theme: 'light',
        user: {
          id: 'sales-user',
          name: 'Sales User',
          email: 'sales@example.com',
          roles: ['sales'],
          permissions: ['model.crm_account_common.read'],
        },
      },
    };

    expect(
      evaluateDetailVisibleWhen(
        "hasPermission('model.crm_account_common.read')",
        { status: 'draft' },
        runtimeContext,
      ),
    ).toBe(true);
    expect(
      evaluateDetailVisibleWhen(
        "hasPermission('model.crm_account_common.update')",
        { status: 'draft' },
        runtimeContext,
      ),
    ).toBe(false);
  });
});

describe('getByDataPath', () => {
  it('reads nested values by dot-path', () => {
    expect(getByDataPath({ a: { b: { c: 7 } } }, 'a.b.c')).toBe(7);
    expect(getByDataPath({ version: { versionNo: 2 } }, 'version')).toEqual({ versionNo: 2 });
  });
  it('returns the object itself when path is empty, undefined for missing segments', () => {
    const obj = { x: 1 };
    expect(getByDataPath(obj, '')).toBe(obj);
    expect(getByDataPath(obj, undefined)).toBe(obj);
    expect(getByDataPath(obj, 'y.z')).toBeUndefined();
    expect(getByDataPath(null, 'a')).toBeNull();
  });
});

describe('resolveDetailRecordEndpoint', () => {
  it('falls back to the dynamic-model convention endpoint when no extension.dataSource', () => {
    expect(resolveDetailRecordEndpoint({}, 'showcase_all_fields', '900202')).toEqual({
      endpoint: '/api/dynamic/showcase_all_fields/900202',
      method: 'get',
    });
  });
  it('prefers schema.modelCode over tableName for the fallback endpoint', () => {
    expect(resolveDetailRecordEndpoint({ modelCode: 'crm_activity' }, 'crm-my-tasks', '5')).toEqual(
      { endpoint: '/api/dynamic/crm_activity/5', method: 'get' },
    );
  });
  it('uses a custom api dataSource endpoint, replacing the {id} placeholder', () => {
    expect(
      resolveDetailRecordEndpoint(
        {
          extension: {
            dataSource: { type: 'api', method: 'get', endpoint: '/api/billing/plans/{id}' },
          },
        },
        'billing_plan_catalog_detail',
        '900202',
      ),
    ).toEqual({ endpoint: '/api/billing/plans/900202', method: 'get' });
  });
  it('uses recordPid placeholders for custom api dataSource endpoints', () => {
    expect(
      resolveDetailRecordEndpoint(
        {
          extension: {
            dataSource: { type: 'api', endpoint: '/api/billing/plans/{recordPid}' },
          },
        },
        'billing_plan_catalog_detail',
        '900202',
      ),
    ).toEqual({ endpoint: '/api/billing/plans/900202', method: 'get' });

    expect(
      resolveDetailRecordEndpoint(
        {
          extension: {
            dataSource: { type: 'api', endpoint: '/api/billing/plans/${recordPid}' },
          },
        },
        'billing_plan_catalog_detail',
        'abc/def',
      ),
    ).toEqual({ endpoint: '/api/billing/plans/abc%2Fdef', method: 'get' });
  });

  it('allows singleton detail API endpoints without a route record pid', () => {
    expect(
      resolveDetailRecordEndpoint(
        { extension: { dataSource: { type: 'api', endpoint: '/api/tenant/info' } } },
        'tenant_profile',
        '',
      ),
    ).toEqual({ endpoint: '/api/tenant/info', method: 'get' });
  });
  it('appends /{recordPid} when the api endpoint has no placeholder, and honors post', () => {
    expect(
      resolveDetailRecordEndpoint(
        {
          extension: {
            dataSource: { type: 'api', method: 'POST', endpoint: '/api/billing/plans/' },
          },
        },
        't',
        '900202',
      ),
    ).toEqual({ endpoint: '/api/billing/plans/900202', method: 'post' });
  });
  it('uses a custom api dataSource endpoint as-is for singleton detail pages without record pid', () => {
    expect(
      resolveDetailRecordEndpoint(
        {
          extension: {
            dataSource: {
              type: 'api',
              method: 'get',
              endpoint: '/api/admin/account-security-policy',
            },
          },
        },
        'account_security_policy_detail',
        '',
      ),
    ).toEqual({ endpoint: '/api/admin/account-security-policy', method: 'get' });
  });
  it('url-encodes the record id', () => {
    expect(
      resolveDetailRecordEndpoint(
        { extension: { dataSource: { type: 'api', endpoint: '/api/x/{id}' } } },
        't',
        'a b',
      ).endpoint,
    ).toBe('/api/x/a%20b');
  });
});

describe('unwrapDetailRecord', () => {
  it('returns the recordPath-selected object as the master record', () => {
    expect(
      unwrapDetailRecord({ version: { versionNo: 2 }, priceComponents: [] }, 'version'),
    ).toEqual({
      versionNo: 2,
    });
  });
  it('returns the raw payload when no recordPath', () => {
    expect(unwrapDetailRecord({ a: 1 })).toEqual({ a: 1 });
  });
  it('returns {} for null payload or non-object recordPath target', () => {
    expect(unwrapDetailRecord(null, 'version')).toEqual({});
    expect(unwrapDetailRecord({ version: 'oops' }, 'version')).toEqual({});
  });
});

describe('extractBlockDataRows', () => {
  it('extracts a nested array for a block dataPath', () => {
    const raw = { version: {}, priceComponents: [{ id: 1 }, { id: 2 }] };
    expect(extractBlockDataRows(raw, 'priceComponents')).toEqual([{ id: 1 }, { id: 2 }]);
  });
  it('returns [] when the path is missing, not an array, or dataPath absent', () => {
    expect(extractBlockDataRows({ a: 1 }, 'priceComponents')).toEqual([]);
    expect(extractBlockDataRows({ priceComponents: 'x' }, 'priceComponents')).toEqual([]);
    expect(extractBlockDataRows({ a: [] }, undefined)).toEqual([]);
    expect(extractBlockDataRows(null, 'a')).toEqual([]);
  });
});

describe('resolveDetailHeaderLayoutClasses', () => {
  it('drops the action cluster as a whole row instead of wrapping per button', () => {
    const { container, actions } = resolveDetailHeaderLayoutClasses();
    expect(container).toContain('sm:flex-wrap');
    expect(container).toContain('sm:justify-between');
    expect(actions).toContain('flex-wrap');
    expect(actions).toContain('sm:justify-end');
    expect(actions).toContain('min-w-0');
  });
});

describe('resolveDetailPdfFileName', () => {
  const t = (key: string, _vars?: Record<string, unknown>) => key;

  it('prefers the business code for the export file name', () => {
    expect(
      resolveDetailPdfFileName(
        { title: { 'zh-CN': '销售合同详情', en: 'Sales Order Detail' } } as any,
        { sl_ctr_code: 'CTR-20260829-001' } as any,
        'sl_sales_contract_common',
        'zh-CN',
        t as any,
      ),
    ).toBe('销售合同详情-CTR-20260829-001');
  });

  it('falls back to the page title without a business code', () => {
    expect(
      resolveDetailPdfFileName(
        { title: { 'zh-CN': '客户详情', en: 'Account Detail' } } as any,
        {} as any,
        'crm_account_common',
        'zh-CN',
        t as any,
      ),
    ).toBe('客户详情');
  });

  it('falls back to the table name when neither title nor code resolve', () => {
    expect(
      resolveDetailPdfFileName({} as any, {} as any, 'sl_sales_order_common', 'en', t as any),
    ).toBe('sl_sales_order_common');
  });
});

describe('resolvePermissionHiddenDataSourceIds', () => {
  const buildSchema = (
    blocks: any[],
    dataSources: Record<string, any>,
  ) =>
    ({
      blocks,
      dataSources,
    }) as any;

  it('gates direct and expression-only reads before registration without suppressing shared reads', () => {
    const restricted = { type: 'api', anyPermissionCodes: ['manage', 'review'] };
    const schema = buildSchema([{ blockType: 'table', dataSource: 'direct' }], {
      direct: restricted,
      summary: restricted,
      ordinary: { type: 'api' },
      empty: { type: 'api', anyPermissionCodes: [] },
    });
    const denied = new Set(['direct', 'summary', 'empty']);
    expect(resolvePermissionHiddenDataSourceIds(schema)).toEqual(denied);
    expect(resolvePermissionHiddenDataSourceIds(schema, () => false)).toEqual(denied);
    for (const permission of ['manage', 'review']) {
      expect(resolvePermissionHiddenDataSourceIds(schema, code => code === permission)).toEqual(new Set(['empty']));
    }
  });

  it('excludes ids referenced only by permission-hidden tabs', () => {
    const schema = buildSchema(
      [
        {
          blockType: 'metric-strip',
          id: 'header_metrics',
          dataSource: 'quoteHeaderSummary',
        },
        {
          blockType: 'tabs',
          tabs: [
            {
              key: 'bom_price',
              blocks: [{ blockType: 'table', id: 'lines_table', dataSource: 'lines' }],
            },
            {
              key: 'process_fee',
              permissionCode: 'qo.quote.process_fee.read',
              blocks: [
                { blockType: 'table', id: 'hit_table', dataSource: 'processFeeRuleHits' },
                { blockType: 'metric-strip', id: 'fee_metrics', dataSource: 'processFeeMetrics' },
              ],
            },
            {
              key: 'output',
              permissionCode: 'qo.quote.output.read',
              blocks: [{ blockType: 'table', id: 'docs', dataSource: 'quoteDocuments' }],
            },
          ],
        },
      ],
      {
        quoteHeaderSummary: {},
        lines: {},
        processFeeRuleHits: {},
        processFeeMetrics: {},
        quoteDocuments: {},
        neverReferencedByAnyBlock: {},
      },
    );
    const salesPermission = (code: string) =>
      code !== 'qo.quote.process_fee.read' && code !== 'qo.quote.output.read';

    const hidden = resolvePermissionHiddenDataSourceIds(schema, salesPermission);

    expect(hidden).toEqual(
      new Set(['processFeeRuleHits', 'processFeeMetrics', 'quoteDocuments']),
    );
  });

  it('keeps a datasource that is also referenced by a visible tab', () => {
    const schema = buildSchema(
      [
        {
          blockType: 'tabs',
          tabs: [
            {
              key: 'price',
              blocks: [{ blockType: 'table', dataSource: 'lines' }],
            },
            {
              key: 'gerber',
              permissionCode: 'qo.quote.spec_process.read',
              blocks: [
                { blockType: 'gerber-viewer', dataSource: 'lines' },
                { blockType: 'metric-strip', dataSource: 'processFeeMetrics' },
              ],
            },
          ],
        },
      ],
      { lines: {}, processFeeMetrics: {} },
    );
    // The caller lacks the gerber surface, but `lines` is still referenced by
    // the visible price tab and must stay registered.
    const hidden = resolvePermissionHiddenDataSourceIds(
      schema,
      (code) => code !== 'qo.quote.spec_process.read',
    );

    expect(hidden).toEqual(new Set(['processFeeMetrics']));
  });

  it('keeps ids that no visible or hidden block references (page code may use them)', () => {
    const schema = buildSchema(
      [
        {
          blockType: 'tabs',
          tabs: [
            { key: 'only', blocks: [{ blockType: 'table', dataSource: 'lines' }] },
          ],
        },
      ],
      { lines: {}, generatedFieldOptions: {} },
    );

    const hidden = resolvePermissionHiddenDataSourceIds(schema, () => false);

    expect(hidden).toEqual(new Set());
  });

  it('keeps form-section field option sources on visible blocks', () => {
    const schema = buildSchema(
      [
        {
          blockType: 'form-section',
          fields: [{ field: 'status', dataSource: 'statusOptions' }],
        },
        {
          blockType: 'tabs',
          tabs: [
            {
              key: 'hidden_tab',
              permissionCode: 'qo.quote.output.read',
              blocks: [{ blockType: 'table', dataSource: 'quoteDocuments' }],
            },
          ],
        },
      ],
      { statusOptions: {}, quoteDocuments: {} },
    );

    const hidden = resolvePermissionHiddenDataSourceIds(schema, () => false);

    expect(hidden).toEqual(new Set(['quoteDocuments']));
  });

  it('returns an empty set for schemas without datasources', () => {
    expect(resolvePermissionHiddenDataSourceIds(buildSchema([], {}), () => true)).toEqual(
      new Set(),
    );
    expect(resolvePermissionHiddenDataSourceIds(null, () => true)).toEqual(new Set());
  });
});

describe('resolvePermissionHiddenDataSourceIds with cross-surface refresh lists', () => {
  it('treats poll.reload mentions in visible blocks as refresh instructions, not consumption', () => {
    // Regression shape from the QuoteOps quote detail: the material status
    // banner (visible to sales) declares poll.reload entries for the
    // process-fee/output surfaces that #426 withholds from qo_sales. The
    // banner renders quoteRecomputeStatus; the reload targets must stay
    // excludable because DataSourceManager.fetch no-ops on unregistered ids.
    const schema = {
      blocks: [
        {
          blockType: 'status-banner',
          id: 'material_processing_status',
          dataSource: 'quoteRecomputeStatus',
          poll: {
            enabledWhenStatuses: ['pending', 'running'],
            reload: ['quoteRecomputeStatus', 'processFeeMetrics', 'processFeeRuleHits', 'outputReadiness'],
          },
        },
        {
          blockType: 'tabs',
          tabs: [
            { key: 'material', blocks: [{ blockType: 'table', dataSource: 'materialsOverview' }] },
            {
              key: 'process_fee',
              permissionCode: 'qo.quote.process_fee.read',
              blocks: [
                { blockType: 'metric-strip', dataSource: 'processFeeMetrics' },
                { blockType: 'table', dataSource: 'processFeeRuleHits' },
              ],
            },
            {
              key: 'output',
              permissionCode: 'qo.quote.output.read',
              blocks: [{ blockType: 'table', dataSource: 'outputReadiness' }],
            },
          ],
        },
      ],
      dataSources: {
        quoteRecomputeStatus: {},
        materialsOverview: {},
        processFeeMetrics: {},
        processFeeRuleHits: {},
        outputReadiness: {},
      },
    } as any;

    const sales = (code: string) =>
      code !== 'qo.quote.process_fee.read' && code !== 'qo.quote.output.read';

    expect(resolvePermissionHiddenDataSourceIds(schema, sales)).toEqual(
      new Set(['processFeeMetrics', 'processFeeRuleHits', 'outputReadiness']),
    );
  });
});

describe('persistent detail task blocks',()=>{
  it('keeps specialized workflow headers above tabs without duplicating them in the body',()=>{
    const task = {id:'task',blockType:'workflow-panel',detailPlacement:'header',permissionCode:'bpm.process.read'};
    const history = {id:'history',blockType:'workflow-panel'};
    const tabs = {id:'tabs',blockType:'tabs',detailPlacement:'header'};
    const blocks = [task, history, tabs] as any;
    expect(resolvePersistentDetailHeaderBlocks(blocks)).toEqual([task]);
    expect(resolveVisibleTopLevelDetailBlocks(blocks,()=>true)).toEqual([history]);
  });
});

it('does not reserve persistent header space for hidden or unauthorized task blocks',()=>{
  const block={id:'task',blockType:'workflow-panel',detailPlacement:'header',permissionCode:'workflow.read',visibleWhen:'submitted'} as any;
  expect(resolvePersistentDetailHeaderBlocks([block],()=>false,()=>true)).toEqual([]);
  expect(resolvePersistentDetailHeaderBlocks([block],()=>true,()=>false)).toEqual([]);
});
it('lets an explicitly composed detail opt out of the automatic approval report',()=>{
  expect(shouldRenderInlineDetailApproval({extension:{showInlineApprovalPanel:false}})).toBe(false);
  expect(shouldRenderInlineDetailApproval({})).toBe(true);
});
