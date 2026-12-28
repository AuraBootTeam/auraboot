import type { NamedQueryExecuteRequest } from './namedQueryService';
import type { QueryBuilderRequest } from './queryBuilderService';

export interface HelperBlock {
  blockType: string;
  props?: Record<string, unknown>;
  dataSource?: Record<string, unknown>;
}

export function hasExecutableHelperDataSource({ dataSource }: HelperBlock): boolean {
  if (!dataSource || dataSource.executionMode === 'preview') return false;
  const type = dataSource.type || dataSource.mode;
  if (type === 'static') return false;
  if (type === 'query-builder') return isRecord(dataSource.query);
  if (type === 'namedQuery' || type === 'named-query') return true;
  return (dataSource.executionMode === 'live' || dataSource.executeLive === true) &&
    Boolean(isRecord(dataSource.query) || dataSource.queryCode || dataSource.namedQueryCode ||
      dataSource.namedQuery || dataSource.code);
}

export interface RuntimeHelperBlockData {
  source?: string;
  description?: string;
  feedback?: string;
  suggestedFields?: Array<{ field: string; label: string; value: string }>;
  status?: string;
  assignee?: string;
  dueAt?: string;
  actions?: Array<{ label: string; actionType: string }>;
  items?: Array<{ actor: string; action: string; time: string; description: string }>;
  entries?: Array<{ field: string; from: string; to: string; changedBy: string }>;
  emptyText?: string;
}

export function normalizeQueryRequest(block: HelperBlock): QueryBuilderRequest | null {
  const dataSource = block.dataSource;
  if (!dataSource || !isRecord(dataSource.query)) return null;

  const query = dataSource.query;
  const modelCode =
    getStringProp(query.modelCode) ||
    getStringProp(dataSource.modelCode) ||
    getStringProp(dataSource.model);
  if (!modelCode) throw new Error('Widget query requires modelCode');

  const request: QueryBuilderRequest = { modelCode };
  const fields = getStringArray(query.fields);
  const groupBy = getStringArray(query.groupBy);
  const sortField = getStringProp(query.sortField);
  const sortOrder = query.sortOrder === 'asc' || query.sortOrder === 'desc' ? query.sortOrder : '';
  const limit = getFiniteNumber(query.limit);

  if (fields.length) request.fields = fields;
  if (Array.isArray(query.filters)) request.filters = query.filters as QueryBuilderRequest['filters'];
  if (groupBy.length) request.groupBy = groupBy;
  if (Array.isArray(query.aggregations)) {
    request.aggregations = query.aggregations as QueryBuilderRequest['aggregations'];
  }
  if (sortField) request.sortField = sortField;
  if (sortOrder) request.sortOrder = sortOrder;
  if (typeof limit === 'number') request.limit = limit;

  return request;
}

export function normalizeNamedQueryRequest(block: HelperBlock): { code: string; request: NamedQueryExecuteRequest; shape: { fields: string[]; groupBy: string[] } } | null {
  const dataSource = block.dataSource;
  if (!dataSource) return null;

  const dataSourceType = getStringProp(dataSource.type) || getStringProp(dataSource.mode);
  if (dataSourceType === 'query-builder' || dataSourceType === 'static') return null;
  const queryCode =
    getStringProp(dataSource.queryCode) ||
    getStringProp(dataSource.namedQueryCode) ||
    getStringProp(dataSource.namedQuery) ||
    getStringProp(dataSource.code);
  const isNamedQuery =
    dataSourceType === 'namedQuery' || dataSourceType === 'named-query' || Boolean(queryCode);
  if (!isNamedQuery) return null;
  if (!queryCode) throw new Error('Widget named query requires queryCode');

  const request: NamedQueryExecuteRequest = {
    page:
      getPositiveInteger(dataSource.page) ??
      getPositiveInteger(dataSource.pageNum) ??
      1,
    size:
      getPositiveInteger(dataSource.size) ??
      getPositiveInteger(dataSource.pageSize) ??
      getPositiveInteger(dataSource.limit) ??
      20,
    executeQuery: true,
  };
  const parameters =
    getRecordPropOrUndefined(dataSource.parameters) ?? getRecordPropOrUndefined(dataSource.params);
  if (parameters) request.parameters = parameters;
  if (dataSource.whereConditions !== undefined) request.whereConditions = dataSource.whereConditions;
  if (dataSource.orderConditions !== undefined) request.orderConditions = dataSource.orderConditions;
  const timeoutSeconds = getPositiveInteger(dataSource.timeoutSeconds);
  if (timeoutSeconds) request.timeoutSeconds = timeoutSeconds;

  return {
    code: queryCode,
    request,
    shape: {
      fields: getStringArray(dataSource.fields),
      groupBy: getStringArray(dataSource.groupBy),
    },
  };
}

export function mapRowsToHelperBlockData(
  block: HelperBlock,
  rows: Record<string, unknown>[],
  source: string,
): RuntimeHelperBlockData {
  if (block.blockType === 'ai-fill-banner') {
    return {
      source,
      suggestedFields: rows.flatMap((row, index) => {
        if ([row.value, row.suggestion, row.suggestedValue, row.suggestedvalue,
          row.generatedValue, row.generatedvalue].every(value => value == null)) return [];
        const field =
          formatCell(row.field) ||
          formatCell(row.fieldCode) ||
          formatCell(row.fieldcode) ||
          formatCell(row.code) ||
          `field_${index + 1}`;
        const label =
          formatCell(row.label) ||
          formatCell(row.fieldLabel) ||
          formatCell(row.fieldlabel) ||
          field;
        const value = formatCell(
          row.value ??
            row.suggestion ??
            row.suggestedValue ??
            row.suggestedvalue ??
            row.generatedValue ??
            row.generatedvalue,
        );
        return field || label || value ? [{ field, label, value }] : [];
      }),
      description: getFirstRowString(rows, 'description'),
      feedback: getFirstRowString(rows, 'feedback'),
      emptyText: rows.length ? undefined : getStringProp(block.props?.emptyText) || 'No suggestions',
    };
  }

  if (block.blockType === 'workflow-panel') {
    const firstRow = rows[0] ?? {};
    return {
      source,
      status: formatCell(firstRow.status ?? firstRow.state),
      description: formatCell(firstRow.description ?? firstRow.summary),
      assignee: formatCell(firstRow.assignee ?? firstRow.owner ?? firstRow.handler),
      dueAt: formatCell(firstRow.dueAt ?? firstRow.dueat ?? firstRow.due_at ?? firstRow.deadline),
      emptyText: rows.length
        ? undefined
        : getStringProp(block.props?.emptyText) || 'No workflow tasks',
      actions: resolveHelperActions(firstRow.actions).concat(
        rows.flatMap((row) => {
          const label = formatCell(row.actionLabel ?? row.actionlabel ?? row.label ?? row.action);
          const actionType = formatCell(row.actionType ?? row.actiontype ?? row.type ?? row.code);
          return label ? [{ label, actionType }] : [];
        }),
      ),
    };
  }

  if (block.blockType === 'activity-timeline') {
    return {
      source,
      items: rows.flatMap((row) => {
        const action = formatCell(row.action ?? row.title ?? row.event);
        if (!action) return [];
        return [
          {
            actor: formatCell(row.actor ?? row.user ?? row.operator),
            action,
            time: formatCell(row.time ?? row.createdAt ?? row.createdat ?? row.created_at),
            description: formatCell(row.description ?? row.detail ?? row.message),
          },
        ];
      }),
      emptyText: rows.length ? undefined : getStringProp(block.props?.emptyText) || 'No activity yet',
    };
  }

  if (block.blockType === 'field-history') {
    return {
      source,
      entries: rows.flatMap((row) => {
        const field = formatCell(row.field ?? row.fieldCode ?? row.fieldcode ?? row.label);
        if (!field) return [];
        return [
          {
            field,
            from: formatCell(row.from ?? row.oldValue ?? row.oldvalue ?? row.old_value),
            to: formatCell(row.to ?? row.newValue ?? row.newvalue ?? row.new_value),
            changedBy: formatCell(
              row.changedBy ?? row.changedby ?? row.changed_by ?? row.actor ?? row.user,
            ),
          },
        ];
      }),
      emptyText: rows.length ? undefined : getStringProp(block.props?.emptyText) || 'No field changes',
    };
  }

  return { source };
}

function getFirstRowString(rows: Record<string, unknown>[], key: string): string | undefined {
  const value = rows[0]?.[key];
  const text = formatCell(value);
  return text || undefined;
}

function resolveHelperActions(value: unknown): Array<{ label: string; actionType: string }> {
  const actions = normalizeRecordArray(value);
  return actions.flatMap((action) => {
    const label = formatCell(action.label ?? action.name ?? action.action);
    const actionType = formatCell(
      action.actionType ?? action.actiontype ?? action.type ?? action.code,
    );
    return label ? [{ label, actionType }] : [];
  });
}

function normalizeRecordArray(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => (isRecord(item) ? [item] : []));
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return normalizeRecordArray(parsed);
    } catch {
      return [];
    }
  }
  return [];
}

function getFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function getPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const integerValue = Math.floor(value);
  return integerValue > 0 ? integerValue : undefined;
}

export function getStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => (typeof item === 'string' ? [item] : []));
}

function getRecordPropOrUndefined(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getStringProp(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function formatCell(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}
