import type {
  BlockConfig,
  ButtonConfig,
  ColumnConfig,
  DataSourceConfig,
  UnifiedSchema,
} from '~/framework/meta/schemas/types';
import { DslMigrator } from '~/framework/meta/migration';

const DEFAULT_DSL_VERSION = '1.0.0';

const BUILTIN_VALUE_TYPES = new Set([
  'text',
  'boolean',
  'date',
  'datetime',
  'time',
  'currency',
  'tag',
  'progress',
  'image',
  'user_identity',
  'reference',
  'button',
  'url',
  'email',
  'color',
  'link',
]);

export interface PageSchemaDTO {
  pid?: string | null;
  pageKey: string;
  modelCode?: string | null;
  modelCategory?: string | null;
  name?: string | null;
  title?: string | Record<string, string> | null;
  description?: string | null;
  kind: string;
  commandCode?: string;
  /**
   * Convention-resolved CRUD command codes for this page's model, keyed by
   * operation type (create/update/delete). Server-attached so standard forms
   * route through the business command without per-page config or a URL param.
   */
  commands?: Record<string, string> | null;
  blocks?: any[];
  layout?: Record<string, any> | null;
  dataSources?: Record<string, DataSourceConfig> | null;
  linkageRules?: UnifiedSchema['linkageRules'] | null;
  profile?: string | null;
  schemaVersion?: number | null;
  metaInfo?: Record<string, unknown> | null;
  isTemplate?: boolean;
  extension?: Record<string, any>;
  runtime?: {
    source: 'PAGE_SCHEMA' | 'AUTHORING_RELEASE';
    releasePid?: string | null;
    channelVersion: number;
    sourceVersion: number;
    snapshotChecksum?: string | null;
    cacheKey: string;
  };
  rowVersion?: number | null;
  version?: number | null;
  'name:zh-CN'?: string;
  'name:en'?: string;
  'name:en-US'?: string;
}

function jsValue(value: unknown): string {
  return JSON.stringify(value);
}

function normalizeConditionExpression(condition: unknown): string | undefined {
  if (!condition) return undefined;
  if (typeof condition === 'string') return condition;

  if (typeof condition !== 'object') return undefined;

  const { field, operator, value } = condition as {
    field?: string;
    operator?: string;
    value?: unknown;
  };
  if (!field || !operator) return undefined;

  const fieldKey = jsValue(field);
  const subject = `(row?.[${fieldKey}] ?? record?.[${fieldKey}] ?? form?.[${fieldKey}])`;
  switch (operator) {
    case 'EQ':
    case 'eq':
      return `${subject} === ${jsValue(value)}`;
    case 'NE':
    case 'neq':
      return `${subject} !== ${jsValue(value)}`;
    case 'IN':
    case 'in':
      return `${jsValue(Array.isArray(value) ? value : [value])}.includes(${subject})`;
    case 'not_in':
    case 'NOT_IN':
      return `!${jsValue(Array.isArray(value) ? value : [value])}.includes(${subject})`;
    default:
      return undefined;
  }
}

function resolveTitle(pageSchemaDTO: PageSchemaDTO): string | Record<string, string> {
  if (pageSchemaDTO.title) return pageSchemaDTO.title;
  if (pageSchemaDTO.name) return pageSchemaDTO.name;

  const zhCN = pageSchemaDTO['name:zh-CN'];
  const enUS = pageSchemaDTO['name:en-US'] || pageSchemaDTO['name:en'];
  if (zhCN || enUS) {
    return {
      ...(zhCN && { 'zh-CN': zhCN }),
      ...(enUS && { 'en-US': enUS }),
    };
  }

  return pageSchemaDTO.pageKey;
}

function normalizeDataSourceConfig(dataSource: Record<string, any>): DataSourceConfig {
  const method =
    typeof dataSource.method === 'string' ? dataSource.method.toLowerCase() : dataSource.method;
  return {
    ...dataSource,
    ...(method && { method }),
    ...(dataSource.kind && !dataSource.type && { type: dataSource.kind }),
    ...(dataSource.url && !dataSource.endpoint && { endpoint: dataSource.url }),
  };
}

function normalizeDataSourceMap(
  dataSources?: Record<string, DataSourceConfig> | null,
): Record<string, DataSourceConfig> {
  if (!dataSources) return {};

  return Object.fromEntries(
    Object.entries(dataSources).map(([id, source]) => [
      id,
      {
        ...normalizeDataSourceConfig(source as Record<string, any>),
        id: (source as Record<string, any>).id || id,
      },
    ]),
  );
}

function normalizeButton(button: ButtonConfig): ButtonConfig {
  const result: ButtonConfig = { ...button };
  if (result.preset === 'refresh' && !result.code) {
    result.code = 'refresh';
    result.label = result.label ?? { 'zh-CN': '刷新', 'en-US': 'Refresh' };
  }

  const visibleWhen = normalizeConditionExpression((result as any).visibleWhen);
  if (visibleWhen) {
    result.visibleWhen = visibleWhen;
  }

  if (result.confirmMessageKey && !result.confirm) {
    result.confirm = result.confirmMessageKey;
  }

  // Fold legacy commandCode/navigateTo into the canonical action object when the
  // button has no action OR carries a legacy form-persist string verb. The persist
  // verbs (save/submit/create/update) have no ActionRegistry handler, so without
  // folding they would lose their commandCode (deleted below) and fall through to an
  // unregistered builtin action — breaking every dynamic-model form submit. Other
  // string verbs (edit/view/delete/cancel/back) are registered registry actions and
  // are left untouched.
  const legacyVerb = typeof result.action === 'string' ? result.action.toLowerCase() : null;
  const isFormPersistVerb =
    legacyVerb !== null && ['save', 'submit', 'create', 'update'].includes(legacyVerb);
  if (!result.action || isFormPersistVerb) {
    if (result.commandCode && result.navigateTo) {
      result.action = {
        type: 'navigate',
        to: result.navigateTo,
        command: result.commandCode,
      };
    } else if (result.commandCode) {
      result.action = {
        type: 'command',
        command: result.commandCode,
      };
    } else if (result.navigateTo) {
      result.action = {
        type: 'navigate',
        to: result.navigateTo,
      };
    } else if (result.events?.onClick?.handler) {
      result.action = {
        type: 'flow',
        handler: result.events.onClick.handler,
      };
    }
  }

  delete (result as any).confirmMessageKey;
  delete (result as any).commandCode;
  delete (result as any).navigateTo;

  return result;
}

function normalizeColumn(column: ColumnConfig): ColumnConfig {
  const result: ColumnConfig = { ...column };
  const valueType = result.valueType;

  if (typeof valueType === 'string' && valueType && !BUILTIN_VALUE_TYPES.has(valueType)) {
    (result as any).cellRenderer = (result as any).cellRenderer || valueType;
    delete (result as any).valueType;
  }

  if (Array.isArray(result.buttons)) {
    result.buttons = result.buttons.map(normalizeButton);
  }

  return result;
}

function normalizeColumns(columns: unknown): unknown {
  if (!Array.isArray(columns)) return columns;
  return columns.map((column) => normalizeColumn(column as ColumnConfig));
}

function isRecursiveRuntimeRoot(block: Record<string, any>, kind: string): boolean {
  if (!block || typeof block !== 'object') return false;
  if (!Array.isArray(block.blocks)) return false;
  return block.blockType === kind || block.blockType === 'composite';
}

function normalizeRecursiveBlocksForLegacyRuntime(kind: string, blocks: unknown): BlockConfig[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((block) => {
    if (!block || typeof block !== 'object') return [];
    const typedBlock = block as Record<string, any>;
    if (isRecursiveRuntimeRoot(typedBlock, kind)) {
      return normalizeRecursiveBlocksForLegacyRuntime(kind, typedBlock.blocks);
    }
    if (Array.isArray(typedBlock.blocks)) {
      return [normalizeRecursiveBlockForLegacyRuntime(typedBlock) as BlockConfig];
    }
    return [typedBlock as BlockConfig];
  });
}

function normalizeRecursiveBlockForLegacyRuntime(block: Record<string, any>): Record<string, any> {
  if (block.blockType === 'form-section' || block.blockType === 'detail-section') {
    // A recursive container may contain already-flat sections.
    if (!Array.isArray(block.blocks) && Array.isArray(block.fields)) return block;
    const { blocks: childBlocks, props, ...rest } = block;
    return {
      ...rest,
      ...(props && typeof props === 'object' ? props : {}),
      fields: Array.isArray(childBlocks)
        ? childBlocks
            .filter((child) => child?.blockType === 'field')
            .map((child) => normalizeRecursiveFieldRef(child))
        : [],
    };
  }

  if (block.blockType === 'filter-bar') {
    const { blocks: childBlocks, props, ...rest } = block;
    return {
      ...rest,
      ...(props && typeof props === 'object' ? props : {}),
      blockType: 'filters',
      fields: Array.isArray(childBlocks)
        ? childBlocks
            .filter((child) => child?.blockType === 'filter-field')
            .map((child) => normalizeRecursiveFieldRef(child))
        : [],
    };
  }

  if (block.blockType === 'table') {
    const { blocks: childBlocks, props, ...rest } = block;
    return {
      ...rest,
      ...(props && typeof props === 'object' ? props : {}),
      columns: Array.isArray(childBlocks)
        ? childBlocks
            .filter((child) => child?.blockType === 'column')
            .map((child) => normalizeRecursiveColumnRef(child))
        : block.columns,
    };
  }

  if (block.blockType === 'action-bar') {
    const { blocks: childBlocks, props, region, ...rest } = block;
    return {
      ...rest,
      ...(props && typeof props === 'object' ? props : {}),
      region,
      blockType: region === 'footer' ? 'form-buttons' : 'toolbar',
      buttons: Array.isArray(childBlocks)
        ? childBlocks
            .filter((child) => child?.blockType === 'action')
            .map((child) => normalizeRecursiveActionRef(child))
        : block.buttons,
    };
  }

  if (Array.isArray(block.blocks)) {
    return {
      ...block,
      blocks: block.blocks.map((child) =>
        child && typeof child === 'object' ? normalizeRecursiveBlockForLegacyRuntime(child) : child,
      ),
    };
  }

  return block;
}

function normalizeRecursiveFieldRef(block: Record<string, any>): Record<string, any> {
  const { blockType: _blockType, blocks: _blocks, props, layout, ...rest } = block;
  return {
    ...(props && typeof props === 'object' ? props : {}),
    ...rest,
    ...(layout && typeof layout === 'object' && typeof layout.span === 'number'
      ? { colSpan: layout.span }
      : {}),
  };
}

function normalizeRecursiveColumnRef(block: Record<string, any>): Record<string, any> {
  const { blockType: _blockType, blocks: _blocks, props, layout, ...rest } = block;
  return {
    ...(props && typeof props === 'object' ? props : {}),
    ...rest,
    ...(layout && typeof layout === 'object' && typeof layout.width === 'number'
      ? { width: layout.width }
      : {}),
  };
}

function normalizeRecursiveActionRef(block: Record<string, any>): Record<string, any> {
  const { blockType: _blockType, blocks: _blocks, props, actionType, ...rest } = block;
  return {
    ...(props && typeof props === 'object' ? props : {}),
    ...rest,
    ...(actionType && !props?.action && { action: actionType }),
  };
}

function normalizeBlock(
  block: BlockConfig,
  dataSources: Record<string, DataSourceConfig>,
): BlockConfig {
  const result: BlockConfig = { ...block };
  const visibleWhen = normalizeConditionExpression((result as any).visibleWhen);
  if (visibleWhen) {
    result.visibleWhen = visibleWhen;
  }

  if (
    result.dataSource &&
    typeof result.dataSource === 'object' &&
    !Array.isArray(result.dataSource)
  ) {
    const source = normalizeDataSourceConfig(result.dataSource as Record<string, any>);
    const id = source.id || `${result.id}_dataSource`;
    dataSources[id] = { ...source, id };
    result.dataSource = id;
  }

  if (Array.isArray(result.buttons)) {
    result.buttons = result.buttons.map(normalizeButton);
  }

  if (Array.isArray(result.rowActions)) {
    result.rowActions = result.rowActions.map(normalizeButton);
  }

  if (Array.isArray(result.columns)) {
    result.columns = normalizeColumns(result.columns) as ColumnConfig[];
  }

  if (result.table) {
    const tableDataSource = (result.table as any).dataSource;
    let normalizedTableDataSource = tableDataSource;
    if (tableDataSource && typeof tableDataSource === 'object' && !Array.isArray(tableDataSource)) {
      const source = normalizeDataSourceConfig(tableDataSource);
      const id = source.id || `${result.id}_table_dataSource`;
      dataSources[id] = { ...source, id };
      normalizedTableDataSource = id;
    }
    const tableColumns = Array.isArray(result.table.columns)
      ? result.table.columns
      : result.columns;
    const tableRowActions = Array.isArray(result.table.rowActions)
      ? result.table.rowActions.map(normalizeButton)
      : result.table.rowActions;

    result.table = {
      ...result.table,
      dataSource: normalizedTableDataSource,
      ...(Array.isArray(tableColumns)
        ? { columns: normalizeColumns(tableColumns) as ColumnConfig[] }
        : {}),
      rowActions: tableRowActions,
    };
    if (!Array.isArray(result.rowActions) && Array.isArray(tableRowActions)) {
      result.rowActions = tableRowActions;
    }
  }

  if (result.subTable?.columns) {
    result.subTable = {
      ...result.subTable,
      columns: normalizeColumns(result.subTable.columns) as ColumnConfig[],
      toolbarActions: Array.isArray(result.subTable.toolbarActions)
        ? result.subTable.toolbarActions.map(normalizeButton)
        : result.subTable.toolbarActions,
      actions: Array.isArray(result.subTable.actions)
        ? result.subTable.actions.map(normalizeButton)
        : result.subTable.actions,
    };
  }

  if (Array.isArray(result.tabs)) {
    result.tabs = result.tabs.map((tab: any) =>
      Array.isArray(tab.blocks)
        ? {
            ...tab,
            blocks: tab.blocks.map((child: BlockConfig) => normalizeBlock(child, dataSources)),
          }
        : tab,
    ) as any;
  }

  return result;
}

export function canonicalizePageSchemaDto(pageSchemaDTO: PageSchemaDTO): UnifiedSchema {
  const raw: Record<string, any> = {
    id: pageSchemaDTO.pid || pageSchemaDTO.pageKey,
    version: DEFAULT_DSL_VERSION,
    kind: pageSchemaDTO.kind,
    title: resolveTitle(pageSchemaDTO),
    name: pageSchemaDTO.name,
    blocks: normalizeRecursiveBlocksForLegacyRuntime(
      pageSchemaDTO.kind,
      pageSchemaDTO.blocks || [],
    ),
    layout: pageSchemaDTO.layout || { type: 'stack' },
    dataSources: pageSchemaDTO.dataSources || undefined,
    linkageRules: pageSchemaDTO.linkageRules ?? undefined,
    profile: pageSchemaDTO.profile || 'admin',
    schemaVersion: pageSchemaDTO.schemaVersion ?? undefined,
    pageKey: pageSchemaDTO.pageKey,
    commandCode: pageSchemaDTO.commandCode,
    ...(pageSchemaDTO.modelCode && { modelCode: pageSchemaDTO.modelCode }),
    ...(pageSchemaDTO.modelCategory && { modelCategory: pageSchemaDTO.modelCategory }),
    ...(pageSchemaDTO.description && { description: pageSchemaDTO.description }),
    ...(pageSchemaDTO.extension?.dataSource && {
      dataSource: pageSchemaDTO.extension.dataSource,
    }),
    ...(pageSchemaDTO.extension?.options && {
      options: pageSchemaDTO.extension.options,
    }),
    ...(pageSchemaDTO.extension && { extension: pageSchemaDTO.extension }),
    ...(pageSchemaDTO.runtime && { runtime: pageSchemaDTO.runtime }),
  };

  const migrated = DslMigrator.migrate(raw);
  const dataSources: Record<string, DataSourceConfig> = normalizeDataSourceMap(
    migrated.dataSources,
  );
  const blocks = Array.isArray(migrated.blocks)
    ? migrated.blocks.map((block: BlockConfig) => normalizeBlock(block, dataSources))
    : [];

  return {
    ...migrated,
    id: migrated.id || pageSchemaDTO.pid || pageSchemaDTO.pageKey,
    version: migrated.version || DEFAULT_DSL_VERSION,
    blocks,
    ...(Object.keys(dataSources).length > 0 && { dataSources }),
    layout: migrated.layout || { type: 'stack' },
    // Carry the server-resolved convention CRUD command map straight from the
    // DTO (it is not part of the DSL migrator surface).
    ...(pageSchemaDTO.commands && { commands: pageSchemaDTO.commands }),
  } as UnifiedSchema;
}

export const PAGE_DSL_BUILTIN_VALUE_TYPES = BUILTIN_VALUE_TYPES;
