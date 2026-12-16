import { act, renderHook } from '@testing-library/react';
import { useEffect, useLayoutEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  useListKeywordSearch,
  useListApiReadRetry,
  applyLocalSortUpdate,
  beginLatestListRequest,
  useRestoreSavedViewFromUrl,
  useSerializedSearchParamsUpdater,
} from '../ListPageContent';
import {
  areListSortFilterQueriesEqual,
  isListQuerySettled,
  findPersonalPresetSavedView,
  pruneNoopViewConfigPatch,
  resolveListSavedViewPageKey,
  resolveUrlStateSyncAction,
} from '../list/listViewConfig';
import {
  buildListReferenceDisplayCacheKey,
  collectListReferenceDisplayConfigs,
  collectListReferenceValues,
  resolveListReferenceFilterLabel,
  resolveListSystemReferenceDisplayConfig,
  shouldResolveListSystemReferenceValue,
} from '../list/listReferenceDisplay';
import {
  buildBulkFieldCommandPayload,
  resolveListMiscBlocksPosition,
  resolveTableBlockRowActions,
  shouldSkipListData,
  shouldSkipModelFieldMeta,
  resolveInitialListTabKey,
} from '../list/listSchemaPolicy';
import {
  buildViewManageFieldOptions,
  buildListColumnSettingsDefinitions,
  buildListFilterFieldMetadata,
  getListFieldValueWithAlias,
  renderComponentToValueType,
  resolveColumnCapabilityDataType,
  resolveFieldMetaDataType,
  resolveFieldMetaDisplayName,
  resolveFieldMetaRenderComponent,
} from '../list/listFieldMetadata';
import {
  queryConditionToExportCondition,
  viewFilterToQueryCondition,
  tabFilterToQueryCondition,
  resolveSavedViewFilterExpressions,
  collectListSchemaFieldNames,
  collectListBareParamFilters,
  resolveUserFilterCondition,
} from '../list/listFilterConditions';

describe('beginLatestListRequest', () => {
  it('prevents a slower previous response from committing after a newer request starts', () => {
    const sequenceRef = { current: 0 };
    const mayCommitInitialLoad = beginLatestListRequest(sequenceRef);
    const mayCommitKeywordSearch = beginLatestListRequest(sequenceRef);

    expect(mayCommitKeywordSearch()).toBe(true);
    expect(mayCommitInitialLoad()).toBe(false);
  });

  it('keeps the current request valid until another request supersedes it', () => {
    const sequenceRef = { current: 0 };
    const mayCommit = beginLatestListRequest(sequenceRef);

    expect(mayCommit()).toBe(true);
    expect(mayCommit()).toBe(true);
  });
});

describe('resolveInitialListTabKey', () => {
  it('uses the explicit all tab when the DSL provides one', () => {
    expect(
      resolveInitialListTabKey([
        { blockType: 'tabs', tabs: [{ key: 'available' }, { key: 'all' }] },
      ]),
    ).toBe('all');
  });

  it('uses the first DSL tab when no all tab exists', () => {
    expect(
      resolveInitialListTabKey([
        { blockType: 'tabs', tabs: [{ key: 'available' }, { key: 'claimed' }] },
      ]),
    ).toBe('available');
  });

  it('falls back to all when the page has no valid tabs', () => {
    expect(resolveInitialListTabKey([])).toBe('all');
    expect(resolveInitialListTabKey([{ blockType: 'tabs', tabs: [{}] }])).toBe('all');
  });
});

describe('buildBulkFieldCommandPayload', () => {
  it('maps the collected value only to the DSL-owned command input', () => {
    expect(
      buildBulkFieldCommandPayload(
        { field: 'crm_opp_owner', component: 'MemberPicker', required: true },
        'user-public-pid',
      ),
    ).toEqual({ crm_opp_owner: 'user-public-pid' });
  });
});

describe('useSerializedSearchParamsUpdater', () => {
  it('merges same-turn functional URL updates instead of restoring a stale query string', () => {
    const committed: string[] = [];
    const routerSetter = vi.fn((nextInit: any) => {
      const next = typeof nextInit === 'function' ? nextInit(new URLSearchParams()) : nextInit;
      committed.push(new URLSearchParams(next).toString());
    });
    const { result } = renderHook(() =>
      useSerializedSearchParamsUpdater(
        new URLSearchParams('sort=updated_at%3Adesc'),
        routerSetter as any,
      ),
    );

    act(() => {
      result.current(
        (prev: URLSearchParams) => {
          const next = new URLSearchParams(prev);
          next.set('view', 'personal-view');
          return next;
        },
        { replace: true },
      );
      result.current(
        (prev: URLSearchParams) => {
          const next = new URLSearchParams(prev);
          next.set('pageNum', '1');
          return next;
        },
        { replace: true },
      );
    });

    expect(committed.at(-1)).toBe('sort=updated_at%3Adesc&view=personal-view&pageNum=1');
  });

  it('keeps the saved view when an earlier preset navigation commits later', () => {
    const committed: string[] = [];
    const routerSetter = vi.fn((next: any) => committed.push(new URLSearchParams(next).toString()));
    const { result, rerender } = renderHook(
      ({ search }: { search: string }) => useSerializedSearchParamsUpdater(new URLSearchParams(search), routerSetter as any),
      { initialProps: { search: 'pageSize=20' } },
    );
    act(() => {
      result.current(new URLSearchParams('pageSize=20&preset=modified_this_week'), { replace: true });
      result.current(new URLSearchParams('pageSize=20&view=personal-view'), { replace: true });
    });
    // The router acknowledges the earlier preset while the save is still pending.
    rerender({ search: 'pageSize=20&preset=modified_this_week' });
    act(() => result.current((prev: URLSearchParams) => {
      prev.set('pageNum', '1');
      return prev;
    }, { replace: true }));
    expect(new URLSearchParams(committed.at(-1)).get('view')).toBe('personal-view');
    expect(new URLSearchParams(committed.at(-1)).has('preset')).toBe(false);
    expect(new URLSearchParams(committed.at(-1)).get('pageNum')).toBe('1');
  });

  it('accepts external navigation after the latest write commits', () => {
    const routerSetter = vi.fn();
    const { result, rerender } = renderHook(
      ({ search }: { search: string }) => useSerializedSearchParamsUpdater(new URLSearchParams(search), routerSetter as any),
      { initialProps: { search: 'preset=modified_this_week' } },
    );
    act(() => result.current(new URLSearchParams('view=personal-view'), { replace: true }));
    rerender({ search: 'view=personal-view' });
    rerender({ search: 'preset=created_today' });
    act(() => result.current((prev: URLSearchParams) => {
      prev.set('pageNum', '2');
      return prev;
    }));
    expect(routerSetter.mock.calls.at(-1)?.[0].toString()).toBe('preset=created_today&pageNum=2');
  });

  it('preserves a save between the DOM commit and passive filter synchronization', () => {
    const routerSetter = vi.fn();
    const { rerender } = renderHook(({ search, save }: { search: string; save: boolean }) => {
      const update = useSerializedSearchParamsUpdater(new URLSearchParams(search), routerSetter as any);
      useLayoutEffect(() => {
        if (!save) return;
        update((prev: URLSearchParams) => {
          prev.delete('preset');
          prev.set('view', 'personal-view');
          return prev;
        });
      }, [save, update]);
      useEffect(() => {
        if (!save) return;
        update((prev: URLSearchParams) => {
          prev.set('pageNum', '1');
          return prev;
        });
      }, [save, update]);
    }, { initialProps: { search: 'preset=modified_this_week', save: false } });
    rerender({ search: 'preset=modified_this_week&pageSize=20', save: true });
    const final = routerSetter.mock.calls.at(-1)?.[0] as URLSearchParams;
    expect(final.get('view')).toBe('personal-view');
    expect(final.has('preset')).toBe(false);
    expect(final.get('pageNum')).toBe('1');
  });

  it('honors Back to an earlier query even when a newer write is pending', () => {
    const routerSetter = vi.fn();
    const { result, rerender } = renderHook(
      ({ search, key, action }: { search: string; key: string; action: 'POP' | 'REPLACE' }) => useSerializedSearchParamsUpdater(
        new URLSearchParams(search), routerSetter as any, undefined, { key, action },
      ),
      { initialProps: { search: 'pageSize=20', key: 'initial', action: 'POP' as 'POP' | 'REPLACE' } },
    );
    act(() => {
      result.current(new URLSearchParams('preset=modified_this_week'));
      result.current(new URLSearchParams('view=personal-view'));
    });
    rerender({ search: 'preset=modified_this_week', key: 'back', action: 'POP' });
    act(() => result.current((prev: URLSearchParams) => {
      prev.set('pageNum', '2');
      return prev;
    }));
    expect(routerSetter.mock.calls.at(-1)?.[0].toString()).toBe('preset=modified_this_week&pageNum=2');
  });

  it('accepts an unrelated external navigation while local writes are pending', () => {
    const routerSetter = vi.fn();
    const { result, rerender } = renderHook(
      ({ search }: { search: string }) => useSerializedSearchParamsUpdater(new URLSearchParams(search), routerSetter as any),
      { initialProps: { search: '' } },
    );
    act(() => result.current(new URLSearchParams('view=personal-view')));
    rerender({ search: 'keyword=external' });
    act(() => result.current((prev: URLSearchParams) => {
      prev.set('pageNum', '2');
      return prev;
    }));
    expect(routerSetter.mock.calls.at(-1)?.[0].toString()).toBe('keyword=external&pageNum=2');
  });

  it('does not treat a new params object with the same query as an acknowledgement', () => {
    const routerSetter = vi.fn();
    const { result, rerender } = renderHook(
      ({ search }: { search: string }) => useSerializedSearchParamsUpdater(new URLSearchParams(search), routerSetter as any),
      { initialProps: { search: '' } },
    );
    act(() => result.current(new URLSearchParams('view=personal-view')));
    rerender({ search: '' });
    act(() => result.current((prev: URLSearchParams) => {
      prev.set('pageNum', '1');
      return prev;
    }));
    expect(routerSetter.mock.calls.at(-1)?.[0].toString()).toBe('view=personal-view&pageNum=1');
  });

  it('drops queued list URL writes after an outgoing page navigation begins', () => {
    const routerSetter = vi.fn();
    const writesEnabledRef = { current: true };
    const { result } = renderHook(() =>
      useSerializedSearchParamsUpdater(
        new URLSearchParams('sort=updated_at%3Adesc'),
        routerSetter as any,
        writesEnabledRef,
      ),
    );

    act(() => {
      writesEnabledRef.current = false;
      result.current(new URLSearchParams('sort=created_at%3Aasc'), { replace: true });
    });

    expect(routerSetter).not.toHaveBeenCalled();
  });
});

describe('renderComponentToValueType', () => {
  it('maps renderComponent (and DSL renderType) to a list cell valueType', () => {
    expect(renderComponentToValueType('colorpicker')).toBe('color');
    expect(renderComponentToValueType('progress')).toBe('progress');
    expect(renderComponentToValueType('rating')).toBe('rating');
    expect(renderComponentToValueType('moneyinput')).toBe('currency');
    expect(renderComponentToValueType('input')).toBeUndefined();
    expect(renderComponentToValueType(undefined)).toBeUndefined();
  });
});

describe('buildListColumnSettingsDefinitions', () => {
  it('combines DSL defaults, hidden readable model fields and system fields', () => {
    const modelFields = new Map<string, any>([
      ['name', { code: 'name', dataType: 'string', extension: { displayName: '名称' } }],
      ['amount', { code: 'amount', dataType: 'decimal', extension: { displayName: '金额' } }],
      ['private_note', { code: 'private_note', dataType: 'string', visible: false }],
    ]);

    expect(
      buildListColumnSettingsDefinitions(
        [{ field: 'name', width: 180, fixed: 'left' }],
        modelFields,
        [{ field: 'updated_at', label: '更新时间', valueType: 'datetime' }],
        (column) => (typeof column.label === 'string' ? column.label : '名称'),
      ),
    ).toEqual([
      {
        field: 'name',
        label: '名称',
        dataType: 'string',
        group: 'business',
        defaultVisible: true,
        defaultWidth: 180,
        defaultFrozenPosition: 'left',
      },
      {
        field: 'amount',
        label: '金额',
        dataType: 'decimal',
        group: 'business',
        defaultVisible: false,
      },
      {
        field: 'updated_at',
        label: '更新时间',
        dataType: 'datetime',
        group: 'system',
        defaultVisible: false,
      },
    ]);
  });
});

describe('resolveFieldMetaRenderComponent', () => {
  it('reads extension.renderComponent from the field-meta map, normalized to lower case', () => {
    const map = new Map<string, any>([
      [
        'sc_color',
        { code: 'sc_color', dataType: 'string', extension: { renderComponent: 'ColorPicker' } },
      ],
      ['sc_name', { code: 'sc_name', dataType: 'string' }],
    ]);
    expect(resolveFieldMetaRenderComponent('sc_color', map)).toBe('colorpicker');
    expect(resolveFieldMetaRenderComponent('sc_name', map)).toBeUndefined();
    expect(resolveFieldMetaRenderComponent('missing', map)).toBeUndefined();
    expect(resolveFieldMetaRenderComponent('sc_color', undefined)).toBeUndefined();
  });
});

describe('getListFieldValueWithAlias', () => {
  it('reads camelCase API fields for snake_case DSL table columns', () => {
    const record = {
      processKey: 'wd_leave_approval',
      processName: '请假审批',
      deployedAt: '2026-06-24T02:35:57Z',
    };

    expect(getListFieldValueWithAlias(record, 'process_key')).toBe('wd_leave_approval');
    expect(getListFieldValueWithAlias(record, 'process_name')).toBe('请假审批');
    expect(getListFieldValueWithAlias(record, 'deployed_at')).toBe('2026-06-24T02:35:57Z');
  });

  it('keeps the exact list field value when both exact and alias keys exist', () => {
    expect(
      getListFieldValueWithAlias({ process_key: 'exact', processKey: 'alias' }, 'process_key'),
    ).toBe('exact');
  });
});

describe('collectListReferenceDisplayConfigs', () => {
  it('uses model field refTarget metadata to resolve reference display labels', () => {
    const configs = collectListReferenceDisplayConfigs(
      [
        {
          field: 'bom_task_project_id',
          label: 'Project',
        },
      ],
      new Map([
        [
          'bom_task_project_id',
          {
            code: 'bom_task_project_id',
            dataType: 'reference',
            extension: {
              refTarget: {
                modelCode: 'req_requirement_set_pcba_bom',
                displayField: 'bom_project_name',
              },
            },
          },
        ],
      ]),
    );

    expect(configs).toEqual([
      {
        field: 'bom_task_project_id',
        modelCode: 'req_requirement_set_pcba_bom',
        valueField: 'pid',
        displayField: 'bom_project_name',
        displayKey: 'bom_task_project_id_display',
      },
    ]);
    expect(buildListReferenceDisplayCacheKey(configs[0])).toBe(
      'bom_task_project_id|req_requirement_set_pcba_bom|pid|bom_project_name',
    );
  });
});

describe('resolveListSystemReferenceDisplayConfig', () => {
  it('routes sys_user references to the admin user detail endpoint', () => {
    expect(resolveListSystemReferenceDisplayConfig('sys_user')).toEqual({
      detailEndpoint: '/api/admin/users',
      labelFields: ['displayName', 'realName', 'username', 'email'],
    });
  });

  it('leaves normal business references on dynamic list resolution', () => {
    expect(resolveListSystemReferenceDisplayConfig('crm_account_common')).toBeUndefined();
  });

  it('only resolves path-style user identifiers, not already-projected display labels', () => {
    expect(shouldResolveListSystemReferenceValue('01KYXD8DZNMG0S0FMRHY3VSMNC')).toBe(true);
    expect(shouldResolveListSystemReferenceValue('user-9')).toBe(true);
    expect(shouldResolveListSystemReferenceValue('Admin User')).toBe(false);
    expect(shouldResolveListSystemReferenceValue('SOT qo_sales')).toBe(false);
  });
});

describe('resolveListSavedViewPageKey', () => {
  it('uses the loaded schema pageKey instead of the route model segment', () => {
    expect(resolveListSavedViewPageKey({ pageKey: 'e2et_order_list' }, 'e2et_order')).toBe(
      'e2et_order_list',
    );
  });

  it('falls back to the route table name when schema pageKey is absent', () => {
    expect(resolveListSavedViewPageKey({}, 'legacy_order')).toBe('legacy_order');
  });
});

describe('findPersonalPresetSavedView', () => {
  it('finds an existing personal SavedView created from a system preset', () => {
    const match = findPersonalPresetSavedView(
      [
        {
          pid: 'team-preset',
          scope: 'team',
          viewType: 'table',
          viewConfig: { meta: { originPresetKey: 'modified_this_week' } },
        },
        {
          pid: 'personal-preset',
          scope: 'personal',
          viewType: 'table',
          viewConfig: { meta: { originPresetKey: 'modified_this_week' } },
        },
      ],
      'modified_this_week',
    );

    expect(match?.pid).toBe('personal-preset');
  });

  it('ignores non-matching or non-personal preset views', () => {
    const match = findPersonalPresetSavedView(
      [
        {
          pid: 'created-today',
          scope: 'personal',
          viewType: 'table',
          viewConfig: { meta: { originPresetKey: 'created_today' } },
        },
        {
          pid: 'team-modified',
          scope: 'team',
          viewType: 'table',
          viewConfig: { meta: { originPresetKey: 'modified_this_week' } },
        },
      ],
      'modified_this_week',
    );

    expect(match).toBeUndefined();
  });
});

describe('pruneNoopViewConfigPatch', () => {
  it('removes empty sort patches that match the saved view state', () => {
    expect(pruneNoopViewConfigPatch({ rowHeight: 'medium', sorts: [] }, { sorts: [] })).toBeNull();
  });

  it('keeps empty sort patches when they clear a saved sort', () => {
    expect(
      pruneNoopViewConfigPatch(
        { sorts: [{ fieldCode: 'amount', direction: 'desc' }] },
        { sorts: [] },
      ),
    ).toEqual({ sorts: [] });
  });

  it('keeps other changed draft sections while pruning no-op sorts', () => {
    expect(
      pruneNoopViewConfigPatch(
        { rowHeight: 'medium', sorts: [] },
        { rowHeight: 'tall', sorts: [] },
      ),
    ).toEqual({ rowHeight: 'tall' });
  });
});

describe('useRestoreSavedViewFromUrl', () => {
  it('restores selection again when URL view pid changes after views are loaded', () => {
    type RestoreHookProps = {
      urlViewPid: string | null;
      savedViews: Array<{ pid: string; viewType?: 'table' | null }>;
    };
    const sourceView = {
      pid: 'source-view',
      name: 'Global View',
      scope: 'global',
      viewType: 'table',
    } as const;
    const copiedView = {
      pid: 'personal-copy',
      name: 'Global View - My Copy',
      scope: 'personal',
      viewType: 'table',
    } as const;
    const selectView = vi.fn();
    const setActiveViewType = vi.fn();

    const { rerender } = renderHook(
      ({ urlViewPid, savedViews }: RestoreHookProps) =>
        useRestoreSavedViewFromUrl({
          urlViewPid,
          savedViews,
          viewsLoading: false,
          selectView,
          setActiveViewType,
        }),
      {
        initialProps: {
          urlViewPid: sourceView.pid,
          savedViews: [sourceView, copiedView],
        },
      },
    );

    expect(selectView).toHaveBeenLastCalledWith(sourceView.pid);

    selectView.mockClear();
    rerender({
      urlViewPid: copiedView.pid,
      savedViews: [sourceView, copiedView],
    });

    expect(selectView).toHaveBeenCalledTimes(1);
    expect(selectView).toHaveBeenCalledWith(copiedView.pid);
  });
});

describe('resolveTableBlockRowActions', () => {
  it('keeps nested table.rowActions executable for API-backed DSL pages', () => {
    expect(
      resolveTableBlockRowActions({
        blockType: 'table',
        rowActions: [{ code: 'detail' }],
        table: {
          rowActions: [
            { code: 'test', action: { type: 'flow' } },
            { code: 'delete', confirm: 'confirm.delete' },
          ],
        },
      }).map((action) => action.code),
    ).toEqual(['detail', 'test', 'delete']);
  });

  it('deduplicates table.rowActions already present at block level', () => {
    expect(
      resolveTableBlockRowActions({
        blockType: 'table',
        rowActions: [{ code: 'detail', label: 'Block Detail' }],
        table: {
          rowActions: [{ code: 'detail', label: 'Nested Detail' }, { code: 'console' }],
        },
      }),
    ).toEqual([{ code: 'detail', label: 'Block Detail' }, { code: 'console' }]);
  });
});

describe('shouldSkipListData', () => {
  it('skips dynamic list loading when the page opts in explicitly', () => {
    expect(
      shouldSkipListData({
        extension: { skipListData: true },
        blocks: [
          {
            id: 'rollout_monitor',
            blockType: 'custom',
            component: 'DecisionRolloutMonitorBlock',
          },
        ],
      }),
    ).toBe(true);
  });

  it('treats custom-only list pages as runtime block hosts', () => {
    expect(
      shouldSkipListData({
        blocks: [
          {
            id: 'rollout_monitor',
            blockType: 'custom',
            component: 'DecisionRolloutMonitorBlock',
          },
        ],
      }),
    ).toBe(true);
  });

  it('keeps normal table-backed list pages on dynamic data loading', () => {
    expect(
      shouldSkipListData({
        blocks: [
          {
            id: 'table',
            blockType: 'table',
            table: { columns: [{ field: 'name' }] },
          },
          {
            id: 'summary',
            blockType: 'custom',
            component: 'SummaryBlock',
          },
        ],
      }),
    ).toBe(false);
  });
});

describe('shouldSkipModelFieldMeta', () => {
  it('skips dynamic field metadata for custom-only host pages', () => {
    expect(
      shouldSkipModelFieldMeta({
        blocks: [
          {
            id: 'rollout_monitor',
            blockType: 'custom',
            component: 'DecisionRolloutMonitorBlock',
          },
        ],
      }),
    ).toBe(true);
  });

  it('lets API-backed DSL pages opt out of dynamic model field metadata', () => {
    expect(
      shouldSkipModelFieldMeta({
        dataSource: { type: 'api', endpoint: '/api/decision/rollouts' },
        extension: { skipFieldMeta: true },
        blocks: [
          {
            id: 'rollout_policy_table',
            blockType: 'table',
            table: { columns: [{ field: 'decisionCode' }] },
          },
        ],
      }),
    ).toBe(true);
  });

  it('keeps normal table-backed list pages on field metadata loading', () => {
    expect(
      shouldSkipModelFieldMeta({
        blocks: [
          {
            id: 'table',
            blockType: 'table',
            table: { columns: [{ field: 'name' }] },
          },
        ],
      }),
    ).toBe(false);
  });
});

describe('resolveListMiscBlocksPosition', () => {
  it('defaults misc blocks after the table', () => {
    expect(resolveListMiscBlocksPosition({ extension: {} })).toBe('afterTable');
  });

  it('allows DSL pages to place custom blocks before the table', () => {
    expect(
      resolveListMiscBlocksPosition({ extension: { miscBlocksPosition: 'beforeTable' } }),
    ).toBe('beforeTable');
  });
});

describe('resolveFieldMetaDisplayName', () => {
  const map = new Map<string, any>([
    ['crm_crq_code', { code: 'crm_crq_code', displayName: 'RFQ编号' }],
    ['crm_crq_qty', { code: 'crm_crq_qty', extension: { displayName: '预估数量' } }],
    ['crm_crq_raw', { code: 'crm_crq_raw', displayName: 'crm_crq_raw' }],
    ['crm_crq_blank', { code: 'crm_crq_blank', displayName: '   ' }],
  ]);

  it('prefers the field displayName from field-meta', () => {
    expect(resolveFieldMetaDisplayName('crm_crq_code', map)).toBe('RFQ编号');
  });

  it('falls back to extension.displayName', () => {
    expect(resolveFieldMetaDisplayName('crm_crq_qty', map)).toBe('预估数量');
  });

  it('returns undefined when displayName is missing, blank, or just the raw code', () => {
    expect(resolveFieldMetaDisplayName('crm_crq_raw', map)).toBeUndefined();
    expect(resolveFieldMetaDisplayName('crm_crq_blank', map)).toBeUndefined();
    expect(resolveFieldMetaDisplayName('unknown_field', map)).toBeUndefined();
    expect(resolveFieldMetaDisplayName('crm_crq_code', undefined)).toBeUndefined();
  });
});

describe('resolveFieldMetaDataType', () => {
  const map = new Map<string, any>([
    ['e2et_order_customer', { code: 'e2et_order_customer', dataType: 'reference' }],
    ['cover', { code: 'cover', extension: { dataType: 'image' } }],
    ['blank', { code: 'blank', dataType: '   ' }],
  ]);

  it('resolves the field dataType from field-meta', () => {
    expect(resolveFieldMetaDataType('e2et_order_customer', map)).toBe('reference');
    expect(resolveFieldMetaDataType('cover', map)).toBe('image');
  });

  it('returns undefined when field metadata has no usable dataType', () => {
    expect(resolveFieldMetaDataType('blank', map)).toBeUndefined();
    expect(resolveFieldMetaDataType('unknown', map)).toBeUndefined();
    expect(resolveFieldMetaDataType('cover', undefined)).toBeUndefined();
  });
});

describe('resolveColumnCapabilityDataType', () => {
  it('prefers model field metadata over table column fallbacks for capability gates', () => {
    const map = new Map<string, any>([
      ['e2et_order_customer', { code: 'e2et_order_customer', dataType: 'reference' }],
    ]);

    expect(
      resolveColumnCapabilityDataType(
        {
          field: 'e2et_order_customer',
          valueType: 'text',
          sorter: true,
        },
        map,
      ),
    ).toBe('reference');
  });

  it('falls back to explicit column metadata and ignores non-string sorter values', () => {
    expect(
      resolveColumnCapabilityDataType(
        {
          field: 'status',
          valueType: 'enum',
          sorter: true,
        },
        new Map(),
      ),
    ).toBe('enum');
    expect(resolveColumnCapabilityDataType({ field: 'name', sorter: true }, new Map())).toBe(
      'text',
    );
  });
});

describe('buildListFilterFieldMetadata', () => {
  it('uses model metadata for numeric, enum and reference filter controls', () => {
    const fields = buildListFilterFieldMetadata(
      [
        { field: 'amount', label: 'Amount' },
        { field: 'stage', label: 'Stage', renderType: 'tag' },
        { field: 'owner', label: 'Owner' },
      ],
      new Map([
        ['amount', { code: 'amount', dataType: 'money' }],
        ['stage', { code: 'stage', dataType: 'enum', dictCode: 'opp_stage' }],
        [
          'owner',
          {
            code: 'owner',
            dataType: 'reference',
            refTarget: {
              targetEntity: 'sys_user',
              valueField: 'pid',
              displayField: 'displayName',
            },
          },
        ],
      ]),
      (column) => String(column.label),
    );

    expect(fields).toContainEqual({
      fieldCode: 'amount',
      label: 'Amount',
      fieldType: 'money',
      dictCode: undefined,
      referenceModelCode: undefined,
      referenceValueField: 'pid',
      referenceDisplayField: undefined,
    });
    expect(fields).toContainEqual(
      expect.objectContaining({
        fieldCode: 'stage',
        fieldType: 'enum',
        dictCode: 'opp_stage',
      }),
    );
    expect(fields).toContainEqual(
      expect.objectContaining({
        fieldCode: 'owner',
        fieldType: 'reference',
        referenceModelCode: 'sys_user',
        referenceValueField: 'pid',
        referenceDisplayField: 'displayName',
      }),
    );
  });

  it('can supply localized system metadata for sort chips outside the visible table', () => {
    expect(
      buildListFilterFieldMetadata(
        [{ field: 'updated_at', label: '更新时间', valueType: 'datetime' }],
        new Map(),
        (column) => String(column.label),
      ),
    ).toContainEqual({
      fieldCode: 'updated_at',
      label: '更新时间',
      fieldType: 'datetime',
      referenceDisplayField: undefined,
      referenceModelCode: undefined,
      referenceValueField: 'pid',
      dictCode: undefined,
    });
  });
});

describe('viewFilterToQueryCondition', () => {
  it('reads persisted legacy preset ranges as two scalar query values', () => {
    expect(viewFilterToQueryCondition({
      fieldCode: 'updated_at', operator: 'between',
      value: { start: '2026-10-14', end: '2026-10-21T23:59:59' },
    })).toEqual({
      fieldName: 'updated_at', operator: 'BETWEEN',
      values: ['2026-10-14', '2026-10-21T23:59:59'],
    });
  });

  it('keeps IN and BETWEEN values as arrays for list and export requests', () => {
    const inCondition = viewFilterToQueryCondition({
      fieldCode: 'forecast_category',
      operator: 'in',
      value: ['commit', 'best_case'],
    });
    const betweenCondition = viewFilterToQueryCondition({
      fieldCode: 'close_date',
      operator: 'between',
      value: ['2026-08-01', '2026-08-31'],
    });

    expect(inCondition).toEqual({
      fieldName: 'forecast_category',
      operator: 'IN',
      values: ['commit', 'best_case'],
    });
    expect(betweenCondition).toEqual({
      fieldName: 'close_date',
      operator: 'BETWEEN',
      values: ['2026-08-01', '2026-08-31'],
    });
    expect(queryConditionToExportCondition(inCondition!)).toEqual({
      field: 'forecast_category',
      operator: 'IN',
      value: ['commit', 'best_case'],
    });
  });

  it('keeps numbers typed and wraps LIKE values only once', () => {
    expect(
      viewFilterToQueryCondition({ fieldCode: 'amount', operator: 'gte', value: 100000 }),
    ).toEqual({ fieldName: 'amount', operator: 'GTE', value: 100000 });
    expect(
      viewFilterToQueryCondition({ fieldCode: 'name', operator: 'like', value: '华东' }),
    ).toEqual({ fieldName: 'name', operator: 'LIKE', value: '%华东%' });
  });
});

describe('tabFilterToQueryCondition', () => {
  it('resolves the current user token to the actual public user identity', () => {
    expect(tabFilterToQueryCondition({ field: 'owner', operator: 'EQ', value: '$currentUser' }, 'member-1')).toEqual({ fieldName: 'owner', operator: 'EQ', value: 'member-1' });
  });
  it('preserves DSL IN arrays in the dynamic-query values property', () => {
    expect(
      tabFilterToQueryCondition({
        field: 'crm_act_type',
        operator: 'IN',
        value: ['call', 'email', 'meeting', 'note', 'visit'],
      }),
    ).toEqual({
      fieldName: 'crm_act_type',
      operator: 'IN',
      values: ['call', 'email', 'meeting', 'note', 'visit'],
    });
  });

  it('accepts fieldName and rejects an empty DSL tab filter', () => {
    expect(
      tabFilterToQueryCondition({ fieldName: 'crm_act_type', operator: 'EQ', value: 'task' }),
    ).toEqual({ fieldName: 'crm_act_type', operator: 'EQ', value: 'task' });
    expect(tabFilterToQueryCondition({ operator: 'EQ', value: 'task' })).toBeNull();
  });
});

describe('resolveSavedViewFilterExpressions', () => {
  it('restores a legacy range to chip state without mutating the persisted view', () => {
    const original = {
      fieldCode: 'updated_at', operator: 'between' as const,
      value: { start: '2026-10-14', end: '2026-10-21T23:59:59' },
    };
    expect(resolveSavedViewFilterExpressions([original], {})).toEqual([{
      ...original, value: ['2026-10-14', '2026-10-21T23:59:59'],
    }]);
    expect(original.value).toEqual({ start: '2026-10-14', end: '2026-10-21T23:59:59' });
  });

  it('resolves both supported current-user syntaxes to a public user PID', () => {
    const resolved = resolveSavedViewFilterExpressions(
      [
        {
          fieldCode: 'owner',
          operator: 'eq',
          value: null,
          isExpression: true,
          expression: '#currentUser',
        },
        {
          fieldCode: 'reviewer',
          operator: 'eq',
          value: null,
          isExpression: true,
          expression: '${system.currentUser}',
        },
      ],
      { currentUserPid: ' 01K2USERPID ' },
    );

    expect(resolved.map((filter) => filter.value)).toEqual(['01K2USERPID', '01K2USERPID']);
    expect(resolved.every((filter) => filter.isExpression)).toBe(true);
  });

  it('drops stale values for unsupported expressions and preserves static filters', () => {
    const staticFilter = { fieldCode: 'stage', operator: 'eq' as const, value: 'closed_won' };
    const resolved = resolveSavedViewFilterExpressions(
      [
        staticFilter,
        {
          fieldCode: 'owner',
          operator: 'eq',
          value: 'stale-user',
          isExpression: true,
          expression: '#unsupported',
        },
      ],
      { currentUserPid: '01K2USERPID' },
    );

    expect(resolved[0]).toBe(staticFilter);
    expect(resolved[1].value).toBeUndefined();
    expect(viewFilterToQueryCondition(resolved[1])).toBeNull();
  });

  it('resolves the department-owner expression to an authenticated backend resolver', () => {
    const resolved = resolveSavedViewFilterExpressions(
      [
        {
          fieldCode: 'owner',
          operator: 'in',
          value: null,
          isExpression: true,
          expression: '#currentDepartmentOwners',
        },
      ],
      { currentUserPid: '01K2USERPID' },
    );

    expect(resolved[0].value).toEqual({
      $currentDepartmentOwnerPids: { includeSubDepartments: true },
    });
    expect(viewFilterToQueryCondition(resolved[0])).toEqual({
      fieldName: 'owner',
      operator: 'IN',
      values: [{ $currentDepartmentOwnerPids: { includeSubDepartments: true } }],
    });
  });

  it('resolves collaborative records through the authenticated backend without exposing PIDs', () => {
    const resolved = resolveSavedViewFilterExpressions(
      [
        {
          fieldCode: 'pid',
          operator: 'in',
          value: null,
          isExpression: true,
          expression: '#currentSharedRecords',
        },
      ],
      { currentUserPid: '01K2USERPID' },
    );

    expect(resolved[0].value).toEqual({
      $currentSharedRecordPids: { action: 'read' },
    });
    expect(viewFilterToQueryCondition(resolved[0])).toEqual({
      fieldName: 'pid',
      operator: 'IN',
      values: [{ $currentSharedRecordPids: { action: 'read' } }],
    });
  });
});

describe('resolveUrlStateSyncAction', () => {
  it('marks a restored local sort before the URL effect can reapply stale search params', () => {
    const pending = { current: undefined as string | null | undefined };
    const restored = applyLocalSortUpdate(
      [],
      [{ fieldCode: 'updated_at', direction: 'desc', priority: 0 }],
      pending,
    );

    expect(restored).toEqual([{ fieldCode: 'updated_at', direction: 'desc', priority: 0 }]);
    expect(pending.current).toBe('updated_at:desc');
    expect(resolveUrlStateSyncAction(pending.current, null)).toBe('wait-for-local');
    expect(resolveUrlStateSyncAction(pending.current, 'updated_at:desc')).toBe('ack-local');
  });

  it('does not let a stale URL write clobber newer local list state', () => {
    expect(resolveUrlStateSyncAction('new-filter-state', 'older-filter-state')).toBe(
      'wait-for-local',
    );
    expect(resolveUrlStateSyncAction('new-filter-state', 'new-filter-state')).toBe('ack-local');
    expect(resolveUrlStateSyncAction(undefined, 'browser-history-state')).toBe('apply-url');
  });

  it('keeps a restored default sort until React Router acknowledges the local URL write', () => {
    const restoredSort = 'updated_at:desc';

    expect(resolveUrlStateSyncAction(restoredSort, null)).toBe('wait-for-local');
    expect(resolveUrlStateSyncAction(restoredSort, restoredSort)).toBe('ack-local');
    expect(resolveUrlStateSyncAction(undefined, restoredSort)).toBe('apply-url');
  });

  it('acknowledges clearing a sort without reapplying the stale sorted URL', () => {
    expect(resolveUrlStateSyncAction(null, 'updated_at:desc')).toBe('wait-for-local');
    expect(resolveUrlStateSyncAction(null, null)).toBe('ack-local');
  });
});

describe('buildViewManageFieldOptions', () => {
  it('includes model fields that are not visible table columns for advanced view capability gates', () => {
    const fields = buildViewManageFieldOptions(
      [
        {
          field: 'sc_name',
          label: 'Name',
          valueType: 'text',
        },
      ],
      new Map([
        ['sc_name', { code: 'sc_name', displayName: '名称', dataType: 'string' }],
        [
          'sc_attachment_file',
          { code: 'sc_attachment_file', displayName: '附件文件', dataType: 'file' },
        ],
      ]),
    );

    expect(fields).toContainEqual({
      code: 'sc_attachment_file',
      name: '附件文件',
      dataType: 'file',
    });
    expect(fields).toContainEqual({
      code: 'sc_name',
      name: 'Name',
      dataType: 'string',
    });
  });

  it('falls back to visible table columns when model field metadata is unavailable', () => {
    expect(
      buildViewManageFieldOptions(
        [
          {
            field: 'e2et_order_customer',
            label: 'Customer',
            valueType: 'text',
          },
        ],
        undefined,
      ),
    ).toEqual([
      {
        code: 'e2et_order_customer',
        name: 'Customer',
        dataType: 'text',
      },
    ]);
  });
});

describe('reference filter chip labels', () => {
  const config = {
    field: 'warehouse_id',
    modelCode: 'inv_warehouse',
    valueField: 'pid',
    displayField: 'inv_warehouse_name',
    displayKey: 'warehouse_id_display',
  };
  const filter = {
    fieldCode: 'warehouse_id',
    operator: 'eq' as const,
    value: 'warehouse-public-pid',
  };
  it('resolves the persisted filter PID to its current business name', () => {
    const key = buildListReferenceDisplayCacheKey(config);
    expect(
      resolveListReferenceFilterLabel(
        filter,
        [config],
        { [key]: { 'warehouse-public-pid': 'GB-电商仓' } },
        '未知',
      ),
    ).toBe('GB-电商仓');
    expect(filter.value).toBe('warehouse-public-pid');
  });
  it('never exposes a raw reference PID while the label is unresolved', () => {
    expect(resolveListReferenceFilterLabel(filter, [config], {}, '未知')).toBe('未知');
    expect(
      resolveListReferenceFilterLabel({ ...filter, fieldCode: 'notes' }, [config], {}, '未知'),
    ).toBeUndefined();
  });
  it('requests labels for restored chips even when the filtered list is empty', () => {
    expect(collectListReferenceValues(config, [], [filter], {})).toEqual(['warehouse-public-pid']);
  });
  it('deduplicates row and multiselect references and reuses cached labels', () => {
    const values = collectListReferenceValues(
      config,
      [{ warehouse_id: 'a' }],
      [{ ...filter, value: ['a', 'b', 'c'] }],
      { b: '主仓' },
    );
    expect(values).toEqual(['a', 'c']);
  });
});

describe('list query settlement', () => {
  const empty = { activeSorts: [], chipFilters: [] };
  const filtered = {
    activeSorts: [],
    chipFilters: [{ fieldCode: 'warehouse', operator: 'eq' as const, value: 'warehouse-one' }],
  };

  it('stays unsettled while a new filter is waiting for the debounce', () => {
    expect(isListQuerySettled(filtered, empty, empty)).toBe(false);
  });

  it('stays unsettled after debounce delivery until the new request is scheduled', () => {
    expect(isListQuerySettled(filtered, filtered, empty)).toBe(false);
  });

  it('settles only the query that was actually scheduled', () => {
    expect(isListQuerySettled(filtered, filtered, filtered)).toBe(true);
    expect(isListQuerySettled(empty, empty, undefined)).toBe(false);
  });

  it('recognizes an explicitly loaded view without duplicating its request', () => {
    expect(areListSortFilterQueriesEqual(structuredClone(filtered), filtered)).toBe(true);
    expect(areListSortFilterQueriesEqual(empty, filtered)).toBe(false);
    expect(
      areListSortFilterQueriesEqual(
        {
          ...empty,
          activeSorts: [{ fieldCode: 'qty', direction: 'asc', priority: 0 }],
        },
        empty,
      ),
    ).toBe(false);
  });
});

describe('collectListSchemaFieldNames', () => {
  const schema = {
    blocks: [
      { blockType: 'form-buttons' },
      {
        blockType: 'table',
        table: {
          columns: [
            { field: 'fin_cfw_forecast_code' },
            { field: 'fin_cfw_week_start' },
            { field: 'actions', isActionColumn: true },
          ],
          searchFields: ['fin_cfw_forecast_code', 'fin_cfw_week_start'],
        },
      },
      {
        blockType: 'filters',
        fields: [{ field: 'fin_cfw_currency' }],
      },
    ],
  };

  it('collects table columns (excluding action columns), search fields and filter fields', () => {
    expect(collectListSchemaFieldNames(schema)).toEqual([
      'fin_cfw_forecast_code',
      'fin_cfw_week_start',
      'fin_cfw_currency',
    ]);
  });

  it('returns empty for schemas without blocks', () => {
    expect(collectListSchemaFieldNames({})).toEqual([]);
    expect(collectListSchemaFieldNames(undefined)).toEqual([]);
  });
});

describe('collectListBareParamFilters', () => {
  const fields = ['fin_cfw_week_start', 'fin_cfw_currency', 'keyword'];

  it('promotes drill-down bare params that match a declared field', () => {
    expect(
      collectListBareParamFilters(
        new URLSearchParams('fin_cfw_week_start=2026-01-05&fin_cfw_currency=CNY'),
        fields,
      ),
    ).toEqual({ fin_cfw_week_start: '2026-01-05', fin_cfw_currency: 'CNY' });
  });

  it('ignores bare params that are not declared page fields', () => {
    expect(
      collectListBareParamFilters(new URLSearchParams('utm_source=mail&other=1'), fields),
    ).toEqual({});
  });

  it('ignores reserved runtime params even when declared as fields', () => {
    expect(
      collectListBareParamFilters(
        new URLSearchParams(
          'keyword=abc&view=x&tab=all&pageNum=2&pageSize=50&sort=a%3Adesc&filters=zzz&preset=created_today&locale=en-US',
        ),
        fields,
      ),
    ).toEqual({});
  });

  it('leaves filter_* params to the existing path and skips empty values', () => {
    expect(
      collectListBareParamFilters(
        new URLSearchParams('filter_fin_cfw_week_start=2026-01-05&fin_cfw_week_start='),
        fields,
      ),
    ).toEqual({});
  });

  it('returns nothing when the schema declares no fields', () => {
    expect(
      collectListBareParamFilters(new URLSearchParams('fin_cfw_week_start=2026-01-05'), []),
    ).toEqual({});
  });
});

describe('resolveUserFilterCondition', () => {
  const smartInputFields = [
    { field: 'fin_cfw_week_start', component: 'SmartInput', props: {} },
    { field: 'fin_cfw_forecast_code', component: 'SmartInput', props: {} },
  ] as any;
  const modelFieldMap = new Map<string, any>([
    ['fin_cfw_week_start', { code: 'fin_cfw_week_start', dataType: 'date' }],
    ['fin_cfw_forecast_code', { code: 'fin_cfw_forecast_code', dataType: 'string' }],
  ]);

  it('typed date fields use EQ without LIKE wrapping even as SmartInput search fields', () => {
    expect(
      resolveUserFilterCondition(
        'fin_cfw_week_start',
        '2026-11-16',
        smartInputFields,
        modelFieldMap,
      ),
    ).toEqual([{ fieldName: 'fin_cfw_week_start', operator: 'EQ', value: '2026-11-16' }]);
  });

  it('keeps the legacy LIKE heuristic when the model metadata is unavailable', () => {
    expect(
      resolveUserFilterCondition('fin_cfw_week_start', '2026-11-16', smartInputFields, new Map()),
    ).toEqual([{ fieldName: 'fin_cfw_week_start', operator: 'LIKE', value: '%2026-11-16%' }]);
  });

  it('keeps the legacy LIKE heuristic for text search fields', () => {
    expect(
      resolveUserFilterCondition(
        'fin_cfw_forecast_code',
        'FC-2026',
        smartInputFields,
        modelFieldMap,
      ),
    ).toEqual([{ fieldName: 'fin_cfw_forecast_code', operator: 'LIKE', value: '%FC-2026%' }]);
  });

  it('keeps EQ for keys unknown to both filter block and model metadata', () => {
    expect(resolveUserFilterCondition('other_field', 'x', smartInputFields, new Map())).toEqual([
      { fieldName: 'other_field', operator: 'EQ', value: 'x' },
    ]);
  });

  it('an explicit field operator wins even for typed fields', () => {
    const fields = [
      { field: 'fin_cfw_week_start', component: 'SmartInput', props: { operator: 'gte' } },
    ] as any;
    expect(
      resolveUserFilterCondition('fin_cfw_week_start', '2026-11-16', fields, modelFieldMap),
    ).toEqual([{ fieldName: 'fin_cfw_week_start', operator: 'GTE', value: '2026-11-16' }]);
  });

  it('date range objects still expand to the gte/lte pair', () => {
    expect(
      resolveUserFilterCondition(
        'fin_cfw_week_start',
        { start: '2026-11-16', end: '2026-11-30' },
        smartInputFields,
        modelFieldMap,
      ),
    ).toEqual([
      { fieldName: 'fin_cfw_week_start', operator: 'gte', value: '2026-11-16' },
      { fieldName: 'fin_cfw_week_start', operator: 'lte', value: '2026-11-30' },
    ]);
  });

  it('blank values produce no condition', () => {
    expect(
      resolveUserFilterCondition('fin_cfw_week_start', '', smartInputFields, modelFieldMap),
    ).toEqual([]);
    expect(
      resolveUserFilterCondition('fin_cfw_week_start', null, smartInputFields, modelFieldMap),
    ).toEqual([]);
  });
});


describe('useListKeywordSearch submitted filter contract', () => {
  it('keeps applied filters through debounce and Enter without applying pending form edits', () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn();
      const form = { s2p_se_status: 'draft' };
      const { result, unmount } = renderHook(() =>
        useListKeywordSearch(load, true, 20, {}),
      );
      act(() => result.current.rememberSubmittedFilters(form));
      form.s2p_se_status = 'bidding'; // Edited form has not been submitted.
      const submitted=result.current.getSubmittedFilters();
      expect(submitted).toEqual({s2p_se_status:'draft'});
      submitted.s2p_se_status='mutated copy';
      expect(result.current.getSubmittedFilters()).toEqual({s2p_se_status:'draft'});
      act(() => result.current.debouncedSearch());
      act(() => vi.advanceTimersByTime(299));
      expect(load).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(load).toHaveBeenLastCalledWith({ page: 0, size: 20, filters: { s2p_se_status: 'draft' } });
      act(() => result.current.debouncedSearch());
      act(() => result.current.commitSearch());
      expect(load).toHaveBeenCalledTimes(2);
      expect(load).toHaveBeenLastCalledWith({ page: 0, size: 20, filters: { s2p_se_status: 'draft' } });
      act(() => vi.advanceTimersByTime(300));
      expect(load).toHaveBeenCalledTimes(2);
      act(() => result.current.debouncedSearch());
      act(() => result.current.rememberSubmittedFilters(form));
      act(() => vi.advanceTimersByTime(300));
      expect(load).toHaveBeenCalledTimes(2);
      // Explicit filter-search commits the edited form.
      act(() => result.current.rememberSubmittedFilters(form));
      act(() => result.current.commitSearch());
      expect(load).toHaveBeenLastCalledWith({ page: 0, size: 20, filters: { s2p_se_status: 'bidding' } });
      // Explicit reset uses {}, rather than falling back to the previous query.
      act(() => result.current.rememberSubmittedFilters({}));
      act(() => result.current.commitSearch());
      expect(load).toHaveBeenLastCalledWith({ page: 0, size: 20, filters: {} });
      unmount();
    } finally { vi.useRealTimers(); }
  });

  it('Enter retains the submitted query even before a pending debounce fires', () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn();
      const { result, unmount } = renderHook(() => useListKeywordSearch(load, true, 20, {}));
      act(() => result.current.rememberSubmittedFilters({ s2p_se_status: 'draft' }));
      act(() => result.current.debouncedSearch());
      act(() => result.current.commitSearch());
      expect(load).toHaveBeenCalledExactlyOnceWith({ page: 0, size: 20, filters: { s2p_se_status: 'draft' } });
      act(() => vi.advanceTimersByTime(300));
      expect(load).toHaveBeenCalledTimes(1);
      unmount();
    } finally { vi.useRealTimers(); }
  });

  it('preserves initial URL filters, latest page size and enabled state in the real scheduling hook', () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn();
      const { result, rerender, unmount } = renderHook(
        ({ enabled, size }: { enabled: boolean; size: number }) => useListKeywordSearch(load, enabled, size, { source: 'selected' }),
        { initialProps: { enabled: false, size: 20 } },
      );
      act(() => result.current.commitSearch());
      expect(load).not.toHaveBeenCalled();
      rerender({ enabled: true, size: 50 });
      act(() => result.current.debouncedSearch());
      act(() => vi.advanceTimersByTime(300));
      expect(load).toHaveBeenLastCalledWith({ page: 0, size: 50, filters: { source: 'selected' } });
      unmount();
    } finally { vi.useRealTimers(); }
  });
});


describe('useListApiReadRetry transport request identity', () => {
  const failed = { code: '35000', message: 'Rejected', data: null };
  const success = { code: '0', data: { records: [], total: 0 } };
  const request = {
    endpoint: '/api/ext/qoe/procurement/tasks', method: 'get' as const,
    queryParams: { page: 2, size: 50, sortField: 'updated_at', sortOrder: 'desc', keyword: 'RFQ-exact', s2p_se_status: 'draft' },
  };

  it('replays the exact failed query instead of pending form, keyword, sort or page changes', async () => {
    const { result } = renderHook(() => useListApiReadRetry());
    const original = structuredClone(request);
    const fetch = vi.fn().mockResolvedValueOnce(failed).mockResolvedValueOnce(success);
    await act(async () => { await result.current.read(original, () => true, fetch); });
    original.queryParams.s2p_se_status = 'bidding';
    original.queryParams.keyword = 'pending-keyword';
    original.queryParams.page = 0;
    original.queryParams.size = 20;
    original.queryParams.sortOrder = 'asc';
    const retry = result.current.getFailedRequest();
    expect(retry).toEqual(request);
    expect(Object.keys(retry!)).toEqual(['endpoint', 'method', 'queryParams']);
    await act(async () => { await result.current.read(retry!, () => true, fetch); });
    expect(fetch).toHaveBeenNthCalledWith(2, request);
    expect(result.current.getFailedRequest()).toBeNull();
  });

  it('seals thrown transport failures and cannot let an older failure replace newer success', async () => {
    const { result } = renderHook(() => useListApiReadRetry());
    const rejection = new Error('network');
    const throws = vi.fn().mockRejectedValue(rejection);
    await act(async () => { await expect(result.current.read(request, () => true, throws)).rejects.toBe(rejection); });
    expect(result.current.getFailedRequest()).toEqual(request);
    let rejectOld!: (reason: Error) => void;
    let latest = 1;
    const old = result.current.read(request, () => latest === 1, () => new Promise((_, reject) => { rejectOld = reject; }));
    const observedOld = old.catch((error: unknown) => error);
    latest = 2;
    const newer = { ...request, queryParams: { ...request.queryParams, keyword: 'newer' } };
    await act(async () => { await result.current.read(newer, () => latest === 2, vi.fn().mockResolvedValue(success)); });
    await act(async () => { rejectOld(rejection); await observedOld; });
    expect(result.current.getFailedRequest()).toBeNull();
  });

  it('keeps newer failed identity when older result failure resolves late, and clears for explicit new queries', async () => {
    const { result } = renderHook(() => useListApiReadRetry());
    let resolveOld!: (value: typeof failed) => void;
    let latest = 1;
    const old = result.current.read(request, () => latest === 1, () => new Promise<typeof failed>(resolve => { resolveOld = resolve; }));
    latest = 2;
    const newer = { ...request, queryParams: { ...request.queryParams, s2p_se_status: 'bidding' } };
    await act(async () => { await result.current.read(newer, () => latest === 2, vi.fn().mockResolvedValue(failed)); });
    await act(async () => { resolveOld(failed); await old; });
    expect(result.current.getFailedRequest()).toEqual(newer);
    act(() => result.current.clearFailure());
    expect(result.current.getFailedRequest()).toBeNull();
  });
});


describe('DateRange filter component wire values', () => {
  const fields = [{ field: 'order_date', component: 'DateRange' }];
  it('expands the actual serialized DateRange component value into date bounds', () => {
    expect(resolveUserFilterCondition('order_date', JSON.stringify({ start: '2026-04-01', end: '2026-04-30' }), fields)).toEqual([
      { fieldName: 'order_date', operator: 'gte', value: '2026-04-01' },
      { fieldName: 'order_date', operator: 'lte', value: '2026-04-30' },
    ]);
  });
  it('does not submit an empty serialized DateRange as an equality filter', () => {
    expect(resolveUserFilterCondition('order_date', JSON.stringify({ start: '', end: '' }), fields)).toEqual([]);
  });
  it('keeps range-shaped JSON literal in an ordinary text field', () => {
    const literal = JSON.stringify({ start: 'a', end: 'z' });
    expect(resolveUserFilterCondition('note', literal, [{ field: 'note', component: 'SmartInput' }])).toEqual([
      { fieldName: 'note', operator: 'LIKE', value: `%${literal}%` },
    ]);
  });
});
