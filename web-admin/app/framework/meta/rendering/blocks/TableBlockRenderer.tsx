import { BlockRenderer } from '@auraboot/runtime-kernel';
import { resolveRowActionModel } from './rowActionModel';
import { hasButtonPermissions } from '~/framework/meta/utils/buttonPermissions';
import { WorkspaceCell } from '~/framework/meta/runtime/renderers/WorkspaceCells';
import { Pagination } from '~/ui/Pagination';
import { readServerTablePage, ServerTablePageError, type ServerTablePage } from './serverTablePage';
import { internalRequest } from '~/shared/services/http-client/internal-api';
import { dictionaryData } from '~/shared/services/dict-adapter';
/**
 * TableBlockRenderer - 表格块渲染器
 * 支持新的列配置特性: valueType, render, ellipsis 等
 * 支持字典字段自动翻译显示
 */

import React, { useEffect, useRef, useState } from 'react';
import { twMerge } from 'tailwind-merge';
import { useNavigate } from 'react-router';
import type {
  BlockConfig,
  ColumnConfig,
  ButtonConfig,
  TreeConfig,
} from '~/framework/meta/schemas/types';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import { cellRendererRegistry } from '~/framework/meta/runtime/renderers/CellRendererRegistry';
import { sanitizeHtml } from '~/framework/meta/utils/sanitizeHtml';
import { useTreeData } from '~/framework/meta/hooks/useTreeData';
import { useActionHandler } from '~/framework/meta/hooks/useActionHandler';
import { resolveDictionaryTone, StatusDot } from '~/framework/meta/runtime/renderers/statusTone';
import { useAuth } from '~/contexts/AuthContext';
import {
  executeSimpleWorkbenchAction,
  readDataSourceRows,
  readDataSourceState,
  useDataSourceSubscription,
  useRuntimeStateSubscription,
  writeRuntimeState,
} from './workbenchBlockUtils';
import { InlineEditCell } from '~/framework/meta/rendering/components/InlineEditCell';
import { useMediaQuery } from '~/framework/meta/rendering/components/ResponsiveBlockLayout';
import { getLegacyCompatibleRecordPid } from '~/framework/meta/utils/publicRecordId';
import { RowActionButtons } from '~/framework/meta/rendering/pages/list/RowActionButtons';
import { useTimezone } from '~/contexts/TimezoneContext';
import { useTableBlockPagination } from './useTableBlockPagination';
import { ToolbarBlockRenderer } from './ToolbarBlockRenderer';

export interface TableBlockRendererProps {
  block: BlockConfig;
  runtime: SchemaRuntime;
}

// 字典数据项类型
type DictItem = Pick<import('~/types/dict').DictItemData, 'value' | 'label' | 'extension'>;

interface GroupedSelectionItem {
  row: any;
  dataIndex: number;
}

interface GroupedSelectionGroup {
  key: string;
  hasExplicitKey: boolean;
  items: GroupedSelectionItem[];
}

type StatusPillTone = 'gray' | 'blue' | 'amber' | 'green' | 'red';

const FILE_PID_URL_PATTERN = /^\/?([0-9A-HJKMNP-TV-Z]{26})(?:\.[A-Za-z0-9]+)?$/;

// Opt-in status pill (renderType:'status-pill'). Dict-coded status renders as a
// color dot + text by default (§50); the pill is the deliberate emphasis case.
const STATUS_PILL_CLASS: Record<StatusPillTone, string> = {
  gray: 'border-status-gray bg-status-gray-bg text-status-gray',
  blue: 'border-status-blue bg-status-blue-bg text-status-blue',
  amber: 'border-status-amber bg-status-amber-bg text-status-amber',
  green: 'border-status-green bg-status-green-bg text-status-green',
  red: 'border-status-red bg-status-red-bg text-status-red',
};

function renderStatusPill(tone: StatusPillTone, label: React.ReactNode): React.ReactNode {
  return (
    <span
      data-testid="table-status-pill"
      className={`rounded-pill inline-flex max-w-full items-center border px-3 py-1 text-sm leading-5 font-semibold ${STATUS_PILL_CLASS[tone]}`}
    >
      <span className="truncate">{label}</span>
    </span>
  );
}

function renderConfig(column: ColumnConfig): Record<string, any> {
  return column.render && typeof column.render === 'object' && !Array.isArray(column.render)
    ? (column.render as Record<string, any>)
    : {};
}

function firstNonBlank(source: Record<string, any>, fields: string[]): unknown {
  for (const field of fields) {
    const value = source[field];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return undefined;
}

function comparableCellValue(row: any, field: string): string {
  const value = row?.[`${field}_display`] ?? row?.[field];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'object') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function domSafeValue(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-');
}

function resolveLinkHref(column: ColumnConfig, row: any, value: unknown): string | undefined {
  const config = renderConfig(column);
  const url = value === undefined || value === null ? '' : String(value).trim();
  const derivedFileIdField = column.field.endsWith('_url')
    ? `${column.field.slice(0, -4)}_file_id`
    : '';
  const fileId = firstNonBlank(
    row || {},
    [
      String(config.fileIdField || ''),
      derivedFileIdField,
      'fileId',
      'file_id',
      'qo_qd_file_id',
    ].filter(Boolean),
  );
  if (fileId && (!url || FILE_PID_URL_PATTERN.test(url))) {
    return `/api/file/download/${encodeURIComponent(String(fileId))}`;
  }
  return url || (fileId ? `/api/file/download/${encodeURIComponent(String(fileId))}` : undefined);
}

function renderLinkCell(
  column: ColumnConfig,
  row: any,
  value: unknown,
  locale: string,
  t: (key: string) => string,
): React.ReactNode {
  const href = resolveLinkHref(column, row, value);
  if (!href) return <span className="text-text-3">-</span>;
  const config = renderConfig(column);
  const label = config.text
    ? getLocalizedText(config.text, locale, t)
    : value === undefined || value === null || value === ''
      ? 'Download'
      : String(value);
  const target = config.target || (href.startsWith('http') ? '_blank' : undefined);
  return (
    <a
      href={href}
      target={target}
      rel={target === '_blank' ? 'noreferrer' : undefined}
      onClick={(event) => event.stopPropagation()}
      className="text-accent decoration-border hover:text-accent-hover font-medium underline underline-offset-2"
    >
      {label}
    </a>
  );
}

const TableBlockBodyRenderer: React.FC<TableBlockRendererProps> = ({ block, runtime }) => {
  const context = runtime.getContext();
  const locale = context.locale || 'zh-CN';
  const t = context.t || ((key: string) => key);
  const { timezone, formats: dateTimeFormats } = useTimezone();

  useRuntimeStateSubscription(runtime);
  const evaluator = runtime.getEvaluator();
  const dataSourceManager = runtime.getDataSourceManager();

  // 路由 / 鉴权上下文 — useActionHandler hook 要求
  const navigate = useNavigate();
  const { token, hasPermission } = useAuth();
  const tableName = resolveRowActionModel(block, runtime);

  const { handleAction: dispatchAction } = useActionHandler({
    runtime,
    navigate,
    tableName,
    context: {},
    dataSourceManager,
    locale,
    t,
    token: token || undefined,
  });

  const declaredColumns: ColumnConfig[] = Array.isArray(block.columns)
    ? (block.columns as ColumnConfig[])
    : block.table?.columns || [];
  const preferences = block.props?.columnPreferences;
  const hidden = preferences?.bind && runtime.getContext().state?.[preferences.bind];
  const hiddenFields = new Set<string>(
    Array.isArray(hidden) && Array.isArray(preferences?.fields)
      ? hidden.filter(field => preferences.fields.includes(field))
      : [],
  );
  const columns = hiddenFields.size
    ? declaredColumns.filter(column => !hiddenFields.has(column.field))
    : declaredColumns;
  const rowActions: ButtonConfig[] = Array.isArray(block.rowActions)
    ? (block.rowActions as ButtonConfig[])
    : [];
  const actionAnchor = block.rowActionsAfter
    ? columns.findIndex((column) => column.field === block.rowActionsAfter)
    : -1;
  function withRowActions(cells: React.ReactElement[], actions: React.ReactElement) {
    if (rowActions.length > 0) {
      cells.splice(actionAnchor < 0 ? cells.length : actionAnchor + 1, 0, actions);
    }
    return cells;
  }
  const mobileCardConfig = ((block as any).mobileCard || {}) as Record<string, any>;
  const useMobileCards = useMediaQuery('(max-width: 640px)') && mobileCardConfig.enabled !== false;
  const rowClassRules: Array<{ when?: string; className?: string }> = Array.isArray(
    (block.table as any)?.rowClassRules,
  )
    ? ((block.table as any).rowClassRules as Array<{ when?: string; className?: string }>)
    : Array.isArray((block as any).rowClassRules)
      ? ((block as any).rowClassRules as Array<{ when?: string; className?: string }>)
      : [];

  // 字典数据缓存
  const dictDataCache = useRef<Map<string, DictItem[]>>(new Map());
  const completedDictRequests = useRef<Set<string>>(new Set());
  const failedDictRequests = useRef<Set<string>>(new Set());
  const [_dictLoaded, setDictLoaded] = useState(false);

  // 加载字典数据
  useEffect(() => {
    const dictCodes = columns.filter((col) => col.dictCode).map((col) => col.dictCode!);

    if (dictCodes.length === 0) {
      setDictLoaded(true);
      return;
    }

    // 获取尚未加载的字典
    const unloadedCodes = dictCodes.filter((code) => !completedDictRequests.current.has(code));

    if (unloadedCodes.length === 0) {
      setDictLoaded(true);
      return;
    }

    // Track if this effect is still active
    let cancelled = false;
    setDictLoaded(false);

    // 并行加载所有字典数据
    const loadDictData = async () => {
      const promises = unloadedCodes.map(async (code) => {
        try {
          const result = await internalRequest('get', '/api/meta/dict/by-code/{code}/data', {
            path: { code },
          });
          if (result.code === '0' && result.data) {
            dictDataCache.current.set(code, dictionaryData(result.data).items);
            failedDictRequests.current.delete(code);
          } else {
            failedDictRequests.current.add(code);
          }
        } catch (error) {
          failedDictRequests.current.add(code);
          console.error(`[TableBlockRenderer] Failed to load dict: ${code}`, error);
        } finally {
          completedDictRequests.current.add(code);
        }
      });

      await Promise.all(promises);
      if (!cancelled) {
        setDictLoaded(true);
      }
    };

    loadDictData();

    return () => {
      cancelled = true;
    };
  }, [columns]);

  // 获取表格数据 - 从 DataSource
  const dataSourceId = typeof block.dataSource === 'string' ? block.dataSource : undefined;
  useDataSourceSubscription(runtime, dataSourceId);

  /**
   * Inline cell editing, opt-in per table.
   *
   * ListTable has offered this for kind:list pages all along, through the same InlineEditCell;
   * a blockType:table on a workbench page renders here instead and had no way to reach it. Same
   * JSON shape, different renderer.
   *
   * The write goes through command.execute, not a REST PUT: on a workbench block a backend write
   * is a command, and these tables usually read a namedQuery whose projected column names are not
   * model fields — so a column names the field it writes with `editField`.
   *
   *   "inlineEdit": { "command": "qo_quote_line_common:update", "reload": ["bomPriceWaterfall"] }
   *   "columns": [{ "field": "qty_per_set", "editField": "qo_ql_qty_per_set", "editable": true }]
   */
  const inlineEditConfig = (block as any).table?.inlineEdit || (block as any).inlineEdit;
  const inlineEditCommand = inlineEditConfig?.command || inlineEditConfig?.commandCode;
  const handleInlineSave = React.useCallback(
    async (field: string, value: any, record: Record<string, any>) => {
      if (!inlineEditCommand) return;
      const pid = getLegacyCompatibleRecordPid(record);
      if (!pid) throw new Error('Row has no public record id; inline edit cannot target it');
      const column = columns.find((col) => col.field === field);
      const writeField = (column as any)?.editField || field;
      await executeSimpleWorkbenchAction(runtime, {
        action: 'command.execute',
        args: {
          command: inlineEditCommand,
          targetRecordPid: pid,
          payload: { [writeField]: value },
          reload: inlineEditConfig?.reload ?? (dataSourceId ? [dataSourceId] : []),
        },
      });
    },
    [runtime, inlineEditCommand, inlineEditConfig?.reload, dataSourceId, columns],
  );
  const rawData = readDataSourceRows(runtime, dataSourceId, block.rowsField);
  const dataSourceState = readDataSourceState(runtime, dataSourceId);
  const statePagination = useTableBlockPagination(
    runtime,
    block.table?.pagination,
    dataSourceId,
    dataSourceState,
  );
  const paging = block.table?.pagination;
  const serverPaging = paging?.mode === 'server';
  const pagingAttempt = useRef<{
    pageNum: number;
    pageSize: number;
    parentPid: string | undefined;
  } | null>(null);
  const parentPid =
    getLegacyCompatibleRecordPid((context as any).record) || (context as any).$page?.recordPid;
  useEffect(() => {
    pagingAttempt.current = null;
  }, [runtime, dataSourceId, parentPid]);
  let serverPage: ServerTablePage | undefined;
  let pagingInvalid = false;
  if (serverPaging && dataSourceId) {
    const page = dataSourceManager.getData(dataSourceId);
    if (page !== undefined && page !== null) {
      try {
        serverPage = readServerTablePage(page, paging?.pageField);
        const localAttempt = pagingAttempt.current;
        const attempt =
          dataSourceState?.requestedPage ??
          (localAttempt?.parentPid === parentPid ? localAttempt : undefined);
        if (
          attempt &&
          !dataSourceState?.loading &&
          !dataSourceState?.error &&
          (serverPage.current !== attempt.pageNum || serverPage.pageSize !== attempt.pageSize)
        ) {
          pagingInvalid = true;
        }
      } catch (failure) {
        if (!(failure instanceof ServerTablePageError)) throw failure;
        pagingInvalid = true;
      }
    }
  }
  const runPageRequest = (params: { pageNum: number; pageSize: number }, force = false) => {
    if (!dataSourceId) return;
    pagingAttempt.current = { ...params, parentPid };
    // The subscribed data source preserves its error and last accepted rows; this UI boundary retains diagnostics.
    void dataSourceManager
      .fetch(dataSourceId, params, { force })
      .catch((failure) => console.error('Table page request failed', failure));
  };
  const retryDataSource = () => {
    if (!dataSourceId) return;
    if (serverPaging && dataSourceState?.requestedPage) {
      runPageRequest(dataSourceState.requestedPage, true);
    } else if (
      serverPaging &&
      pagingAttempt.current?.parentPid === parentPid &&
      pagingAttempt.current
    ) {
      runPageRequest(
        { pageNum: pagingAttempt.current.pageNum, pageSize: pagingAttempt.current.pageSize },
        true,
      );
    } else void dataSourceManager.reload(dataSourceId);
  };
  const acceptedPage = serverPage;
  const pagination =
    acceptedPage &&
    paging?.hideOnSinglePage &&
    acceptedPage.current === 1 &&
    acceptedPage.total <= acceptedPage.pageSize ? null : acceptedPage ? (
      <fieldset
        disabled={Boolean(dataSourceState?.loading)}
        aria-busy={Boolean(dataSourceState?.loading)}
        className="m-0 min-w-0 border-0 p-0"
        data-testid="table-server-pagination"
      >
        <Pagination
          alwaysVisible
          compact
          current={acceptedPage.current}
          pageSize={acceptedPage.pageSize}
          total={acceptedPage.total}
          t={t}
          locale={locale}
          pageSizeOptions={paging?.pageSizeOptions}
          showPageSizeSelector={paging?.showSizeChanger !== false}
          showQuickJumper={paging?.showQuickJumper}
          onChange={(pageNum) => runPageRequest({ pageNum, pageSize: acceptedPage.pageSize })}
          onPageSizeChange={(pageSize) => runPageRequest({ pageNum: 1, pageSize })}
        />
      </fieldset>
    ) : (
      statePagination
    );
  const dataSourceError = dataSourceState?.error as any;
  const errorStatus = Number(
    dataSourceError?.status ?? dataSourceError?.statusCode ?? dataSourceError?.response?.status,
  );
  const accessDenied = errorStatus === 401 || errorStatus === 403;
  const hasStaleRows = Boolean(dataSourceError) && !accessDenied && rawData.length > 0;
  const stateConfig = ((block as any).states || {}) as Record<string, any>;
  const stateTitle = (key: string, fallback: string): string => {
    const configured = stateConfig[key]?.title;
    return configured ? getLocalizedText(configured, locale, t) : fallback;
  };
  const errorStateKey = Number.isFinite(errorStatus) ? String(errorStatus) : 'error';

  // Tree configuration — enables expandable hierarchical rows
  const treeConfig: TreeConfig | undefined = block.table?.treeConfig || (block as any).treeConfig;
  const { visibleRows, toggleExpand } = useTreeData(rawData, treeConfig);
  const configured = block.table?.selection || (block as any).selection;
  const batchPermissions: unknown = configured?.batchAnyPermission;
  const focusOnly = configured?.mode === 'multiple' && batchPermissions !== undefined &&
    !(Array.isArray(batchPermissions) && batchPermissions.some(
      code => typeof code === 'string' && code.length > 0 && hasPermission(code),
    ));
  // Preserve the independent row focus. Never write a single row to the batch array.
  const selectionConfig = focusOnly
    ? { ...configured, mode: 'single', bind: configured.detailBind, detailBind: undefined }
    : configured;
  useEffect(() => {
    if (!focusOnly) return;
    const state = runtime.getContext().state as Record<string, unknown> | undefined;
    for (const key of [configured.bind, configured.idsBind]) {
      const current = key && state?.[key];
      if (Array.isArray(current) && current.length) writeRuntimeState(runtime, key, []);
    }
  }, [runtime, focusOnly, configured?.bind, configured?.idsBind]);
  const selectionMode = selectionConfig?.mode || 'single';
  const isMultipleSelection = selectionMode === 'multiple';
  // Treat a navigation hint as an identity, never as row data or authorization.
  const pageLocal = isMultipleSelection && selectionConfig?.pageLocal === true;
  const separateFocus = pageLocal && Boolean(selectionConfig?.detailBind);
  const routeField = (!isMultipleSelection || separateFocus) && selectionConfig?.initialRouteKey;
  const routeContext = (runtime.getContext().state as Record<string, any> | undefined)?.routeContext;
  const routeHint = routeField && routeContext && Object.prototype.hasOwnProperty.call(routeContext, routeField)
    ? routeContext[routeField] : undefined;
  const defaultFirstSelection = Boolean((selectionConfig as any)?.defaultFirst);
  const exclusiveBy = String((selectionConfig as any)?.exclusiveBy || '').trim();
  const selectionPresentation = String((selectionConfig as any)?.presentation || 'table');
  const optionLabelField = String((selectionConfig as any)?.optionLabelField || '').trim();
  const recommendedField = String((selectionConfig as any)?.recommendedField || '').trim();
  const safeField = String((selectionConfig as any)?.safeField || '').trim();
  const hasStableSelectionIdentity = Boolean(
    block.table?.rowKey || (selectionConfig as any)?.keyField,
  );
  const hasSafeRecommendationContract = Boolean(
    hasStableSelectionIdentity && recommendedField && safeField && recommendedField !== safeField,
  );
  const groupedRadioPresentation =
    isMultipleSelection &&
    selectionPresentation === 'grouped-radio' &&
    Boolean(exclusiveBy) &&
    Boolean(optionLabelField);
  const groupedRadioDomPrefix = React.useId().replace(/:/g, '');
  const rowKeyField = block.table?.rowKey || (selectionConfig as any)?.keyField || 'pid';
  const selectionIdField = (selectionConfig as any)?.idField || rowKeyField;
  const [navigationQuery, setNavigationQuery] = useState('');
  const [localSelectedRowKey, setLocalSelectedRowKey] = useState('');
  const [localSelectedRowKeys, setLocalSelectedRowKeys] = useState<string[]>([]);
  const getRowIdentity = (row: any, index?: number): string =>
    String(row?.[rowKeyField] ?? row?.id ?? row?.pid ?? index ?? '');
  const selectedStateValue = selectionConfig?.bind
    ? (runtime.getContext().state as Record<string, any> | undefined)?.[selectionConfig.bind]
    : undefined;
  const selectedRowsFromState = Array.isArray(selectedStateValue) ? selectedStateValue : [];
  const selectedRow = !Array.isArray(selectedStateValue) ? selectedStateValue : undefined;
  const selectedRowKey =
    selectedRow && typeof selectedRow === 'object' ? getRowIdentity(selectedRow) : '';
  // An explicit binding owns selection, including empty/reset values. Local
  // keys only trigger rendering; they must never revive a previous selection.
  const effectiveSelectedRowKey = selectionConfig?.bind ? selectedRowKey : localSelectedRowKey;
  const effectiveSelectedRowKeys = selectionConfig?.bind
    ? selectedRowsFromState.map((row: any, index: number) => getRowIdentity(row, index))
    : localSelectedRowKeys;
  const effectiveSelectedRowKeySet = new Set(effectiveSelectedRowKeys);

  // Use tree-processed rows when treeConfig is set, otherwise flat data
  const data = treeConfig ? visibleRows : rawData;
  const selectionGroups: GroupedSelectionGroup[] = groupedRadioPresentation
    ? Array.from(
        data
          .reduce((groups: Map<string, GroupedSelectionGroup>, row: any, dataIndex: number) => {
            const rawGroupValue = row?.[exclusiveBy];
            const hasGroupValue =
              rawGroupValue !== undefined &&
              rawGroupValue !== null &&
              String(rawGroupValue).trim() !== '';
            // Missing group keys are isolated instead of being silently merged into
            // one unrelated decision. Validated business projections should always
            // provide the configured exclusiveBy field.
            const key = hasGroupValue ? String(rawGroupValue) : `__ungrouped_${dataIndex}`;
            const current = groups.get(key) || { key, hasExplicitKey: hasGroupValue, items: [] };
            current.items.push({ row, dataIndex });
            groups.set(key, current);
            return groups;
          }, new Map<string, GroupedSelectionGroup>())
          .values(),
      )
    : [];
  const density = block.table?.density || (block as any).density || 'default';
  const isCompact = density === 'compact';
  const headerCellClass = isCompact ? 'px-3 py-2' : 'px-6 py-3';
  const bodyCellClass = isCompact ? 'px-3 py-2' : 'px-6 py-4';
  const maxHeight = block.table?.maxHeight || (block as any).maxHeight;
  const tableContainerStyle =
    maxHeight === undefined
      ? {
          width: '100%',
          maxWidth: '100%',
        }
      : {
          maxHeight: typeof maxHeight === 'number' ? `${maxHeight}px` : String(maxHeight),
          width: '100%',
          maxWidth: '100%',
        };

  // A focused row is distinct from the batch selection. Refresh its snapshot on
  // reload; a collapsed panel stays closed until another row is activated.
  // A detail consisting entirely of unauthorized controls has no expansion affordance.
  const details = React.useMemo(() => block.detailBlocks?.filter(child => {
    if (child.permissionCode && !hasPermission(child.permissionCode)) return false;
    if (child.blockType !== 'workbench-action-bar') return true;
    const actions = (child as BlockConfig & { actions?: ButtonConfig[] }).actions;
    return actions?.some(action => hasButtonPermissions(action, hasPermission));
  }), [block.detailBlocks, hasPermission]);
  const focusBind = isMultipleSelection
    ? details?.length || separateFocus
      ? selectionConfig?.detailBind
      : undefined
    : selectionConfig?.bind;
  const focused = focusBind ? (context.state as Record<string, any>)?.[focusBind] : undefined;
  const focusedKey = focused ? getRowIdentity(focused) : '';
  const [collapsed, setCollapsed] = useState('');
  const expanded = (key: string) =>
    Boolean(
      details?.length &&
      key === focusedKey &&
      collapsed !== key &&
      !dataSourceError &&
      !dataSourceState?.loading,
    );
  const renderDetails = (key: string) => (
    <div
      data-testid={'table-detail-' + key}
      className="bg-subtle border-border rounded-control grid min-w-0 gap-3 border p-3"
      onClick={(event) => event.stopPropagation()}
    >
      {details?.map((child, i) => (
        <BlockRenderer
          key={child.id || i}
          block={child}
          runtime={runtime}
          areaId={'detail-' + block.id}
        />
      ))}
    </div>
  );
  // 渲染列头
  useEffect(() => {
    if (!focusBind) return;
    const current = (runtime.getContext().state as Record<string, any> | undefined)?.[focusBind];
    const currentKey = current && typeof current === 'object' ? getRowIdentity(current) : '';
    const currentStillVisible =
      Boolean(currentKey) &&
      data.some((row: any, index: number) => getRowIdentity(row, index) === currentKey);

    // A data-source reload can replace the selected row with a newer snapshot while
    // preserving the same public id. Keep the bound workbench context current so
    // sibling status banners and lifecycle actions do not evaluate stale fields.
    if (currentStillVisible) {
      const refreshedCurrent = data.find(
        (row: any, index: number) => getRowIdentity(row, index) === currentKey,
      );
      if (refreshedCurrent && refreshedCurrent !== current) {
        writeRuntimeState(runtime, focusBind, refreshedCurrent);
        setLocalSelectedRowKey(currentKey);
      }
      return;
    }

    if (routeHint !== undefined) {
      // A missing or unauthorized deep link must not open an unrelated first row.
      const match = typeof routeHint === 'string' && routeHint.length > 0
        ? data.find((row: any) => getRowIdentity(row) === routeHint) : undefined;
      if (current || match) writeRuntimeState(runtime, focusBind, match ?? null);
      setLocalSelectedRowKey(match ? routeHint : '');
      return;
    }

    if (defaultFirstSelection && data.length > 0) {
      const firstRow = data[0];
      writeRuntimeState(runtime, focusBind, firstRow);
      setLocalSelectedRowKey(getRowIdentity(firstRow, 0));
      return;
    }

    if (current) {
      writeRuntimeState(runtime, focusBind, null);
      setLocalSelectedRowKey('');
    }
  }, [data, runtime, focusBind, isMultipleSelection, defaultFirstSelection, rowKeyField, routeHint]);

  useEffect(() => {
    if (
      (!details?.length && !pageLocal) ||
      !isMultipleSelection ||
      !selectionConfig?.bind ||
      dataSourceState?.loading ||
      !selectedRowsFromState.length
    )
      return;
    const rows = new Map(
      data.map(
        (row: any, index: number) => [getRowIdentity(row, index), row[selectionIdField]] as const,
      ),
    );
    // A batch is page-local. Never silently upgrade a selected revision on refresh.
    if (
      selectedRowsFromState.some(
        (row: any) =>
          !rows.has(getRowIdentity(row)) || rows.get(getRowIdentity(row)) !== row[selectionIdField],
      )
    ) {
      writeRuntimeState(runtime, selectionConfig.bind, []);
    }
  }, [
    data,
    details,
    pageLocal,
    dataSourceState?.loading,
    isMultipleSelection,
    runtime,
    selectedStateValue,
    selectionIdField,
    selectionConfig?.bind,
  ]);

  // idsBind is a derived projection of the bound rows, even when a sibling
  // action clears/replaces the selection without clicking this table.
  useEffect(() => {
    const idsBind = (selectionConfig as any)?.idsBind;
    if (!isMultipleSelection || !selectionConfig?.bind || !idsBind) return;
    const ids = (Array.isArray(selectedStateValue) ? selectedStateValue : [])
      .map((row: any) => row?.[selectionIdField])
      .filter((value: unknown) => value !== undefined && value !== null);
    const current = (runtime.getContext().state as Record<string, any> | undefined)?.[idsBind];
    if (
      !Array.isArray(current) ||
      current.length !== ids.length ||
      current.some((value: unknown, index: number) => !Object.is(value, ids[index]))
    ) {
      writeRuntimeState(runtime, idsBind, ids);
    }
  }, [
    runtime,
    isMultipleSelection,
    selectionConfig?.bind,
    (selectionConfig as any)?.idsBind,
    selectedStateValue,
    selectionIdField,
  ]);

  const writeMultipleSelection = (rows: any[]) => {
    if (!selectionConfig?.bind) return;
    writeRuntimeState(runtime, selectionConfig.bind, rows);
    if ((selectionConfig as any).idsBind) {
      writeRuntimeState(
        runtime,
        (selectionConfig as any).idsBind,
        rows
          .map((row) => row?.[selectionIdField])
          .filter((value) => value !== undefined && value !== null),
      );
    }
    setLocalSelectedRowKeys(rows.map((row, index) => getRowIdentity(row, index)));
  };

  useEffect(() => {
    if (!groupedRadioPresentation || !selectionConfig?.bind) return;

    const currentRows = Array.isArray(selectedStateValue) ? selectedStateValue : [];
    const visibleItemsByIdentity = new Map<string, GroupedSelectionItem>();
    const groupKeyByIdentity = new Map<string, string>();
    selectionGroups.forEach((group) => {
      group.items.forEach((item) => {
        const identity = getRowIdentity(item.row, item.dataIndex);
        visibleItemsByIdentity.set(identity, item);
        groupKeyByIdentity.set(identity, group.key);
      });
    });

    // Existing user choices always win. At the same time, normalize stale rows,
    // refreshed row snapshots, and malformed duplicate choices within one group.
    const selectedByGroup = new Map<string, any>();
    currentRows.forEach((row: any, index: number) => {
      const identity = getRowIdentity(row, index);
      const item = visibleItemsByIdentity.get(identity);
      const groupKey = groupKeyByIdentity.get(identity);
      if (item && groupKey && !selectedByGroup.has(groupKey)) {
        selectedByGroup.set(groupKey, item.row);
      } else if (serverPaging) {
        // A page is not the complete candidate set. Keep choices from other
        // pages; a visible replacement still removes the full exclusive group.
        const value = row?.[exclusiveBy];
        if (
          value !== undefined &&
          value !== null &&
          String(value).trim() &&
          !selectedByGroup.has(String(value))
        )
          selectedByGroup.set(String(value), row);
      }
    });

    const nextRows: any[] = serverPaging ? Array.from(selectedByGroup.values()) : [];
    selectionGroups.forEach((group) => {
      const existing = selectedByGroup.get(group.key);
      if (existing) {
        if (!serverPaging) nextRows.push(existing);
        return;
      }
      // Uniqueness of recommendations cannot be established from one page.
      if (serverPaging || !hasSafeRecommendationContract || !group.hasExplicitKey) return;

      const safeRecommendations = group.items.filter(
        (item) => item.row?.[recommendedField] === true && item.row?.[safeField] === true,
      );
      // A duplicate recommendation is a broken producer contract, not a tie to
      // guess through. Fail closed and leave that group for explicit user choice.
      if (safeRecommendations.length === 1) {
        nextRows.push(safeRecommendations[0].row);
      }
    });

    const unchanged =
      currentRows.length === nextRows.length &&
      currentRows.every(
        (row: any, index: number) =>
          getRowIdentity(row, index) === getRowIdentity(nextRows[index], index) &&
          row === nextRows[index],
      );
    const nextRowKeys = nextRows.map((row: any, index: number) => getRowIdentity(row, index));
    const localSelectionUnchanged =
      localSelectedRowKeys.length === nextRowKeys.length &&
      localSelectedRowKeys.every((key, index) => key === nextRowKeys[index]);
    if (unchanged || (selectedStateValue === undefined && nextRows.length === 0)) {
      if (!localSelectionUnchanged) setLocalSelectedRowKeys(nextRowKeys);
      return;
    }

    writeRuntimeState(runtime, selectionConfig.bind, nextRows);
    if ((selectionConfig as any).idsBind) {
      writeRuntimeState(
        runtime,
        (selectionConfig as any).idsBind,
        nextRows
          .map((row: any) => row?.[selectionIdField])
          .filter((value: any) => value !== undefined && value !== null),
      );
    }
    if (!localSelectionUnchanged) setLocalSelectedRowKeys(nextRowKeys);
  }, [
    data,
    serverPaging,
    exclusiveBy,
    groupedRadioPresentation,
    hasSafeRecommendationContract,
    localSelectedRowKeys,
    recommendedField,
    rowKeyField,
    runtime,
    safeField,
    selectedStateValue,
    selectionConfig?.bind,
    selectionIdField,
  ]);

  const toggleMultipleSelection = (row: any, index: number) => {
    if (!selectionConfig?.bind) return;
    if (!details?.length && !separateFocus && (selectionConfig as any).detailBind) {
      writeRuntimeState(runtime, (selectionConfig as any).detailBind, row);
    }
    const identity = getRowIdentity(row, index);
    const currentRows = selectedRowsFromState;
    const exclusiveValue = exclusiveBy ? row?.[exclusiveBy] : undefined;
    const rowsOutsideExclusiveGroup =
      exclusiveBy &&
      exclusiveValue !== undefined &&
      exclusiveValue !== null &&
      exclusiveValue !== ''
        ? currentRows.filter((candidate: any) => candidate?.[exclusiveBy] !== exclusiveValue)
        : currentRows;
    const nextRows = effectiveSelectedRowKeySet.has(identity)
      ? currentRows.filter((candidate: any, candidateIndex: number) => {
          const candidateIdentity =
            getRowIdentity(candidate) || getRowIdentity(candidate, candidateIndex);
          return candidateIdentity !== identity;
        })
      : [...rowsOutsideExclusiveGroup, row];
    writeMultipleSelection(nextRows);
  };

  const chooseGroupedSelection = (row: any, groupItems: GroupedSelectionItem[]) => {
    if (!selectionConfig?.bind) return;
    if (!details?.length && !separateFocus && (selectionConfig as any).detailBind) {
      writeRuntimeState(runtime, (selectionConfig as any).detailBind, row);
    }
    const boundRows = (runtime.getContext().state as Record<string, any> | undefined)?.[
      selectionConfig.bind
    ];
    const currentRows = Array.isArray(boundRows)
      ? boundRows
      : data.filter((candidate: any, candidateIndex: number) =>
          effectiveSelectedRowKeySet.has(getRowIdentity(candidate, candidateIndex)),
        );
    const groupIdentities = new Set(
      groupItems.map((item) => getRowIdentity(item.row, item.dataIndex)),
    );
    const nextRows = [
      ...currentRows.filter((candidate: any, candidateIndex: number) =>
        row?.[exclusiveBy] !== undefined &&
        row?.[exclusiveBy] !== null &&
        String(row[exclusiveBy]).trim()
          ? String(candidate?.[exclusiveBy]) !== String(row[exclusiveBy])
          : !groupIdentities.has(getRowIdentity(candidate, candidateIndex)),
      ),
      row,
    ];
    if (!serverPaging)
      nextRows.sort((left, right) => {
        const leftIndex = data.findIndex(
          (candidate: any, candidateIndex: number) =>
            getRowIdentity(candidate, candidateIndex) === getRowIdentity(left),
        );
        const rightIndex = data.findIndex(
          (candidate: any, candidateIndex: number) =>
            getRowIdentity(candidate, candidateIndex) === getRowIdentity(right),
        );
        return leftIndex - rightIndex;
      });
    // Radio choices are not toggleable: re-choosing the current option keeps it
    // selected, while another option replaces only the row from this group.
    writeMultipleSelection(nextRows);
  };

  // Choosing every action in an exclusive group would invent a business decision.
  // Keep the selection column, but require an explicit row choice per group.
  const supportsSelectAll =
    isMultipleSelection && !exclusiveBy && selectionPresentation !== 'grouped-radio';
  const allVisibleRowsSelected =
    supportsSelectAll &&
    data.length > 0 &&
    data.every((row: any, index: number) =>
      effectiveSelectedRowKeySet.has(getRowIdentity(row, index)),
    );

  const toggleAllVisibleRows = () => {
    if (!supportsSelectAll) return;
    writeMultipleSelection(allVisibleRowsSelected ? [] : data);
  };

  const renderColumnHeader = (column: ColumnConfig) => {
    const label = getLocalizedText(column.label, locale, t);
    const key = String(column.field || (column as any).code || label || 'column');
    return (
      <th
        key={key}
        data-testid={`table-th-${key}`}
        className={`${headerCellClass} text-${column.align || 'left'} text-text-2 text-xs font-medium tracking-wider uppercase`}
        style={{ width: column.width }}
      >
        {label}
        {column.sortable && <span className="text-text-3 ml-1">⇅</span>}
      </th>
    );
  };

  // 渲染单元格内容
  const renderCellContent = (column: ColumnConfig, row: any) => {
    if (column.isActionColumn) {
      return renderActionButtons(
        row,
        Array.isArray((column as any).buttons) ? (column as any).buttons : [],
      );
    }

    const value = row[column.field];
    const enrichedDisplayValue = row?.[`${column.field}_display`];

    if (column.valueType === 'link' || column.valueType === 'url') {
      return renderLinkCell(column, row, value, locale, t);
    }

    if (
      typeof value === 'string' &&
      !enrichedDisplayValue &&
      Number.isInteger(column.textPreviewLength) &&
      column.textPreviewLength! >= 40 &&
      value.length > column.textPreviewLength!
    ) {
      return (
        <details data-testid="table-text-details" onClick={(event) => event.stopPropagation()}>
          <summary className="cursor-pointer whitespace-pre-line">
            {value.slice(0, column.textPreviewLength)}…
            <span className="text-primary ml-2 text-xs">
              {getLocalizedText({ 'zh-CN': '完整内容', en: 'Full text' }, locale, t)}
            </span>
          </summary>
          <div className="mt-2 break-words whitespace-pre-wrap">{value}</div>
        </details>
      );
    }

    // Dynamic list APIs enrich reference fields as `<field>_display`. A table
    // block must prefer that business label; rendering the raw pid leaks an
    // implementation identifier even though the backend already supplied the
    // user-facing value.
    if (
      enrichedDisplayValue !== undefined &&
      enrichedDisplayValue !== null &&
      String(enrichedDisplayValue).trim() !== ''
    ) {
      return String(enrichedDisplayValue);
    }

    if (
      column.emptyText !== undefined &&
      (value === null ||
        value === undefined ||
        value === '' ||
        (Array.isArray(value) && value.length === 0))
    ) {
      return <span className="text-text-3">{getLocalizedText(column.emptyText, locale, t)}</span>;
    }

    // Null/undefined 处理
    if (value === null || value === undefined) {
      return <span className="text-text-3">-</span>;
    }

    // 如果有 dictCode，尝试翻译值为标签
    if (column.dictCode) {
      const dictItems = dictDataCache.current.get(column.dictCode);
      if (!dictItems && !completedDictRequests.current.has(column.dictCode)) {
        // A mounted tab can have rows before its dictionary response arrives.
        // Keep the pending state explicit instead of exposing internal codes.
        const loadingLabel = t('common.loading');
        return (
          <span role="status" className="text-text-3">
            {loadingLabel !== 'common.loading' ? loadingLabel : 'Loading…'}
          </span>
        );
      }
      const dictionaryText = (key: string, zh: string, en: string) => {
        const translated = t(key);
        return translated !== key ? translated : getLocalizedText({ 'zh-CN': zh, en }, locale);
      };
      if (failedDictRequests.current.has(column.dictCode)) {
        return (
          <span
            role="alert"
            className="text-danger"
            title={dictionaryText(
              'meta.table.dictionaryRetryHint',
              '请刷新页面重试',
              'Refresh the page to retry',
            )}
          >
            {dictionaryText(
              'meta.table.dictionaryLoadFailed',
              '标签加载失败',
              'Labels failed to load',
            )}
          </span>
        );
      }
      if (dictItems && column.dictValueSeparator) {
        const codes = String(value)
          .split(column.dictValueSeparator)
          .map((code) => code.trim())
          .filter(Boolean);
        const labels = codes.map(
          (code) => dictItems.find((item) => String(item.value) === code)?.label,
        );
        if (
          labels.length > 0 &&
          labels.every((label) => typeof label === 'string' && label.trim())
        ) {
          return <span>{labels.join(locale.toLowerCase().startsWith('zh') ? '、' : ', ')}</span>;
        }
      }
      if (dictItems) {
        const item = dictItems.find((i) => String(i.value) === String(value));
        if (item && typeof item.label === 'string' && item.label.trim()) {
          const tone = resolveDictionaryTone(column.dictCode, item.value, item.extension?.color);
          if (column.renderType === 'status-pill') {
            return renderStatusPill(tone, item.label);
          }
          // §3 / §1.3: dict-coded status renders as 色点 + 文字 (semantic dot + label),
          // not a filled pill. Explicit dictionary colors take precedence.
          return <StatusDot tone={tone} label={item.label} />;
        }
      }
      return (
        <span className="text-text-3">
          {dictionaryText(
            'meta.table.dictionaryLabelMissing',
            '标签未配置',
            'Label not configured',
          )}
        </span>
      );
    }

    if (column.presentation)
      return (
        <WorkspaceCell
          value={value}
          record={row}
          column={{ ...column, label: getLocalizedText(column.label, locale, t), timezone }}
          locale={locale}
          t={t}
        />
      );

    // 自定义 render 表达式
    if (typeof column.render === 'string') {
      try {
        const rendered = evaluator.evaluateTemplate(column.render, {
          ...context,
          row,
          // Alias the current row as `record` to match the list-page / sub-table
          // convention (ListPageContent / SubTableViewer set record = row), so a
          // table block's `record.<field>` resolves to the row, not the page record.
          record: row,
        });
        return <span dangerouslySetInnerHTML={{ __html: sanitizeHtml(rendered) }} />;
      } catch (err) {
        console.error('Column render failed:', err);
        return String(value);
      }
    }

    // renderType 渲染 —— 交给共享的 cell renderer registry。
    //
    // Without this, a table block understands exactly one renderType (status-pill) and drops every
    // other on the floor: `progress`, `currency`, `rating`, `owner` and the rest render as bare
    // text. The same column config, on a kind:list page, goes through ListTable and renders
    // properly — so the same DSL means two different things depending on which page kind it
    // happens to sit in, and the version that does nothing does it silently.
    // has() first: an unknown renderType must fall through to the existing valueType handling
    // rather than be silently swallowed by the registry's `default` renderer.
    if (
      column.renderType &&
      column.renderType !== 'status-pill' &&
      cellRendererRegistry.has(column.renderType)
    ) {
      return cellRendererRegistry.render(column.renderType, {
        value,
        record: row,
        column: { ...column, timezone, dateTimeFormats } as any,
        locale,
        t,
      } as any);
    }

    // valueType 渲染
    switch (column.valueType) {
      case 'date':
      case 'datetime':
        return cellRendererRegistry.render(column.valueType, {
          value,
          record: row,
          column: { ...column, timezone, dateTimeFormats } as any,
          locale,
          t,
        } as any);

      case 'currency':
        return new Intl.NumberFormat(locale, {
          style: 'currency',
          currency: column.currencyCode || 'cny',
        }).format(value);

      case 'tag': {
        // Semantic pill: match common lifecycle keywords so status color carries meaning
        // instead of a single uniform blue (lost/risk -> red, active/claim -> green,
        // pending/waiting -> amber, everything else stays neutral blue).
        const semantic = String(value);
        const tone = /丢失|流失|失败|拒绝|风险|lost|fail|reject|risk/i.test(semantic)
          ? 'bg-status-red-bg text-status-red'
          : /活跃|合格|成功|已领|完成|通过|active|success|complete|qualif/i.test(semantic)
            ? 'bg-status-green-bg text-status-green'
            : /待|暂停|阻塞|pending|wait|block|paused/i.test(semantic)
              ? 'bg-status-amber-bg text-status-amber'
              : 'bg-status-blue-bg text-status-blue';
        return (
          <span className={`rounded-pill inline-flex px-2.5 py-1 text-xs font-medium ${tone}`}>
            {semantic}
          </span>
        );
      }

      case 'progress':
        return (
          <div className="rounded-pill bg-subtle h-2.5 w-full">
            <div className="rounded-pill bg-accent h-2.5" style={{ width: `${value}%` }}></div>
          </div>
        );

      case 'image':
        return <img src={value} alt="" className="h-8 w-8 rounded object-cover" />;

      default:
        return String(value);
    }
  };

  const getCellTitle = (column: ColumnConfig, row: any): string | undefined => {
    if (!column.ellipsis) return undefined;
    const value = row[`${column.field}_display`] ?? row[column.field];
    if (value === null || value === undefined) return undefined;
    return typeof value === 'string' ? value : String(value);
  };

  // 渲染操作按钮
  const renderActionButtons = (
    row: any,
    actions: ButtonConfig[],
    presentation: 'links' | 'buttons' = 'links',
  ) => {
    return (
      <div
        className={
          presentation === 'buttons' && mobileCardConfig.actionColumns === 2
            ? 'grid w-full grid-cols-2 gap-2'
            : 'flex flex-wrap gap-2'
        }
      >
        {actions.map((button) => {
          if (!hasButtonPermissions(button, hasPermission)) {
            return null;
          }
          // 条件渲染
          if (button.visibleWhen) {
            const visible = evaluator.evaluateCondition(button.visibleWhen, {
              ...context,
              row,
              // `record` aliases the row — matches the list-page / sub-table
              // row-action convention so `record.<field>` gates per-row here too.
              record: row,
            });
            if (!visible) return null;
          }
          const disabledWhen = (button as any).disabledWhen || button.disableWhen;
          const disabled = disabledWhen
            ? evaluator.evaluateCondition(disabledWhen, {
                ...context,
                row,
                record: row,
              })
            : false;

          const label = getLocalizedText(button.label || button.content || button.code, locale, t);
          const buttonClass =
            presentation === 'buttons'
              ? button.variant === 'primary'
                ? 'bg-accent text-white hover:bg-accent-hover border-accent min-h-11 flex-1 rounded-md border px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50'
                : button.variant === 'danger' || (button as any).danger
                  ? 'border-status-red/40 text-status-red hover:bg-status-red-bg min-h-11 flex-1 rounded-md border bg-panel px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50'
                  : 'border-border bg-panel text-text hover:bg-hover min-h-11 flex-1 rounded-md border px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50'
              : `text-sm ${
                  button.variant === 'danger' || (button as any).danger
                    ? 'text-status-red hover:opacity-80'
                    : 'text-accent hover:text-accent-hover'
                } disabled:cursor-not-allowed disabled:opacity-50`;

          return (
            <button
              key={button.code}
              data-testid={`row-action-${button.code}`}
              disabled={disabled}
              onClick={(event) => {
                event.stopPropagation();
                handleAction(button, row);
              }}
              className={buttonClass}
            >
              {label}
            </button>
          );
        })}
      </div>
    );
  };

  const renderRowActions = (row: any) => (
    <RowActionButtons
      buttons={rowActions.filter((action) => !(action as any).mobileOnly)}
      record={row}
      evaluateVisibleWhen={(expression, record) =>
        !expression ||
        evaluator.evaluateCondition(expression, {
          ...context,
          row: record,
          record,
        })
      }
      canUseButton={(button) => hasButtonPermissions(button, hasPermission)}
      resolveButtonLabel={(button) =>
        getLocalizedText(button.label || button.content || button.code, locale, t)
      }
      handleAction={handleAction}
    />
  );

  const mobileActions = (() => {
    const configuredCodes = Array.isArray(mobileCardConfig.actionCodes)
      ? new Set(mobileCardConfig.actionCodes.map(String))
      : null;
    return rowActions.filter(
      (action) =>
        !(action as any).desktopOnly && (!configuredCodes || configuredCodes.has(action.code)),
    );
  })();

  const resolveMobileColumn = (entry: string | Record<string, any>): ColumnConfig => {
    const config = typeof entry === 'string' ? { field: entry } : entry;
    const base = columns.find((column) => column.field === config.field);
    return { ...(base || {}), ...config } as ColumnConfig;
  };

  const renderMobileCards = () => {
    const titleColumn = resolveMobileColumn(mobileCardConfig.titleField || columns[0]?.field || '');
    const eyebrowColumn = mobileCardConfig.eyebrowField
      ? resolveMobileColumn(mobileCardConfig.eyebrowField)
      : null;
    const statusColumn = mobileCardConfig.statusField
      ? resolveMobileColumn(mobileCardConfig.statusField)
      : null;
    const summaryColumns = (
      Array.isArray(mobileCardConfig.fields) ? mobileCardConfig.fields : columns.slice(1, 5)
    ).map(resolveMobileColumn).filter((column: ColumnConfig) => !hiddenFields.has(column.field));

    if (data.length === 0) {
      return (
        <div
          data-testid="table-mobile-empty"
          className="border-border bg-panel text-text-2 rounded-card border px-5 py-8 text-center text-sm"
        >
          <div>
            {(block as any).empty?.title
              ? getLocalizedText((block as any).empty.title, locale, t)
              : t('common.noData') !== 'common.noData'
                ? t('common.noData')
                : 'No data'}
          </div>
          {(block as any).empty?.description && (
            <div className="mt-2">
              {getLocalizedText((block as any).empty.description, locale, t)}
            </div>
          )}
        </div>
      );
    }

    return (
      <div data-testid="table-mobile-cards" className="grid gap-3">
        {data.map((row: any, index: number) => {
          const rowIdentity = getRowIdentity(row, index);
          const isSelected = isMultipleSelection
            ? effectiveSelectedRowKeySet.has(rowIdentity)
            : Boolean(effectiveSelectedRowKey) && effectiveSelectedRowKey === rowIdentity;

          return (
            <React.Fragment key={rowIdentity}>
              <article
                data-testid={`table-mobile-card-${rowIdentity}`}
                onClick={() => handleRowClick(row, index)}
                className={twMerge(
                  `rounded-card bg-panel border p-4 shadow-sm transition-colors ${
                    (separateFocus ? focusedKey === rowIdentity : isSelected) ? 'border-accent ring-accent/15 ring-2' : 'border-border'
                  } ${selectionConfig?.bind ? 'cursor-pointer' : ''} ${rowClassName(row)}`,
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    {(details?.length || pageLocal) && isMultipleSelection ? (
                      <input
                        type="checkbox"
                        className={pageLocal ? 'mr-2 h-4 w-4 align-middle' : undefined}
                        checked={isSelected}
                        aria-label={String(row[titleColumn.field])}
                        data-testid={`table-select-row-${rowIdentity}`}
                        disabled={Boolean(dataSourceState?.loading || dataSourceError)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggleMultipleSelection(row, index)}
                      />
                    ) : null}
                    {details?.length ? (
                      <button
                        type="button"
                        className="text-accent float-right min-h-9 text-sm"
                        aria-expanded={expanded(rowIdentity)}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (expanded(rowIdentity)) setCollapsed(rowIdentity);
                          else handleRowClick(row, index);
                        }}
                      >
                        {getLocalizedText(
                          expanded(rowIdentity)
                            ? { 'zh-CN': '收起', en: 'Close' }
                            : { 'zh-CN': '展开', en: 'Expand' },
                          locale,
                          t,
                        )}
                      </button>
                    ) : null}
                    {eyebrowColumn && (
                      <div className="text-text-2 mb-1 truncate text-xs font-medium">
                        {renderCellContent(eyebrowColumn, row)}
                      </div>
                    )}
                    <h3 className="text-text text-base leading-6 font-semibold [overflow-wrap:anywhere]">
                      {renderCellContent(titleColumn, row)}
                    </h3>
                  </div>
                  {statusColumn && (
                    <div className="shrink-0">{renderCellContent(statusColumn, row)}</div>
                  )}
                </div>

                {summaryColumns.length > 0 && (
                  <dl className="border-border mt-3 grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-3">
                    {summaryColumns.map((column) => (
                      <div key={column.field} className="min-w-0">
                        <dt className="text-text-3 text-xs font-medium">
                          {getLocalizedText(column.label || column.field, locale, t)}
                        </dt>
                        <dd className="text-text mt-1 min-w-0 text-sm font-medium break-words">
                          {renderCellContent(column, row)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}

                {mobileActions.length > 0 && (
                  <div className="border-border mt-4 flex flex-wrap gap-2 border-t pt-3">
                    {renderActionButtons(row, mobileActions, 'buttons')}
                  </div>
                )}
              </article>
              {expanded(rowIdentity) && renderDetails(rowIdentity)}
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  const rowClassName = (row: any): string =>
    rowClassRules
      .filter((rule) => {
        if (!rule.when) return false;
        return evaluator.evaluateCondition(rule.when, {
          ...context,
          row,
          record: row,
        });
      })
      .map((rule) => rule.className || '')
      .filter(Boolean)
      .join(' ');

  const renderGroupedRadioSelection = () => {
    if (selectionGroups.length === 0) {
      return (
        <div className="text-text-2 px-6 py-4 text-center">
          {(block as any).empty?.title
            ? getLocalizedText((block as any).empty.title, locale, t)
            : t('common.noData') !== 'common.noData'
              ? t('common.noData')
              : 'No data'}
        </div>
      );
    }

    const optionLabelColumn = columns.find((column) => column.field === optionLabelField);
    if (!optionLabelColumn) return null;
    const optionColumnLabel = getLocalizedText(optionLabelColumn.label, locale, t);

    return (
      <div className="grid gap-4" data-testid="table-grouped-radio">
        {selectionGroups.map((group, groupIndex) => {
          const firstRow = group.items[0].row;
          const sharedColumns = columns.filter(
            (column) =>
              column.field !== optionLabelField &&
              group.items.every(
                (item) =>
                  comparableCellValue(item.row, column.field) ===
                  comparableCellValue(firstRow, column.field),
              ),
          );
          const varyingColumns = columns.filter(
            (column) => column.field !== optionLabelField && !sharedColumns.includes(column),
          );
          const safeGroupKey = `${groupIndex}-${domSafeValue(group.key)}`;
          const groupLabelId = `${groupedRadioDomPrefix}-${safeGroupKey}-label`;
          const groupLabel = `${optionColumnLabel} ${groupIndex + 1}`;

          return (
            <section
              key={group.key}
              data-testid={`table-selection-group-${safeGroupKey}`}
              className="border-border bg-panel rounded-lg border p-4"
            >
              <h3 id={groupLabelId} className="sr-only">
                {groupLabel}
              </h3>
              {sharedColumns.length > 0 && (
                <dl className="border-border mb-4 grid gap-x-6 gap-y-3 border-b pb-4 sm:grid-cols-2 lg:grid-cols-3">
                  {sharedColumns.map((column) => (
                    <div
                      key={column.field}
                      data-testid={`table-selection-group-${safeGroupKey}-field-${domSafeValue(column.field)}`}
                      className="min-w-0"
                    >
                      <dt className="text-text-2 text-xs font-medium">
                        {getLocalizedText(column.label, locale, t)}
                      </dt>
                      <dd className="text-text mt-1 text-sm">
                        {renderCellContent(column, firstRow)}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              <div
                role="radiogroup"
                aria-labelledby={groupLabelId}
                data-testid={`table-selection-radiogroup-${safeGroupKey}`}
                className="grid gap-2"
              >
                {group.items.map((item, optionIndex) => {
                  const rowIdentity = getRowIdentity(item.row, item.dataIndex);
                  const isSelected = effectiveSelectedRowKeySet.has(rowIdentity);
                  const optionAccessibleLabel =
                    comparableCellValue(item.row, optionLabelField) ||
                    `${optionColumnLabel} ${optionIndex + 1}`;

                  return (
                    <div
                      key={rowIdentity}
                      className={`border-border rounded-md border px-3 py-3 ${
                        isSelected ? 'border-accent bg-accent-weak' : 'hover:bg-hover'
                      } ${rowClassName(item.row)}`}
                    >
                      <div
                        className="flex cursor-pointer items-start gap-3"
                        onClick={() => chooseGroupedSelection(item.row, group.items)}
                      >
                        <input
                          type="radio"
                          name={`${groupedRadioDomPrefix}-${safeGroupKey}`}
                          data-testid={`table-select-row-${rowIdentity}`}
                          disabled={Boolean(
                            (details?.length || pageLocal) && (dataSourceState?.loading || dataSourceError),
                          )}
                          checked={isSelected}
                          onChange={() => chooseGroupedSelection(item.row, group.items)}
                          onClick={(event) => event.stopPropagation()}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              chooseGroupedSelection(item.row, group.items);
                              return;
                            }
                            const movesForward =
                              event.key === 'ArrowDown' || event.key === 'ArrowRight';
                            const movesBackward =
                              event.key === 'ArrowUp' || event.key === 'ArrowLeft';
                            if (
                              !movesForward &&
                              !movesBackward &&
                              event.key !== 'Home' &&
                              event.key !== 'End'
                            ) {
                              return;
                            }
                            event.preventDefault();
                            const nextOptionIndex =
                              event.key === 'Home'
                                ? 0
                                : event.key === 'End'
                                  ? group.items.length - 1
                                  : (optionIndex + (movesForward ? 1 : -1) + group.items.length) %
                                    group.items.length;
                            const nextItem = group.items[nextOptionIndex];
                            chooseGroupedSelection(nextItem.row, group.items);
                            const groupElement = event.currentTarget.closest('[role="radiogroup"]');
                            const radios =
                              groupElement?.querySelectorAll<HTMLInputElement>(
                                'input[type="radio"]',
                              );
                            radios?.[nextOptionIndex]?.focus();
                          }}
                          aria-label={optionAccessibleLabel}
                          className="border-border text-accent focus:ring-accent mt-0.5 h-4 w-4"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-text text-sm font-medium">
                            {renderCellContent(optionLabelColumn, item.row)}
                          </div>
                          {varyingColumns.length > 0 && (
                            <div className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                              {varyingColumns.map((column) => (
                                <div key={column.field} className="text-text-2 text-xs">
                                  <span className="font-medium">
                                    {getLocalizedText(column.label, locale, t)}:
                                  </span>{' '}
                                  {renderCellContent(column, item.row)}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      {rowActions.length > 0 && (
                        <div className="border-border mt-3 border-t pt-3">
                          {renderRowActions(item.row)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    );
  };

  // 处理操作按钮点击 - 委托给 useActionHandler
  // Legacy compatibility: bare `button.handler` (not wrapped in events.onClick) is
  // not recognized by normalizeAction — normalize it here to preserve original
  // behavior where `button.handler` on a row action was fire-able.
  const handleAction = (button: ButtonConfig, row: any) => {
    const normalized: ButtonConfig =
      button.handler && !button.events?.onClick && !button.action
        ? { ...button, events: { ...(button.events || {}), onClick: { handler: button.handler } } }
        : button;

    // Preserve original gate: only fire for buttons with a recognized action source.
    if (
      !normalized.events?.onClick &&
      !normalized.action &&
      !normalized.commandCode &&
      !normalized.navigateTo &&
      !normalized.apiAction
    ) {
      return;
    }
    dispatchAction(normalized, row);
  };

  const handleRowClick = (row: any, index: number) => {
    if (!selectionConfig?.bind) return;
    if ((details?.length || separateFocus) && focusBind) {
      setCollapsed('');
      writeRuntimeState(runtime, focusBind, row);
      return;
    }
    if (isMultipleSelection) {
      toggleMultipleSelection(row, index);
      return;
    }
    writeRuntimeState(runtime, selectionConfig.bind, row);
    setLocalSelectedRowKey(getRowIdentity(row));
  };

  if (serverPaging && !dataSourceId)
    throw new Error('Server table pagination requires an explicit data source');

  if (dataSourceState?.loading && rawData.length === 0) {
    return (
      <div
        data-testid="table-loading-state"
        role="status"
        className="text-text-2 px-6 py-8 text-center"
      >
        {stateTitle(
          'loading',
          t('common.loading') !== 'common.loading' ? t('common.loading') : 'Loading…',
        )}
      </div>
    );
  }

  if (pagingInvalid) {
    const key = 'table.pagination.invalid_response';
    return (
      <div
        role="alert"
        data-testid="table-page-contract-error"
        className="border-border bg-panel text-text rounded-control border p-4"
      >
        {t(key) !== key ? t(key) : 'Page information is unavailable. Refresh to try again.'}
        <button type="button" className="ml-3 underline" onClick={retryDataSource}>
          {stateTitle('retry', t('common.retry') !== 'common.retry' ? t('common.retry') : 'Retry')}
        </button>
      </div>
    );
  }

  if (dataSourceError && (accessDenied || rawData.length === 0)) {
    return (
      <div
        data-testid={`table-error-state-${errorStateKey}`}
        role="alert"
        className="border-danger/30 bg-danger/5 rounded-lg border px-6 py-5"
      >
        <div className="text-text font-semibold">
          {stateTitle(
            errorStateKey,
            stateTitle('error', errorStatus ? `Request failed (${errorStatus})` : 'Request failed'),
          )}
        </div>
        <div className="text-text-2 mt-1 text-sm">
          {stateConfig[errorStateKey]?.description || stateConfig.error?.description
            ? getLocalizedText(
                stateConfig[errorStateKey]?.description ?? stateConfig.error.description,
                locale,
                t,
              )
            : String(dataSourceError?.message || '')}
        </div>
        {dataSourceId && (
          <button
            type="button"
            data-testid="table-error-retry"
            className="border-border bg-panel text-text mt-3 rounded-md border px-3 py-1.5 text-sm font-medium"
            onClick={retryDataSource}
          >
            {stateTitle(
              'retry',
              t('common.retry') !== 'common.retry' ? t('common.retry') : 'Retry',
            )}
          </button>
        )}
      </div>
    );
  }

  const staleState = hasStaleRows ? (
    <div
      data-testid="table-stale-state"
      role="status"
      className="border-warning/30 bg-warning/5 text-text mb-2 rounded-lg border px-4 py-2 text-sm"
    >
      {stateTitle('stale', 'Showing preserved data because refresh failed. Retry before acting.')}
      <button
        type="button"
        data-testid="table-stale-retry"
        className="ml-3 underline"
        onClick={retryDataSource}
      >
        {stateTitle('retry', t('common.retry') !== 'common.retry' ? t('common.retry') : 'Retry')}
      </button>
    </div>
  ) : null;

  if (
    !isMultipleSelection &&
    selectionConfig?.bind &&
    data.length &&
    (selectionPresentation === 'select' || selectionPresentation === 'tabs')
  ) {
    const label = getLocalizedText(block.title || '', locale, t);
    const field = selectionConfig.labelField || columns[0]?.field || 'name';
    const description = selectionConfig.descriptionField;
    const count = selectionConfig.countField;
    const busy = Boolean(dataSourceState?.loading || dataSourceError);
    const caption = (row: any) =>
      String(row[field] ?? '') + (count && row[count] != null ? ' (' + row[count] + ')' : '');
    return (
      <>
        {staleState}
        {selectionPresentation === 'select' ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="text-text-2 flex items-center gap-2">
              {label}
              {data.length === 1 ? (
                <strong className="text-text">{caption(data[0])}</strong>
              ) : (
                <select
                  className="border-border bg-panel text-text rounded-control max-w-52 border p-2"
                  disabled={busy}
                  value={focusedKey}
                  onChange={(event) => {
                    const index = data.findIndex(
                      (row: any, i: number) => getRowIdentity(row, i) === event.target.value,
                    );
                    if (index >= 0) handleRowClick(data[index], index);
                  }}
                >
                  {!focusedKey && (
                    <option disabled value="">
                      —
                    </option>
                  )}
                  {data.map((row: any, i: number) => (
                    <option key={getRowIdentity(row, i)} value={getRowIdentity(row, i)}>
                      {caption(row)}
                    </option>
                  ))}
                </select>
              )}
            </label>
            {description && focused?.[description] && (
              <span className="text-text-2 break-all">{String(focused[description])}</span>
            )}
          </div>
        ) : (
          <nav className="border-border flex gap-4 overflow-x-auto border-b" aria-label={label}>
            {data.map((row: any, i: number) => {
              const key = getRowIdentity(row, i);
              return (
                <button
                  type="button"
                  key={key}
                  disabled={busy}
                  aria-pressed={key === focusedKey}
                  className={
                    'border-b-2 px-2 py-3 text-sm whitespace-nowrap ' +
                    (key === focusedKey
                      ? 'border-accent text-accent font-semibold'
                      : 'text-text-2 border-transparent')
                  }
                  onClick={() => handleRowClick(row, i)}
                >
                  {caption(row)}
                </button>
              );
            })}
          </nav>
        )}
      </>
    );
  }

  if (selectionPresentation === 'navigation' && !isMultipleSelection) {
    const labelField = selectionConfig?.labelField || columns[0]?.field || 'name';
    const countField = selectionConfig?.countField;
    const placeholder = getLocalizedText(
      selectionConfig?.searchPlaceholder || { 'zh-CN': '搜索', en: 'Search' },
      locale,
      t,
    );
    const filtered = data.filter((row: any) =>
      String(row?.[labelField] ?? '')
        .toLocaleLowerCase(locale)
        .includes(navigationQuery.trim().toLocaleLowerCase(locale)),
    );
    return (
      <>
        {staleState}
        <nav
          className="space-y-2 p-3"
          aria-label={getLocalizedText(block.title || placeholder, locale, t)}
          data-testid="table-navigation"
        >
          {selectionConfig?.searchPlaceholder && (
            <input
              type="search"
              className="border-border bg-panel text-text focus:ring-accent-weak rounded-control w-full border px-3 py-2 text-sm focus:ring-2"
              aria-label={placeholder}
              placeholder={placeholder}
              value={navigationQuery}
              onChange={(event) => setNavigationQuery(event.target.value)}
            />
          )}
          <div
            className="space-y-1 overflow-y-auto"
            style={tableContainerStyle}
            data-testid="table-navigation-rows"
          >
            {filtered.map((row: any, index: number) => (
              <button
                type="button"
                key={getRowIdentity(row, index)}
                data-testid={`table-navigation-item-${getRowIdentity(row, index)}`}
                aria-label={String(row?.[labelField] ?? '')}
                aria-pressed={effectiveSelectedRowKey === getRowIdentity(row, index)}
                disabled={Boolean(dataSourceState?.loading || dataSourceError)}
                onClick={() => handleRowClick(row, index)}
                className={`rounded-control focus-visible:ring-accent-weak flex w-full items-center justify-between gap-3 px-3 py-3 text-left text-sm focus-visible:ring-2 disabled:opacity-50 ${effectiveSelectedRowKey === getRowIdentity(row, index) ? 'bg-accent-weak text-accent font-medium' : 'text-text hover:bg-subtle'}`}
              >
                <span className="min-w-0 break-words">{String(row?.[labelField] ?? '')}</span>
                {countField && (
                  <span className="bg-subtle text-text-2 shrink-0 rounded-full px-2 py-0.5 text-xs tabular-nums">
                    {String(row?.[countField] ?? 0)}
                  </span>
                )}
              </button>
            ))}
            {!filtered.length && (
              <p role="status" className="text-text-2 px-3 py-5 text-sm">
                {navigationQuery.trim()
                  ? getLocalizedText(
                      {
                        'zh-CN': '未找到匹配项，请调整搜索。',
                        en: 'No matching items. Adjust your search.',
                      },
                      locale,
                      t,
                    )
                  : getLocalizedText(
                      (block as any).empty?.title || { 'zh-CN': '暂无数据', en: 'No data' },
                      locale,
                      t,
                    )}
              </p>
            )}
            {!filtered.length && !navigationQuery.trim() && (block as any).empty?.description && (
              <p className="text-text-2 px-3 pb-3 text-xs leading-relaxed">
                {getLocalizedText((block as any).empty.description, locale, t)}
              </p>
            )}
          </div>
        </nav>
        {pagination}
      </>
    );
  }

  if (groupedRadioPresentation) {
    return (
      <>
        {staleState}
        <div
          className={`table-block w-full max-w-full overflow-x-auto ${maxHeight ? 'overflow-y-auto' : ''}`}
          data-testid="table-block"
          style={tableContainerStyle}
        >
          {renderGroupedRadioSelection()}
        </div>
        {pagination}
      </>
    );
  }

  if (useMobileCards && mobileCardConfig.titleField) {
    return (
      <>
        {staleState}
        {renderMobileCards()}
        {pagination}
      </>
    );
  }

  return (
    <>
      {staleState}
      <div
        className={`table-block w-full max-w-full overflow-x-auto ${maxHeight ? 'overflow-y-auto' : ''}`}
        data-testid="table-block"
        style={tableContainerStyle}
      >
        {selectionConfig?.bind && !isMultipleSelection && !treeConfig && data.length > 0 && (
          <div className="text-text-2 border-border flex items-center gap-3 border-b px-4 py-3 text-xs">
            <span className="bg-accent-weak text-accent rounded-control px-2 py-1 font-semibold tabular-nums">
              {locale.startsWith('zh') ? '本页 ' + data.length + ' 条' : data.length + ' on this page'}
            </span>
            <span role="status">{effectiveSelectedRowKey
              ? (locale.startsWith('zh') ? '已选中 1 条' : '1 selected')
              : (locale.startsWith('zh') ? '选择一行以继续' : 'Select a row to continue')}</span>
          </div>
        )}
        <table
          className={`divide-border min-w-full divide-y ${
            columns.some(column => column.ellipsis === false || column.multiline) ? 'w-full' : 'w-max'
          }`}
        >
          <thead className={maxHeight ? 'bg-subtle sticky top-0 z-10' : 'bg-subtle'}>
            <tr>
              {isMultipleSelection && (
                <th className={`${headerCellClass} w-12 text-left`}>
                  {supportsSelectAll && (
                    <input
                      type="checkbox"
                      data-testid="table-select-all"
                      disabled={Boolean(
                        (details?.length || pageLocal) && (dataSourceState?.loading || dataSourceError),
                      )}
                      checked={allVisibleRowsSelected}
                      onChange={toggleAllVisibleRows}
                      aria-label={getLocalizedText(
                        { 'zh-CN': '选择全部行', en: 'Select all rows' },
                        locale,
                        t,
                      )}
                    />
                  )}
                </th>
              )}
              {details?.length ? (
                <th scope="col" aria-label={getLocalizedText(block.title || '', locale, t)} />
              ) : null}
              {withRowActions(
                columns.map(renderColumnHeader),
                <th
                  key="__row_actions__"
                  className={`${headerCellClass} text-text-2 text-left text-xs font-medium tracking-wider uppercase`}
                >
                  {t('common.actions') !== 'common.actions' ? t('common.actions') : 'Actions'}
                </th>,
              )}
            </tr>
          </thead>
          <tbody className="divide-border bg-panel divide-y">
            {data.map((row: any, index: number) => {
              const rowIdentity = getRowIdentity(row, index);
              const isSelected = isMultipleSelection
                ? effectiveSelectedRowKeySet.has(rowIdentity)
                : Boolean(effectiveSelectedRowKey) && effectiveSelectedRowKey === rowIdentity;

              return (
                <React.Fragment key={rowIdentity}>
                  <tr
                    data-testid={`table-row-${rowIdentity}`}
                    data-record-pid={getLegacyCompatibleRecordPid(row)}
                    onClick={() => handleRowClick(row, index)}
                    aria-selected={selectionConfig?.bind ? isSelected : undefined}
                    tabIndex={selectionConfig?.bind && !isMultipleSelection ? 0 : undefined}
                    onKeyDown={event => {
                      if (event.target === event.currentTarget && selectionConfig?.bind && !isMultipleSelection &&
                          (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault();
                        handleRowClick(row, index);
                      }
                    }}
                    className={`focus-visible:ring-accent focus-visible:ring-2 focus-visible:ring-inset ${(separateFocus ? focusedKey === rowIdentity : isSelected) ? 'bg-accent-weak shadow-[inset_3px_0_0_var(--color-accent)]' : 'hover:bg-hover'} ${rowClassName(row)} ${
                      selectionConfig?.bind ? 'cursor-pointer' : ''
                    }`}
                  >
                    {isMultipleSelection && (
                      <td className={`${bodyCellClass} w-12`}>
                        <input
                          type="checkbox"
                          data-testid={`table-select-row-${rowIdentity}`}
                          disabled={Boolean(
                            (details?.length || pageLocal) && (dataSourceState?.loading || dataSourceError),
                          )}
                          checked={isSelected}
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => toggleMultipleSelection(row, index)}
                          aria-label={pageLocal && selectionConfig?.labelField
                            ? String(row[selectionConfig.labelField])
                            : `Select row ${rowIdentity}`}
                        />
                      </td>
                    )}
                    {details?.length ? (
                      <td className="w-9">
                        <button
                          type="button"
                          className="text-accent h-9 w-9"
                          aria-label={
                            getLocalizedText(block.title || '', locale, t) +
                            ' ' +
                            String(row[selectionConfig?.labelField || columns[0].field])
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            if (expanded(rowIdentity)) setCollapsed(rowIdentity);
                            else handleRowClick(row, index);
                          }}
                          aria-expanded={expanded(rowIdentity)}
                        >
                          {expanded(rowIdentity) ? '⌄' : '›'}
                        </button>
                      </td>
                    ) : null}
                    {withRowActions(
                      columns.map((column, colIdx) => (
                        <td
                          key={column.field}
                          className={`${bodyCellClass} text-text text-sm ${
                            colIdx === 0 ? 'font-medium' : ''
                          } ${column.multiline ? '[overflow-wrap:anywhere] whitespace-pre-line' : column.ellipsis ? 'truncate' : column.ellipsis === false && column.valueType !== 'datetime' && column.valueType !== 'date' ? '[overflow-wrap:anywhere] whitespace-normal' : ''} ${column.valueType === 'datetime' || column.valueType === 'date' ? 'whitespace-nowrap' : ''} text-${column.align || 'left'}`}
                          title={getCellTitle(column, row)}
                          style={{
                            maxWidth: column.ellipsis ? column.width : undefined,
                            verticalAlign: column.verticalAlign,
                            // Tree indent: apply padding to first column
                            paddingLeft:
                              treeConfig && colIdx === 0
                                ? `${(row._depth || 0) * 24 + 24}px`
                                : undefined,
                          }}
                        >
                          {/* Tree expand toggle on first column */}
                          {treeConfig && colIdx === 0 && (
                            <span className="mr-1 inline-flex items-center">
                              {row._hasChildren ? (
                                <button
                                  type="button"
                                  aria-expanded={Boolean(row._expanded)}
                                  aria-label={getLocalizedText(
                                    row._expanded
                                      ? { 'zh-CN': '收起子项', en: 'Collapse child rows' }
                                      : { 'zh-CN': '展开子项', en: 'Expand child rows' },
                                    locale,
                                    t,
                                  )}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleExpand(getLegacyCompatibleRecordPid(row) || '');
                                  }}
                                  className="text-text-3 hover:text-text-2 flex h-4 w-4 items-center justify-center"
                                  data-testid={`tree-toggle-${getLegacyCompatibleRecordPid(row)}`}
                                >
                                  {row._expanded ? '▼' : '▶'}
                                </button>
                              ) : (
                                <span className="inline-block h-4 w-4" />
                              )}
                            </span>
                          )}
                          {(column as any).editable && inlineEditCommand ? (
                            <InlineEditCell
                              column={column}
                              value={row[column.field]}
                              record={row}
                              onSave={handleInlineSave}
                              editable
                              dictItems={
                                column.dictCode
                                  ? (dictDataCache.current.get(column.dictCode) ?? [])
                                  : undefined
                              }
                            >
                              {renderCellContent(column, row)}
                            </InlineEditCell>
                          ) : (
                            renderCellContent(column, row)
                          )}
                        </td>
                      )),
                      <td key="__row_actions__" className={`${bodyCellClass} text-text text-sm`}>
                        {renderRowActions(row)}
                      </td>,
                    )}
                  </tr>
                  {expanded(rowIdentity) && (
                    <tr>
                      <td
                        colSpan={
                          1 +
                          columns.length +
                          Number(isMultipleSelection) +
                          Number(rowActions.length > 0)
                        }
                      >
                        {renderDetails(rowIdentity)}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.length === 0 && (
        <div
          role="status"
          data-testid="table-empty-state"
          className="text-text-2 mx-auto flex w-full max-w-sm min-w-0 flex-col items-center gap-2 px-6 py-8 text-center break-words"
        >
          <div
            aria-hidden="true"
            className="border-border bg-subtle text-text-2 rounded-full border border-dashed p-3"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M22 12h-6l-2 3h-4l-2-3H2" />
              <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
            </svg>
          </div>
          <div className="text-text font-medium">
            {(block as any).empty?.title
              ? getLocalizedText((block as any).empty.title, locale, t)
              : t('common.noData') !== 'common.noData'
                ? t('common.noData')
                : 'No data'}
          </div>
          {(block as any).empty?.description && (
            <div className="text-text-2 text-sm">
              {getLocalizedText((block as any).empty.description, locale, t)}
            </div>
          )}
          {(block as any).empty?.action && (
            <button
              type="button"
              data-testid="table-empty-cta"
              onClick={() => {
                void executeSimpleWorkbenchAction(runtime, (block as any).empty.action).catch(
                  (error) => {
                    console.error('[TableBlockRenderer] empty action failed:', error);
                  },
                );
              }}
              className="bg-accent hover:bg-accent-hover rounded-control mt-1 px-4 py-2 text-white"
            >
              {getLocalizedText((block as any).empty.action.label, locale, t)}
            </button>
          )}
        </div>
      )}
      {pagination}
    </>
  );
};

/** Panel headings use the standard toolbar dispatcher and the same runtime context. */
export const TableBlockRenderer: React.FC<TableBlockRendererProps> = ({ block, runtime }) => {
  useRuntimeStateSubscription(runtime);
  const source = typeof block.dataSource === 'string' ? block.dataSource : undefined;
  useDataSourceSubscription(runtime, block.table?.showTitle ? source : undefined);
  const context = runtime.getContext();
  const locale = context.locale || 'zh-CN';
  const t = context.t || ((key: string) => key);
  const title = block.table?.showTitle
    ? runtime
        .getEvaluator()
        .evaluateTemplate(getLocalizedText(block.title || '', locale, t), context)
    : '';
  const sourceState = readDataSourceState(runtime, source);
  const rows = readDataSourceRows(runtime, source);
  const showCount =
    block.table?.selection?.presentation === 'navigation' &&
    !sourceState?.error &&
    !sourceState?.loading;
  return (
    <div style={block.table?.minHeight ? { minHeight: block.table.minHeight } : undefined}>
      {block.table?.showTitle && (
        <div
          className="border-border flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4"
          data-testid="table-panel-heading"
        >
          <h2 className="text-text min-w-0 text-sm font-semibold break-words">
            {String(title ?? '')}
          </h2>
          {showCount && (
            <span className="text-text-3 text-xs">
              {getLocalizedText(
                { 'zh-CN': `共 ${rows.length} 个`, en: `${rows.length} total` },
                locale,
                t,
              )}
            </span>
          )}
          {block.buttons?.length ? (
            <ToolbarBlockRenderer
              block={{
                id: `${block.id}_heading_actions`,
                blockType: 'toolbar',
                buttons: block.buttons,
              }}
              runtime={runtime}
            />
          ) : null}
        </div>
      )}
      <TableBlockBodyRenderer block={block} runtime={runtime} />
    </div>
  );
};

export default TableBlockRenderer;
