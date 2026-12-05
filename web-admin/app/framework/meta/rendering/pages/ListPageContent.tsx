import type { PageContentProps } from '@auraboot/runtime-kernel';
import { useState } from 'react';
import { AsyncTaskModalProvider } from '~/framework/meta/rendering/components/AsyncTaskModalContext';
import { ReferenceCreateDialog } from '~/framework/meta/runtime/reference-create/ReferenceCreateDialog';
import { getLocalizedText } from '~/utils/i18n';
import type { ButtonConfig } from '~/framework/meta/schemas/types';
import { renderListPage } from './list/ListPageLayout';
import { useListBulkActions } from './list/useListBulkActions';
import { useListColumns } from './list/useListColumns';
import { useListDataLoader } from './list/useListDataLoader';
import { useListExport } from './list/useListExport';
import { useListMemberInvite } from './list/useListMemberInvite';
import { useListMetadata } from './list/useListMetadata';
import { useListPageRuntime } from './list/useListPageRuntime';
import { useListSelectionBinding } from './list/useListSelectionBinding';
import { useListStatusPolling } from './list/useListStatusPolling';
import { useListPageState } from './list/useListPageState';
import { useListQueryActions } from './list/useListQueryActions';
import { useListQuickFilters } from './list/useListQuickFilters';
import { useListSavedViewState } from './list/useListSavedViewState';
import { useListViewPersistence } from './list/useListViewPersistence';
import { useListWorkspaceTabs } from './list/useListWorkspaceTabs';

export {
  buildListColumnSettingsDefinitions,
  buildListFilterFieldMetadata,
  buildViewManageFieldOptions,
  getListFieldValueWithAlias,
  getSystemFieldI18nKey,
  renderComponentToValueType,
  resolveColumnCapabilityDataType,
  resolveFieldMetaDataType,
  resolveFieldMetaDisplayName,
  resolveFieldMetaRenderComponent,
  type ListFilterFieldMetadata,
  type ViewManageFieldOption,
} from './list/listFieldMetadata';
export {
  collectListBareParamFilters,
  collectListSchemaFieldNames,
  queryConditionToExportCondition,
  resolveSavedViewFilterExpressions,
  resolveUserFilterCondition,
  tabFilterToQueryCondition,
  viewConfigFiltersToRuntimeFilters,
  viewFilterToQueryCondition,
  type ListQueryFilterCondition,
  type SavedViewFilterExpressionContext,
} from './list/listFilterConditions';
export {
  applyLocalSortUpdate,
  beginLatestListRequest,
  useListApiReadRetry,
  useListKeywordSearch,
  useRestoreSavedViewFromUrl,
  useSerializedSearchParamsUpdater,
} from './list/listPageStateUtils';
export {
  buildListReferenceDisplayCacheKey,
  collectListReferenceDisplayConfigs,
  collectListReferenceValues,
  resolveListReferenceFilterLabel,
  resolveListSystemReferenceDisplayConfig,
  shouldResolveListSystemReferenceValue,
  type ListReferenceDisplayConfig,
} from './list/listReferenceDisplay';
export {
  buildBulkFieldCommandPayload,
  buildToolbarConditionContext,
  collectListMiscBlocks,
  resolveInitialListTabKey,
  resolveListMiscBlocksPosition,
  resolveTableBlockRowActions,
  shouldSkipListData,
  shouldSkipModelFieldMeta,
  type ListMiscBlocksPosition,
} from './list/listSchemaPolicy';
export {
  areListSortFilterQueriesEqual,
  findPersonalPresetSavedView,
  isListQuerySettled,
  pruneNoopViewConfigPatch,
  resolveListSavedViewPageKey,
  resolveUrlStateSyncAction,
} from './list/listViewConfig';

/**
 * Keep controllers in the original hook order. The three deferred getters retain
 * forward lexical references from this render: callbacks can read values declared
 * later without evaluating them during render or switching to a newer render.
 */
function ListPageContentInner(props: PageContentProps) {
  const state = useListPageState(props, {
    get loadData() {
      return dataLoader.loadData;
    },
  });
  const pageRuntime = useListPageRuntime({ ...state });
  useListSelectionBinding({ ...state, runtime: pageRuntime.runtime });
  const savedViews = useListSavedViewState({ ...pageRuntime, ...state });
  const metadata = useListMetadata(
    { ...pageRuntime, ...state, ...savedViews },
    {
      get filterBlock() {
        return columns.filterBlock;
      },
    },
  );
  const dataLoader = useListDataLoader(
    { ...pageRuntime, ...state, ...metadata, ...savedViews },
    { get filterBlock() { return columns.filterBlock; } },
  );
  useListStatusPolling({ ...state, loadDataRef: pageRuntime.loadDataRef });
  const queryActions = useListQueryActions(
    { ...pageRuntime, ...state, ...dataLoader, ...metadata, ...savedViews },
    {
      get autoSave() {
        return viewPersistence.autoSave;
      },
    },
  );
  const bulkActions = useListBulkActions({
    ...pageRuntime,
    ...dataLoader,
    ...state,
    ...queryActions,
  });
  const columns = useListColumns({ ...state, ...metadata, ...pageRuntime, ...savedViews });
  const viewPersistence = useListViewPersistence({
    ...savedViews,
    ...state,
    ...pageRuntime,
    ...columns,
    ...metadata,
    ...dataLoader,
  });
  const exportActions = useListExport({
    ...queryActions,
    ...state,
    ...columns,
    ...metadata,
    ...pageRuntime,
    ...savedViews,
    ...viewPersistence,
  });
  const quickFilters = useListQuickFilters({
    ...state,
    ...pageRuntime,
    ...dataLoader,
    ...savedViews,
    ...metadata,
    ...viewPersistence,
  });
  const memberInvite = useListMemberInvite({ ...pageRuntime, ...state });
  const workspaceTabs = useListWorkspaceTabs({ ...columns, ...state, ...metadata, t: pageRuntime.t, locale: pageRuntime.locale });
  const [createOpen, setCreateOpen] = useState<string | null>(null);
  const configuredCreate = state.schema?.extension?.listCreateDialog;
  const create = configuredCreate && typeof configuredCreate.pageKey === 'string' &&
    typeof configuredCreate.command === 'string' && typeof configuredCreate.buttonCode === 'string'
    ? configuredCreate : null;
  const createAction = columns.actionBlock?.buttons?.find((button: ButtonConfig) => button.code === create?.buttonCode);
  const createKey = create ? `${state.schema?.pageKey}:${create.command}` : null;
  const mayCreate = Boolean(createAction && queryActions.canUseButton(createAction));
  const list = renderListPage({
    ...state,
    ...pageRuntime,
    ...savedViews,
    ...metadata,
    ...dataLoader,
    ...queryActions,
    ...bulkActions,
    ...columns,
    ...viewPersistence,
    ...exportActions,
    ...quickFilters,
    ...memberInvite,
    ...workspaceTabs,
    handleAction: async (button, record) => {
      if (create && button.code === create.buttonCode && !record) {
        if (mayCreate) setCreateOpen(createKey);
        return;
      }
      await queryActions.handleAction(button, record);
    },
  });
  if (!create || !createAction || !mayCreate || !pageRuntime.modelCode) return list;
  return <>
    {list}
    <ReferenceCreateDialog
      open={createOpen !== null && createOpen === createKey}
      targetModel={pageRuntime.modelCode}
      createPageKey={create.pageKey}
      createCommand={create.command}
      dialogTitle={queryActions.resolveButtonLabel(createAction)}
      dialogDescription={create.description ? getLocalizedText(create.description, pageRuntime.locale) : undefined}
      dialogClassName="sm:max-w-2xl"
      executeCommand={queryActions.executeCommand}
      onCreated={() => { void dataLoader.loadData(); }}
      onClose={() => setCreateOpen(null)}
    />
  </>;
}

/** Page-level async-task context is shared by every action handler. */
export function ListPageContent(props: PageContentProps) {
  // Generic DSL list pages honor a schema-declared reload channel so page-level
  // custom blocks can request a data refresh without a host page behind them.
  // Host pages pass richer listExtensions explicitly; a schema extension must
  // not require a host to be useful (the reload listener already exists in
  // useListQueryActions — only this plumbing was missing).
  const schemaReloadEventName = props.schema.extension?.reloadEventName;
  const listExtensions =
    props.listExtensions ??
    (schemaReloadEventName ? { reloadEventName: schemaReloadEventName } : undefined);
  return (
    <AsyncTaskModalProvider>
      <ListPageContentInner {...props} listExtensions={listExtensions} />
    </AsyncTaskModalProvider>
  );
}
