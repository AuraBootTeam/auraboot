import { defaultHighlights } from './defaultHighlights';
import { fieldPresentation } from '../fieldPresentation';
import { RecordReport } from '../RecordReport';
import { WorkspaceRecordSection } from '../detail/WorkspaceRecordSection';
import { useCallback, useEffect, useState } from 'react';
import { get } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import { BlockRenderer } from '@auraboot/runtime-kernel';
import { DynamicField } from '~/routes/_shared/DynamicField';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import { ContributedSubTableViewer as SubTableViewer, LazyContributedComponent } from '~/framework/extensions/contributed-components';
import { EmbeddedListBlockRenderer } from '~/framework/meta/rendering/blocks/EmbeddedListBlockRenderer';
import { MonthlyGridViewer } from '~/framework/meta/rendering/blocks/MonthlyGridViewer';
import { FieldHistoryViewer } from '~/framework/meta/rendering/blocks/FieldHistoryViewer';
import {
  ActivityTimeline,
  resolveBusinessActivityDataSource,
} from '~/framework/meta/rendering/blocks/ActivityTimeline';
import { DataSourcePagination } from '~/framework/meta/rendering/blocks/useTableBlockPagination';
import { RecordComments } from '~/framework/meta/rendering/blocks/RecordComments';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import type { BlockConfig, DataSourceConfig, FieldConfig } from '~/framework/meta/schemas/types';
import { useTimezone } from '~/contexts/TimezoneContext';
import { useAuth } from '~/contexts/AuthContext';
import type { RecordData } from './detailPageTypes';
import {
  resolveDetailSectionIcon,
  getDetailValueTone,
  resolveSettingsCardField,
  resolveSettingsCardDisplayValue,
} from './detailFieldDisplay';
import { getByDataPath, readDetailRecordField } from './detailRecordRequests';
import { extractBlockDataRows, prepareDetailRuntimeBlock } from './detailBlockValues';
import { resolveSubTableDataSourceConfig } from './detailLayoutValues';
import { DataPathTable } from './DataPathTable';
import { detailSectionIsEmpty, detailSectionEmptyText } from './detailSectionEmpty';

// A polymorphic link has no fixed refTarget. Resolve only the displayed pair
// under the viewer's permissions and never fall back to its storage keys.
function RelatedRecordLabel({ model, pid, children }: {
  model: string;
  pid: string;
  children: (label: string) => React.ReactNode;
}) {
  const [label, setLabel] = useState('—');
  useEffect(() => {
    let active = true;
    void get<Record<string, unknown>>(`/api/dynamic/${model}/${pid}`).then((response) => {
      if (!active || !ResultHelper.isSuccess(response) || !response.data) return;
      const data = response.data;
      const key = Object.keys(data).find((k) => /^(?:[a-z0-9_]+_)?(?:name|title)$/.test(k));
      const value = key && data[key];
      if (typeof value === 'string' && value.trim()) setLabel(value);
    }).catch(() => { /* Keep the placeholder for unavailable related records. */ });
    return () => { active = false; };
  }, [model, pid]);
  return children(label);
}

/**
 * DetailBlockRenderer - renders a single block within the detail page
 */
export function DetailBlockRenderer({
  displayedTitleField,
  block,
  recordData,
  rawData,
  recordPid,
  token,
  locale,
  t,
  modelCode,
  evaluateEditableWhen,
  onDataChange,
  getDictItems,
  enrichField,
  runtime,
  schemaDataSources,
  dataSourceManager,
}: {
  displayedTitleField?: string;
  block: BlockConfig;
  recordData: RecordData;
  rawData?: any;
  recordPid: string;
  token?: string;
  locale: string;
  t: (key: string) => string;
  modelCode?: string;
  evaluateEditableWhen?: (expr: string | undefined) => boolean;
  onDataChange?: () => void;
  getDictItems?: (
    code: string,
  ) => Array<{ value: string; label: string; extension?: Record<string, any> }>;
  enrichField?: (field: FieldConfig) => FieldConfig;
  runtime?: SchemaRuntime;
  schemaDataSources?: Record<string, DataSourceConfig>;
  dataSourceManager?: {
    getConfig: (id: string) => DataSourceConfig | undefined;
  };
}) {
  const { timezone, formats } = useTimezone();
  const { hasPermission: canReadBlock } = useAuth();
  const resolveModelFieldLabel = useCallback(
    (fieldCode: string): string => {
      if (modelCode) {
        const modelKey = `model.${modelCode}.${fieldCode}.label`;
        const modelLabel = t(modelKey);
        if (modelLabel && modelLabel !== modelKey) return modelLabel;
        const modelFieldKey = `field.${modelCode}.${fieldCode}.label`;
        const modelFieldLabel = t(modelFieldKey);
        if (modelFieldLabel && modelFieldLabel !== modelFieldKey) return modelFieldLabel;
      }
      const fieldKey = `field.${fieldCode}.label`;
      const fieldLabel = t(fieldKey);
      if (fieldLabel && fieldLabel !== fieldKey) return fieldLabel;
      return fieldCode;
    },
    [modelCode, t],
  );

  if (block.permissionCode && !canReadBlock(block.permissionCode)) return null;
  if (block.visibleWhen && evaluateEditableWhen && !evaluateEditableWhen(block.visibleWhen)) {
    return null;
  }

  if (block.blockType === 'report-embed')
    return <RecordReport block={block} record={recordData} recordPid={recordPid} locale={locale} />;
  if (block.blockType === 'form-section' || block.blockType === 'detail-section') {
    // dataPath binds this section to a nested object of the raw payload (e.g. a license's
    // latestHeartbeat); without it the section uses the unwrapped master record.
    const sectionDataPath = (block as any).dataPath as string | undefined;
    const sectionRecord = sectionDataPath
      ? getByDataPath(rawData, sectionDataPath) || {}
      : recordData;
    const displayVariant = String((block as any).extension?.displayVariant || '');
    if (displayVariant === 'object') {
      return (
        <WorkspaceRecordSection
          block={block}
          fields={(block.fields || [])
            .filter(
              (field) =>
                !field.visibleWhen ||
                !evaluateEditableWhen ||
                evaluateEditableWhen(field.visibleWhen),
            )
            .map((field) => {
              const labeled = field.label
                ? field
                : { ...field, label: resolveModelFieldLabel(field.field) };
              return enrichField ? enrichField(labeled) : labeled;
            })}
          record={sectionRecord}
          token={token}
          locale={locale}
          timezone={timezone}
          t={t}
          getDictItems={getDictItems}
        />
      );
    }
    if (block.blockType === 'detail-section' && displayVariant === 'settings-card') {
      const Icon = resolveDetailSectionIcon(block);
      const title = block.title ? getLocalizedText(block.title, locale, t) : '';
      const description = (block as any).description
        ? getLocalizedText((block as any).description, locale, t)
        : '';
      return (
        <section className="border-border bg-panel mb-4 overflow-hidden rounded-lg border shadow-sm">
          <div className="border-border bg-subtle flex items-start gap-3 border-b px-5 py-4">
            <div className="bg-status-blue-bg text-status-blue ring-status-blue/20 flex h-9 w-9 shrink-0 items-center justify-center rounded-md ring-1">
              <Icon className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="text-text text-base font-semibold">{title}</h3>
              {description ? <p className="text-text-2 mt-1 text-sm">{description}</p> : null}
            </div>
          </div>
          {block.fields && block.fields.length > 0 && (
            <div className="grid grid-cols-1 gap-3 p-4 sm:p-5 md:grid-cols-2">
              {block.fields.map((field: FieldConfig) => {
                const colSpan =
                  field.layout?.colSpan || field.colSpan || (field.span === 2 ? 12 : 6);
                const isFullWidth = colSpan >= 12 || field.span === 2 ||
                  (field.span == null && field.colSpan == null && field.layout?.colSpan == null && fieldPresentation(field) === 'wide');
                const resolvedField = resolveSettingsCardField(
                  field,
                  resolveModelFieldLabel,
                  enrichField,
                );
                const label = resolvedField.label
                  ? getLocalizedText(resolvedField.label as any, locale, t)
                  : field.field;
                const rawValue = sectionRecord
                  ? readDetailRecordField(sectionRecord, field.field)
                  : undefined;
                const fieldDisplayValue = sectionRecord
                  ? readDetailRecordField(sectionRecord, `${field.field}_display`)
                  : undefined;
                const valueText = resolveSettingsCardDisplayValue(
                  rawValue,
                  fieldDisplayValue,
                  resolvedField,
                  getDictItems,
                  timezone,
                  formats,
                );
                const isLongText = valueText.includes('\n') || valueText.length > 56;
                return (
                  <div
                    key={field.field}
                    data-testid={`form-field-${field.field}`}
                    className={`${isFullWidth ? 'md:col-span-2' : ''} border-border bg-panel ring-border min-w-0 rounded-md border px-4 py-3 ring-1`}
                  >
                    <div className="text-text-2 text-xs font-medium">{label}</div>
                    {isLongText ? (
                      <p className="text-text mt-2 text-sm leading-6 break-all whitespace-pre-line">
                        {valueText}
                      </p>
                    ) : (
                      <span
                        className={`mt-2 inline-flex w-fit max-w-full items-center rounded-md border px-2.5 py-1 text-sm font-medium break-all ${getDetailValueTone(valueText)}`}
                      >
                        {valueText}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      );
    }
    const sectionColumns = typeof (block as any).columns === 'number' ? (block as any).columns : 2;
    if (!Number.isInteger(sectionColumns) || sectionColumns < 1 || sectionColumns > 4) throw new Error('Detail section columns must be between one and four');
    const sectionGrid = ['md:grid-cols-1', 'md:grid-cols-2', 'md:grid-cols-3', 'md:grid-cols-4'][sectionColumns - 1];
    const highlights = !block.title && !sectionDataPath && !displayVariant && !block.columns
      ? defaultHighlights(block.fields ?? [])
      : [];
    // The masthead is hidden in print. Keep its plain identity in the printable section.
    const printIdentity = (block.fields ?? []).find(field =>
      displayedTitleField && field.field === displayedTitleField && field.readOnly &&
      field.dataType === 'string' && !field.component && !field.dictCode && !field.visibleWhen &&
      !block.title && !sectionDataPath && !displayVariant && !block.columns &&
      (block.fields?.length ?? 0) > 1);
    const properties = (block.fields ?? []).filter(field =>
      field !== printIdentity && !highlights.includes(field));
    const audit = highlights.length ? properties.filter(field => fieldPresentation(field) === 'audit') : [];
    const ordinary = properties.filter(field => !audit.includes(field));
    const renderProperty = (field: FieldConfig) => {
      const colSpan = field.layout?.colSpan || field.colSpan || (field.span === 2 ? 12 : 6);
      const isFullWidth = colSpan >= 12 || field.span === 2 ||
        (field.span == null && field.colSpan == null && field.layout?.colSpan == null && fieldPresentation(field) === 'wide');
      const resolvedField: FieldConfig = field.label
        ? field
        : { ...field, label: resolveModelFieldLabel(field.field) };
      const enrichedField = enrichField ? enrichField(resolvedField) : resolvedField;

      const renderValue = (value: unknown, displayValue?: unknown) => (
        <DynamicField
          field={enrichedField}
          value={value}
          displayValue={displayValue}
          onChange={() => {}}
          readOnly={true}
          locale={locale}
          getDictItems={getDictItems}
        />
      );
      const read = (key: string) => sectionRecord ? readDetailRecordField(sectionRecord, key) : undefined;
      const base = field.field.replace(/_(model|id)$/, '');
      const model = read(base + '_model');
      const pid = read(base + '_id');
      let content = renderValue(read(field.field), read(field.field + '_display'));
      if (base !== field.field && typeof model === 'string' && /^[a-z][a-z0-9_]{0,127}$/.test(model)
          && typeof pid === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(pid)
          && block.fields?.some((other) => other.field === base + (field.field.endsWith('_id') ? '_model' : '_id'))) {
        if (field.field.endsWith('_model')) {
          const key = `model.${model}._meta.label`;
          const label = t(key);
          content = renderValue(label && label !== key ? label : locale.startsWith('zh') ? '关联记录' : 'Related record');
        } else {
          content = (
            <RelatedRecordLabel key={model + pid} model={model} pid={pid}>
              {(label) => renderValue(label)}
            </RelatedRecordLabel>
          );
        }
      }
      return (
        <div
          key={field.field}
          data-testid={`form-field-${field.field}`}
          data-field-role={fieldPresentation(enrichedField)}
          className={highlights.includes(field) ? 'min-w-0' : `${isFullWidth ||
            (highlights.length && ordinary.length % 2 === 1 && field === ordinary[ordinary.length - 1])
            ? 'md:col-span-full' : ''} min-w-0 border-border border-b pb-3`}
        >
          {content}
        </div>
      );
    };
    const sectionIsEmpty = detailSectionIsEmpty(block.fields, sectionRecord);
    return (
      <section className="form-section record-surface border-border bg-panel border p-4 sm:p-6">
        {!sectionIsEmpty && highlights.length > 0 && (
          <div className="record-highlights" data-testid="record-highlights">
            {highlights.map(renderProperty)}
          </div>
        )}
        {(block.title || (!sectionDataPath && !displayVariant && (block.fields?.length ?? 0) > 4)) && (
          <h3 className="record-heading">
            {block.title ? getLocalizedText(block.title, locale, t) : locale.startsWith('zh') ? '记录详情' : 'Record details'}
          </h3>
        )}
        {sectionIsEmpty ? (
          // every field of this section is empty on this record: one line says so, instead of a
          // grid of labels over dashes that reads as a broken page
          <p
            className="text-text-2 flex items-center gap-2 text-sm"
            data-testid="detail-section-empty"
          >
            <svg className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h4m4 4H7a2 2 0 01-2-2V6a2 2 0 012-2h5.6a1 1 0 01.7.3l5.4 5.4a1 1 0 01.3.7V18a2 2 0 01-2 2z" />
            </svg>
            {detailSectionEmptyText(block, locale, t)}
          </p>
        ) : (
          block.fields && block.fields.length > 0 && (
            <div className={`record-properties grid grid-cols-1 gap-x-8 gap-y-4 ${sectionGrid}`}>
              {printIdentity && (
                <div className="hidden print:block">{renderProperty(printIdentity)}</div>
              )}
              {ordinary.map(renderProperty)}
              {audit.map(renderProperty)}
            </div>
          )
        )}
      </section>
    );
  }

  if (block.blockType === 'sub-table' && (block as any).dataPath) {
    // dataPath sub-table: render rows directly from a nested array of the raw payload
    // (e.g. a plan version's priceComponents / quotaTemplates returned by the aggregate
    // detail endpoint). No separate fetch; read-only.
    const rows = extractBlockDataRows(rawData, (block as any).dataPath);
    const columns = ((block as any).columns || []) as any[];
    return (
      <DataPathTable
        mobileCard={(block as any).mobileCard}
        title={block.title}
        columns={columns}
        rows={rows}
        locale={locale}
        t={t}
        getDictItems={getDictItems}
      />
    );
  }

  if (block.blockType === 'sub-table') {
    // Support both nested block.subTable and flat block-level properties
    const blockDataSource = resolveSubTableDataSourceConfig(
      (block as any).dataSource,
      schemaDataSources,
      dataSourceManager,
    );
    const subTableConfig =
      block.subTable ||
      ((block as any).modelCode || (block as any).foreignKey || (block as any).dataSource
        ? {
            childModel: (block as any).modelCode,
            parentField: (block as any).foreignKey,
            columns: (block as any).columns || [],
            toolbarActions: (block as any).toolbarActions,
            actions: (block as any).actions,
            readOnly: true,
            dataSource: blockDataSource,
          }
        : null);
    if (subTableConfig) {
      // Evaluate editableWhen condition against parent record
      const isEditable =
        !subTableConfig.readOnly &&
        (subTableConfig.editableWhen && evaluateEditableWhen
          ? evaluateEditableWhen(subTableConfig.editableWhen)
          : !subTableConfig.readOnly);

      return (
        <div
          className={
            (subTableConfig as any).presentation?.kind === 'collection'
              ? 'sub-table-section border-border bg-panel rounded-card border px-6 py-5'
              : 'sub-table-section'
          }
        >
          {block.title && (subTableConfig as any).presentation?.kind !== 'collection' && (
            <h3 className="record-heading">
              {getLocalizedText(block.title, locale, t)}
            </h3>
          )}
          <SubTableViewer
            config={
              (subTableConfig as any).presentation?.kind === 'collection'
                ? {
                    ...subTableConfig,
                    presentation: {
                      ...(subTableConfig as any).presentation,
                      title: block.title,
                    },
                  }
                : subTableConfig
            }
            parentRecordPid={recordPid}
            parentRecordData={recordData}
            token={token}
            locale={locale}
            t={t}
            isEditable={isEditable}
            onDataChange={onDataChange}
            runtime={runtime}
          />
        </div>
      );
    }
  }

  if (block.blockType === 'embedded-list') {
    return (
      <EmbeddedListBlockRenderer
        block={block}
        runtime={runtime}
        parentRecordPid={recordPid}
        parentRecordData={recordData}
        token={token}
      />
    );
  }

  if (block.blockType === 'activity-timeline') {
    // Activity API uses record PID, not numeric ID
    const pid = recordData?.pid || recordPid;
    const source = resolveBusinessActivityDataSource(
      block.businessDataSource ??
        block.dataSource ??
        (block.subTable && 'dataSource' in block.subTable
          ? block.subTable.dataSource
          : undefined),
    );
    return (
      <section>
        {block.title && (
          <h3 className="record-heading">
            {getLocalizedText(block.title, locale, t)}
          </h3>
        )}
        <ActivityTimeline
          modelCode={modelCode || ''}
          recordPid={String(pid)}
          token={token}
          locale={locale}
          t={t}
          businessDataSource={source}
          businessOnly={block.businessOnly}
          runtime={runtime}
          getDictItems={getDictItems}
          timezone={timezone}
          businessStateDictCode={block.businessStateDictCode}
          businessDetailFields={block.businessDetailFields}
          businessSnapshotFields={block.businessSnapshotFields}
          compact={block.compact ?? (block as any).extension?.density === 'compact'}
          previewLimit={block.previewLimit ?? (block as any).extension?.previewLimit}
          businessRecordMapping={block.businessRecordMapping}
          businessRecordLink={
            block.businessRecordLink?.permissionCode &&
            canReadBlock(block.businessRecordLink.permissionCode)
              ? block.businessRecordLink
              : undefined
          }
        />
        {runtime && typeof source === 'string' && block.timelinePagination && (
          <DataSourcePagination runtime={runtime} source={source} config={block.timelinePagination} />
        )}
      </section>
    );
  }

  if (block.blockType === 'record-comments') {
    const pid = recordData?.pid || recordPid;
    return (
      <RecordComments
        modelCode={modelCode || ''}
        recordPid={String(pid)}
        token={token}
        locale={locale}
        t={t}
      />
    );
  }

  if (block.blockType === 'field-history') {
    // Field audit queries are scoped to the public record PID.
    const auditRecordPid = recordData?.pid || recordPid;
    return (
      <section>
        {block.title && (
          <h3 className="record-heading">
            {getLocalizedText(block.title, locale, t)}
          </h3>
        )}
        <FieldHistoryViewer
          modelCode={modelCode || ''}
          recordPid={String(auditRecordPid)}
          token={token}
          locale={locale}
          t={t}
          compact={(block as any).extension?.density === 'compact'}
          fields={(block as any).extension?.fields}
          units={(block as any).extension?.units}
        />
      </section>
    );
  }

  if (block.blockType === 'workflow-panel') {
    return (
      <LazyContributedComponent
        contributionId="workflow-panel"
        unavailable={
          block.fields?.length ? (
            <DetailBlockRenderer
              block={{
                ...block,
                blockType: 'detail-section',
                readOnly: true,
                extension: { ...block.extension, displayVariant: 'object' },
              }}
              recordData={recordData}
              recordPid={recordPid}
              rawData={rawData}
              token={token}
              locale={locale}
              t={t}
              modelCode={modelCode}
              getDictItems={getDictItems}
              enrichField={enrichField}
              evaluateEditableWhen={evaluateEditableWhen}
            />
          ) : (
            <div role="status" className="rounded-lg border border-border bg-panel px-5 py-4 text-sm text-text-2">
              {locale.startsWith('zh')
                ? '当前环境未启用审批模块，请联系管理员启用后查看审批信息。'
                : 'The approval module is unavailable. Ask an administrator to enable it to view approval details.'}
            </div>
          )
        }
        block={block as any}
        record={recordData}
        recordPid={recordPid}
        onDataChange={onDataChange}
      />
    );
  }

  if (block.blockType === 'monthly-grid' && block.monthlyGrid) {
    return (
      <div className="monthly-grid-section">
        {block.title && (
          <h3 className="record-heading">
            {getLocalizedText(block.title, locale, t)}
          </h3>
        )}
        <MonthlyGridViewer
          config={block.monthlyGrid}
          parentRecordPid={recordPid}
          token={token}
          locale={locale}
          t={t}
        />
      </div>
    );
  }

  // G7 — unified fallback dispatch. Unknown block types fall through to the
  // BlockRenderer registry (chart / description / rich-text / divider /
  // stat-card / form / filters / etc.). Renders an "Unknown block type"
  // placeholder if no renderer is registered — NEVER silently null.
  if (runtime) {
    // Chart blocks fed by a record-scoped namedQuery need their ${record.*}/${recordPid}
    // params resolved here (the chart's runtime context does not carry the detail record).
    const dispatchBlock = prepareDetailRuntimeBlock(block, recordData, recordPid);
    return <BlockRenderer block={dispatchBlock} runtime={runtime} areaId="detail-tab" />;
  }

  // No runtime available — log and surface the miss so it's diagnosable.
  // eslint-disable-next-line no-console
  console.warn(
    `[DetailBlockRenderer] No runtime context; cannot dispatch blockType="${block.blockType}"`,
  );
  return (
    <div
      className="bg-status-amber-bg border-status-amber rounded border p-4"
      data-testid="detail-block-unknown"
    >
      <p className="text-status-amber">
        Unknown block type on detail page: <code>{String(block.blockType)}</code>
      </p>
    </div>
  );
}
