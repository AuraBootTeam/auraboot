import { RelatedPreview } from '../RelatedPreview';
import { fieldPresentation } from '../fieldPresentation';
import { formActionWidth, orderByFormRegion, renderBlockGroup } from '~/shared/designer/formBlockGrid';
import { FormPageOverlay } from './FormPageOverlay';
import { evaluateRuntimeVisibleWhen } from '~/shared/designer/formVisibility';
import { lazy, Suspense } from 'react';
import { RecordReport } from '../RecordReport';
import { resolveFormPresentation, formGridClass, formFieldSpanClass } from './formPresentation';
import { WorkspaceGuidance } from '../form/WorkspaceGuidance';
import { FormSection } from '../form/FormSection';
import { NativeFormWizardProvider, FormWizardActionGate } from '../../NativeFormWizardContext';
import { collectFormWizardIds } from '~/framework/meta/schemas/formSections';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import { DocumentTextIcon, ChevronLeftIcon } from '@heroicons/react/24/outline';
import { Link } from 'react-router';
import { DynamicPageUnavailable } from '../DynamicPageUnavailable';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import { evaluateCondition } from '~/framework/meta/runtime/expression/evaluator';
import { DataSourceProvider } from '~/framework/meta/contexts/DataSourceContext';
import { ComponentLoader } from '~/framework/meta/rendering/components/ComponentLoader';
import { BlockRenderer, BlockErrorBoundary } from '@auraboot/runtime-kernel';
import { DslFormFillProvider } from '~/framework/meta/rendering/DslFormFillContext';
import { deriveTestId, buttonTestId } from '~/framework/meta/rendering/utils/deriveTestId';
import { RestoreDraftBanner } from '~/framework/meta/rendering/pages/form/RestoreDraftBanner';
import { createFormFieldResolver } from './formFieldMetadata';
import {
  resolveFormButtonContent,
  resolveAuthoredButton,
  resolveActionType,
  shouldBypassFormSubmit,
  isFormButtonDisabled,
  canRenderFormButton,
  isFormAuthoringDenied,
  isPureCrudFormAuthoringDenied,
  resolveFormBackLink,
  resolveCreateSubTableEmptyState,
} from './formActions';
import type { useFormPageState } from './useFormPageState';
import type { useFormRecord } from './useFormRecord';
import type { useFormPageRuntime } from './useFormPageRuntime';
import type { useFormMetadata } from './useFormMetadata';
import type { useFormFields } from './useFormFields';
import type { useFormChildren } from './useFormChildren';
import type { useFormSubmission } from './useFormSubmission';

// Optional controls stay behind their rendering conditions, including embedded forms.
const DesignerSubTable = lazy(() => import('./DesignerSubTable'));
const FormQueryBlock = lazy(() => import('./FormQueryBlock'));
const FormRecordPanel = lazy(() => import('./FormRecordPanel'));
const SubTable = lazy(() => import('~/framework/meta/components/SubTable')
  .then(module => ({ default: module.SubTable })));
const SubTableViewer = lazy(() => import('~/framework/extensions/contributed-components')
  .then(module => ({ default: module.ContributedSubTableViewer })));
const FormFillReceipt = lazy(() => import('../form/FormFillReceipt')
  .then(module => ({ default: module.FormFillReceipt })));

type RenderFormPageViewArgs = Pick<
  ReturnType<typeof useFormPageState>,
  | 'schema'
  | 'tableName'
  | 'isEditMode'
  | 'onCancelOverride'
  | 'onSubmitOverride'
  | 'urlCommandCode'
  | 'summaryErrors'
  | 'fieldErrors'
  | 'fieldPermissions'
  | 'recordPid'
  | 'formData'
  | 'token'
  | 'sidebarWidth'
> &
  Pick<ReturnType<typeof useFormRecord>, 'mainRecordLoaded' | 'error' | 'loading' | 'submitting'> &
  Pick<
    ReturnType<typeof useFormPageRuntime>,
    | 'schemaFieldNames'
    | 'pageContext'
    | 'hasPermission'
    | 'dataSourceManager'
    | 'locale'
    | 't'
    | 'urlSeededModelCode'
    | 'runtime'
  > &
  Pick<
    ReturnType<typeof useFormMetadata>,
    'fieldMetaLoaded' | 'aiFill' | 'aiFields' | 'modelFields'
  > &
  Pick<
    ReturnType<typeof useFormFields>,
    | 'restorableDraft'
    | 'handleRestoreDraft'
    | 'discardDraft'
    | 'customBlockRuntime'
    | 'renderSmartField'
  > &
  Pick<
    ReturnType<typeof useFormChildren>,
    | 'subTableBlocks'
    | 'enhancedColumns'
    | 'subTableColumnsMap'
    | 'editDataLoaded'
    | 'subTableData'
    | 'setSubTableData'
  > &
  Pick<ReturnType<typeof useFormSubmission>, 'handleFormAction'> & {
    resolveField?: ReturnType<typeof createFormFieldResolver>;
    validateWizardStep: (blocks: readonly BlockConfig[]) => boolean;
  };

export function renderFormPageView({
  schema,
  mainRecordLoaded,
  schemaFieldNames,
  fieldMetaLoaded,
  tableName,
  pageContext,
  hasPermission,
  dataSourceManager,
  aiFill,
  isEditMode,
  locale,
  t,
  onCancelOverride,
  onSubmitOverride,
  urlCommandCode,
  summaryErrors,
  error,
  restorableDraft,
  handleRestoreDraft,
  discardDraft,
  urlSeededModelCode,
  runtime,
  aiFields,
  customBlockRuntime,
  fieldErrors,
  fieldPermissions,
  modelFields,
  resolveField = createFormFieldResolver(modelFields, schema?.modelCode || tableName, t, locale),
  renderSmartField,
  subTableBlocks,
  enhancedColumns,
  subTableColumnsMap,
  recordPid,
  formData,
  token,
  editDataLoaded,
  subTableData,
  setSubTableData,
  sidebarWidth,
  handleFormAction,
  validateWizardStep,
  loading,
  submitting,
}: RenderFormPageViewArgs) {
  // Null schema guard
  if (!schema) {
    return null;
  }

  // Extract form, sub-table, and button blocks
  const allBlocks = schema.blocks || [];

  const formBlocks = allBlocks.filter((block: any) => block.blockType === 'form-section');
  const layoutBlocks = allBlocks.filter((block: any) => block.blockType === 'tabs');
  const bodyTabs = layoutBlocks.filter((block: BlockConfig) => block.region !== 'header');
  // Respect a contiguous master/detail section declared ahead of secondary tabs.
  const tablesBeforeTabs = subTableBlocks.length > 0 && bodyTabs.length > 0 &&
    subTableBlocks.every((table: BlockConfig) => allBlocks.includes(table) &&
      allBlocks.indexOf(table) < allBlocks.indexOf(bodyTabs[0]));
  // Custom block support — surfaces blockType:"custom" entries that DSL
  // pages declare for visual companions to the form (e.g. position
  // ruler, designer panels). Rendered above the form-section blocks so
  // operators see the visualization first.
  const customBlocks = allBlocks.filter((block: any) => block.blockType === 'custom');
  // subTableBlocks computed via useMemo above (used for metadata fetching and rendering)
  const buttonBlock = allBlocks.find((block: any) => block.blockType === 'form-buttons');
  const effectiveButtonBlock = buttonBlock
    ? { ...buttonBlock, buttons: buttonBlock.buttons?.map(resolveAuthoredButton) }
    : null;
  // Field metadata decides the concrete widget type and its controlled-value adapter.
  // Rendering editable provisional controls before metadata resolves lets a fast user type into
  // a SmartInput that is then replaced by (for example) SmartNumberInput. Keep the form in one
  // explicit loading state until both record and field contracts are authoritative so values can
  // never live only in a provisional control's local state.
  const formInteractionReady = mainRecordLoaded && (schemaFieldNames.size === 0 || fieldMetaLoaded);

  // B-003 (DR-20260715-B-003): kind:form previously hard-coded form-section / tabs /
  // custom / form-buttons / sub-table and silently dropped every other top-level block —
  // an ai-fill-banner declared at the top of a form vanished. Dispatch the rest through
  // the kernel BlockRenderer (mirrors the ListPageContent / DetailPageContent G7 fallback);
  // unknown types surface a visible placeholder + console.warn instead of disappearing.
  const FORM_SPECIALIZED_BLOCK_TYPES = new Set<string>([
    'form-section',
    'tabs',
    'custom',
    'form-buttons',
    'report-embed',
    'sub-table',
  ]);
  const miscFormBlocks = allBlocks.filter(
    (block: any) => !FORM_SPECIALIZED_BLOCK_TYPES.has(block.blockType),
  );
  // Studio sections and companion blocks share a single authored grid.
  const studioBody = schema.extension?.designerRootId && miscFormBlocks.length
    ? orderByFormRegion<BlockConfig>(allBlocks.filter((block: BlockConfig) =>
        block.blockType === 'form-section' || miscFormBlocks.includes(block))
        .map((block: BlockConfig) => block.blockType === 'toolbar' && !block.region
          ? { ...block, region: 'toolbar' } : block))
    : undefined;
  const workspace = schema.extension?.presentation === 'workspace';
  const embedded = Boolean(onCancelOverride || onSubmitOverride);
  const presentation = resolveFormPresentation(schema.extension, embedded, {
    fieldCount: formBlocks.reduce(
      (count: number, block: any) => count + (block.fields?.length || 0),
      0,
    ),
    hasWideContent:
      subTableBlocks.length > 0 ||
      layoutBlocks.length > 0 ||
      miscFormBlocks.length > 0 ||
      customBlocks.length > 0,
  });
  const simpleSurface = !embedded && !workspace && !schema.extension?.formPresentation &&
    !schema.extension?.formWidth && !schema.layout?.span && formBlocks.length === 1 &&
    !layoutBlocks.length && !miscFormBlocks.length && !customBlocks.length && !subTableBlocks.length &&
    !formBlocks[0].title && !formBlocks[0].columns && !formBlocks[0].layout?.columns;
  const hasGuidance = presentation.guidance === 'aside' && Boolean(schema.extension?.formGuidance);
  const fixedActions = presentation.actions === 'fixed';
  const backLink = resolveFormBackLink(schema, tableName);
  const visible = (condition: unknown) => typeof condition === 'string'
    ? evaluateCondition(condition, pageContext)
    : evaluateRuntimeVisibleWhen(condition, formData);
  const activeButtons = (effectiveButtonBlock?.buttons || []).filter(
    (button: any) => !button.visibleWhen || visible(button.visibleWhen),
  );
  if (
    isFormAuthoringDenied(activeButtons, hasPermission) ||
    isPureCrudFormAuthoringDenied(
      schema,
      effectiveButtonBlock?.buttons || [],
      isEditMode,
      embedded || Boolean(urlCommandCode),
      hasPermission,
    )
  ) {
    return <DynamicPageUnavailable message="Access denied" />;
  }

  const sectionLinks = embedded || hasGuidance || layoutBlocks.length > 0 ? [] : formBlocks
    .filter((block: any) => block.title && block.id &&
      (!(block.visibleWhen ?? block.props?.visibleWhen) || visible(block.visibleWhen ?? block.props?.visibleWhen)))
    .map((block: any) => ({
      title: getLocalizedText(block.title, locale, t),
      target: (block.extension?.displayVariant || block.extension?.variant) === 'settings-card'
        ? 'settings-card-' + block.id : 'form-section-' + block.id,
    }));

  const renderFormSection = (block: any, blockIndex: number) => {
    // Check block visibility condition
    const condition = block.visibleWhen ?? block.props?.visibleWhen;
    if (condition && !visible(condition)) return null;
    const blockTitle = block.title ? getLocalizedText(block.title, locale, t) : '';
    const blockDescription = block.description
      ? getLocalizedText(block.description, locale, t)
      : '';
    const displayVariant = String(
      block.extension?.displayVariant || block.extension?.variant || '',
    );
    const isSettingsCard = displayVariant === 'settings-card';

    const fields = block.fields ?? [];
    const columns = block.columns ?? block.layout?.columns ?? presentation.columns;
    // Authored spans use twelfths. Preserve automatic grouping for legacy forms.
    const authoredGrid = fields.some((f: any) => f.span != null || f.colSpan != null);
    const canGroup = simpleSurface && presentation.columns === 2 && !block.extension &&
      (!block.layout || (block.layout.colSpan === 12 && (block.layout.rowSpan ?? 1) === 1 &&
        Object.keys(block.layout).every(k => ['colSpan', 'rowSpan'].includes(k)))) &&
      fields.length >= 6 && fields.length <= 12 && fields.every((f: any) =>
        !f.visibleWhen && !f.span && !f.colSpan && fieldPermissions?.[f.field] !== 'hidden' &&
        (!f.layout || (Object.keys(f.layout).every(k => ['colSpan','rowSpan'].includes(k)) &&
          (f.layout.rowSpan ?? 1) === 1 && (f.layout.colSpan === 6 ||
            (f.layout.colSpan === 12 && fieldPresentation(resolveField(f)) === 'wide')))));
    const role = (f: any) => fieldPresentation(resolveField(f));
    const links = canGroup ? fields.filter((f: any) => role(f) === 'relation') : [];
    const split = links.length >= 2 && links.length <= 4 && role(fields[0]) === 'default' &&
      fields.some((f:any)=>role(f)==='wide') && fields.some((f:any)=>role(f)==='date');
    const zh = locale.startsWith('zh');
    const groups = split ? [
      {title:zh?'基本信息':'Overview', fields: fields.filter((f:any)=>!['relation','date','numeric'].includes(role(f)))},
      {title:zh?'时间与数量':'Dates and quantities', fields:fields.filter((f:any)=>['date','numeric'].includes(role(f)))},
      {title:zh?'关联信息':'References', fields:links},
    ] : [{title:'', fields}];

    return (
      <FormSection
        key={block.id || `block-${blockIndex}`}
        surface={presentation.surface}
        density={presentation.density}
        title={blockTitle || (!simpleSurface && !embedded && !workspace && formBlocks.length === 1 && !layoutBlocks.length &&
          !block.extension?.collapsible && (block.fields?.length ?? 0) > 4
            ? (locale.startsWith('zh') ? '表单信息' : 'Form information') : '')}
        index={
          workspace && !block.extension?.collapsible
            ? String(blockIndex + 1).padStart(2, '0')
            : undefined
        }
        description={blockDescription}
        collapsible={(block.collapsible ?? block.extension?.collapsible) === true}
        defaultCollapsed={(block.defaultCollapsed ?? block.extension?.defaultCollapsed) === true}
        deferInitialMount
        hasError={(block.fields || []).some((field: any) => Boolean(fieldErrors[field.field]))}
        testId={
          isSettingsCard && block.id
            ? `settings-card-${block.id}`
            : `form-section-${block.id || blockIndex}`
        }
      >
        {/* Section Fields */}
        <div className={split ? 'record-groups' : undefined}>
          {groups.map((group,index) => (
            <div key={index} className={split ? 'record-group' : undefined}>
              {group.title && <h3 className="record-heading">{group.title}</h3>}
          <div
            style={typeof block.layout?.gap === 'number' ? { gap: block.layout.gap } : undefined}
            className={`grid ${authoredGrid ? 'grid-cols-1 @[32rem]/form:grid-cols-12' : formGridClass(columns)} ${presentation.density === 'compact' ? 'gap-x-4 gap-y-3' : 'gap-x-6 gap-y-4'} ${
              isSettingsCard ? 'p-4 sm:p-5' : ''
            }`}
          >
            {group.fields.map((rawField: any) => {
              // L1 SDK: skip hidden fields from external fieldPermissions
              const externalPerm = fieldPermissions?.[rawField.field];
              if (externalPerm === 'hidden') return null;

              let field = resolveField(rawField);

              // L1 SDK: apply external readonly permission override
              if (externalPerm === 'readonly') {
                field = { ...field, readOnly: true };
              }

              // Check field visibility condition
              if (field.visibleWhen) {
                const isVisible = visible(field.visibleWhen);
                if (!isVisible) return null;
                if (typeof field.visibleWhen !== 'string') field = { ...field, visibleWhen: undefined };
              }

              // Calculate column span based on field layout or DSL span
              const colSpan =
                field.layout?.colSpan || field.colSpan || (field.span === 1 || field.span === 2 ? field.span * 6 : field.span ?? (fieldPresentation(field) === 'wide' ? 12 : 6));
              const authoredSpan = rawField.colSpan ?? (
                rawField.span === 1 || rawField.span === 2 ? rawField.span * 6 : rawField.span
              ) ?? rawField.layout?.colSpan ?? (12 / columns);
              const fieldSpanClass = authoredGrid
                ? 'min-w-0 @[32rem]/form:[grid-column:span_var(--field-span)]'
                : formFieldSpanClass(colSpan, columns);

              return (
                <div
                  key={field.field}
                  data-testid={`form-field-${field.field}`}
                  data-ab-testid={deriveTestId(
                    'form',
                    schema?.modelCode || tableName,
                    'field',
                    field.field,
                  )}
                  style={authoredGrid ? {
                    '--field-span': Math.min(12, Math.max(1, Math.round(authoredSpan) || 12)),
                  } as React.CSSProperties : undefined}
                  data-field-role={fieldPresentation(field)} className={`relative ${fieldSpanClass}`}
                >
                  {aiFill.receipt?.applied?.[field.field] &&
                    Object.is(formData?.[field.field], aiFill.receipt.applied[field.field].after) && (
                    <span data-testid={`ai-applied-${field.field}`}
                      className="bg-accent-weak text-accent pointer-events-none absolute end-0 top-0 inline-flex rounded px-1.5 py-0.5 text-xs">
                      {locale.startsWith('zh') ? 'AI 已填入' : 'Filled by AI'}
                    </span>
                  )}
                  {renderSmartField(field)}
                </div>
              );
            })}
          </div>
          {split && index === 2 && isEditMode && recordPid && (
            <RelatedPreview key={recordPid} model={schema.modelCode || tableName} pid={recordPid} locale={locale} token={token || undefined} />
          )}
          </div>
        ))}
        </div>
      </FormSection>
    );
  };

  const renderContent = (block: BlockConfig, index: number): React.ReactNode => {
    if (block.blockType === 'form-section') return renderFormSection(block, index);
    const permission = block.props?.permissionCode;
    if (typeof permission === 'string' && permission && !hasPermission(permission)) return null;
    const ai = block.blockType === 'ai-fill-banner';
    const source = typeof block.dataSource === 'string' ? schema.dataSources?.[block.dataSource] : block.dataSource;
    const helper = source ? { ...block, dataSource: source } : block;
    if ((ai && source) ||
        ['activity-timeline', 'field-history', 'workflow-panel'].includes(block.blockType)) {
      return <Suspense key={block.id} fallback={null}>
        <FormQueryBlock block={helper} locale={locale}>
          {resolved => ai
            ? runtime && <BlockRenderer block={resolved} runtime={runtime} areaId="form-misc" />
            : <FormRecordPanel block={resolved} modelCode={schema.modelCode || tableName}
          recordPid={resolved === helper ? recordPid || undefined : undefined}
                record={formData} token={token || undefined} locale={locale} t={t} />}
        </FormQueryBlock>
      </Suspense>;
    }
    if (block.blockType === 'columns') {
      const columns = Math.max(1, Math.min(4, Number(block.layout?.columns) || 2));
      const gap = Math.max(0, Number(block.layout?.gap ?? 12));
      return (
        <section key={block.id} data-testid={`form-columns-${block.id}`}>
          {block.title && <h3 className="mb-2 font-semibold">{getLocalizedText(block.title, locale, t)}</h3>}
          <div className="grid grid-cols-1 md:grid-cols-[repeat(var(--columns),minmax(0,1fr))]"
            style={{ '--columns': columns, gap } as React.CSSProperties}>
            {block.blocks?.map(renderContent)}
          </div>
        </section>
      );
    }
    return runtime ? <BlockRenderer key={block.id} block={block} runtime={runtime} areaId="form-misc" /> : null;
  };

  const renderTabs = (blocks: BlockConfig[], testId: string) => runtime && blocks.length > 0 && (
    <div className="mt-5" data-testid={testId}>
      {renderBlockGroup<BlockConfig>(blocks, (block, blockIndex) => (
        <div key={block.id || `form-layout-${blockIndex}`}>
          {block.title && (
            <h3 className="mb-3 text-sm font-semibold">
              {getLocalizedText(block.title, locale, t)}
            </h3>
          )}
          <BlockRenderer
            block={block}
            runtime={runtime}
            areaId={`form-layout-${blockIndex}`}
          />
        </div>
      ), 'space-y-5')}
    </div>
  );
  const renderReports = (header: boolean) => formInteractionReady &&
    renderBlockGroup<BlockConfig>(allBlocks
      .filter(
        (block: any) =>
          block.blockType === 'report-embed' && (block.region === 'header') === header &&
          (!block.visibleWhen || evaluateCondition(block.visibleWhen, pageContext)),
      ), (block) => (
        <RecordReport
          key={block.id}
          block={block}
          record={formData}
          recordPid={recordPid}
          locale={locale}
        />
      ));

  return (
    <DataSourceProvider manager={dataSourceManager}>
      <NativeFormWizardProvider
        key={`${schema.pageKey || schema.modelCode}:${recordPid || 'create'}`}
        wizardIds={collectFormWizardIds(allBlocks, (condition) =>
          evaluateCondition(condition, pageContext),
        )}
        ready={formInteractionReady}
        submitting={loading || submitting}
        validateStep={validateWizardStep}
        renderStep={(blocks) =>
          blocks.map((block, index) => {
            if (block.visibleWhen && !evaluateCondition(block.visibleWhen, pageContext))
              return null;
            if (block.blockType === 'report-embed')
              return formInteractionReady ? (
                <RecordReport
                  key={block.id}
                  block={block}
                  record={formData}
                  recordPid={recordPid}
                  locale={locale}
                />
              ) : null;
            if (block.blockType === 'form-section') return renderFormSection(block, index);
            return runtime ? (
              <BlockRenderer key={block.id} block={block} runtime={runtime} areaId="form-wizard" />
            ) : null;
          })
        }
      >
        {/* B-003: give top-level blocks (ai-fill-banner) a working applyFields wired to formData. */}
        <DslFormFillProvider target={aiFill.target}>
          {/* Centered, width-capped form: full-width inputs stretched edge-to-edge on
          wide screens read as sparse and hurt scanability. max-w-6xl (~1152px) keeps
          a comfortable 2-column line length while staying roomy for sub-tables. */}
          <div
            className={
              embedded
                ? 'w-full min-w-0'
                : `mx-auto w-full min-w-0 px-4 py-6 sm:px-6 ${fixedActions ? 'pb-24' : ''} ${presentation.width === 'comfortable' ? 'max-w-4xl' : presentation.width === 'wide' ? 'max-w-6xl' : ''}`
            }
            style={!embedded && typeof schema.layout?.span === 'number'
              ? { width: `clamp(min(100%, 28rem), ${Math.max(1, Math.min(12, schema.layout.span)) * 100 / 12}%, 100%)` }
              : undefined}
            data-form-surface={simpleSurface ? (presentation.columns === 1 ? 'short' : 'standard') : undefined}
            data-testid={deriveTestId('form', schema?.modelCode || tableName, 'container')}
          >
            <div className="bg-transparent">
              {/* The embedding host owns its heading and navigation. */}
              {!embedded && (
                <div className="pt-1 pb-5">
                  <div className="flex items-center gap-3">
                    <span className="bg-accent-weak text-accent hidden size-10 shrink-0 items-center justify-center rounded-xl sm:flex">
                      <DocumentTextIcon className="size-6" aria-hidden />
                    </span>
                    <div>
                      <h2 className="text-text text-2xl font-semibold tracking-tight">
                        {getLocalizedText(
                          (isEditMode
                            ? schema.extension?.editTitle
                            : schema.extension?.createTitle) || schema.title,
                          locale,
                          t,
                        )}
                      </h2>
                      {schema.extension?.pageDescription && (
                        <p className="text-text-2 mt-2 text-xs">
                          {getLocalizedText(schema.extension.pageDescription, locale, t)}
                        </p>
                      )}
                    </div>
                    {onCancelOverride ? (
                      <button
                        type="button"
                        onClick={onCancelOverride}
                        data-testid="form-back-link"
                        className="text-text-2 hover:bg-hover ml-auto inline-flex shrink-0 items-center gap-1 rounded-control px-2 py-1.5 text-sm"
                      >
                        <ChevronLeftIcon className="size-4" aria-hidden />{t('action.back')}
                      </button>
                    ) : backLink ? (
                      <Link
                        to={backLink}
                        data-testid="form-back-link"
                        className="text-text-2 hover:bg-hover ml-auto inline-flex shrink-0 items-center gap-1 rounded-control px-2 py-1.5 text-sm"
                      >
                        <ChevronLeftIcon className="size-4" aria-hidden />{t('action.back')}
                      </Link>
                    ) : null}
                  </div>
                </div>
              )}

              <div
                className={
                  hasGuidance
                    ? 'grid min-w-0 grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_246px]'
                    : ''
                }
              >
                <div className="min-w-0">
                  {/* Error Summary */}
                  {summaryErrors.length > 0 ? (
                    <div
                      className="rounded-control bg-status-red-bg mx-6 mt-4 border border-red-200 p-4"
                      data-testid="form-error-summary"
                      role="alert"
                    >
                      <p className="text-sm font-medium text-red-700">
                        {locale.startsWith('zh')
                          ? (summaryErrors.length > 1 ? `请先修正以下 ${summaryErrors.length} 项问题` : '请先修正以下问题')
                          : 'Please correct the following before saving'}
                      </p>
                      <ul className="text-status-red mt-2 list-disc space-y-1 pl-5">
                        {summaryErrors.map((message) => (
                          <li key={message}>{message}</li>
                        ))}
                      </ul>
                    </div>
                  ) : error ? (
                    <div className="rounded-control bg-status-red-bg mx-6 mt-4 border border-red-200 p-4">
                      <p className="text-status-red">{error}</p>
                    </div>
                  ) : null}

                  {/* T10: restore-draft prompt — offered when a non-expired local draft
              differs from the initial create-form values. */}
                  {restorableDraft && (
                    <RestoreDraftBanner
                      savedAt={restorableDraft.savedAt}
                      locale={locale}
                      t={t}
                      onRestore={handleRestoreDraft}
                      onDiscard={discardDraft}
                    />
                  )}

                  {/* URL-prefill hint: shown when modelCode was seeded from ?modelCode=xxx */}
                  {urlSeededModelCode && !isEditMode && (
                    <div
                      className="rounded-control bg-accent-weak mx-6 mt-4 border border-blue-200 p-3"
                      data-testid="form-modelcode-prefill-hint"
                    >
                      <p className="text-accent text-sm">
                        {(
                          t('pageSchemaForm.modelCodePrefillHint') ||
                          `Creating from model "{modelCode}"`
                        ).replace('{modelCode}', urlSeededModelCode)}
                      </p>
                    </div>
                  )}

                  {renderReports(true)}
                  {/* Form Content - Using ComponentLoader Pattern */}
                  <form
                    className="space-y-4"
                    data-testid="dynamic-form"
                    onSubmit={(e) => e.preventDefault()}
                  >
                    {formInteractionReady && sectionLinks.length >= 3 && (
                      <nav aria-label={locale.startsWith('zh') ? '表单分组' : 'Form sections'}
                        className="bg-panel border-border sticky top-0 z-10 flex gap-1 overflow-x-auto rounded-card border p-1.5 shadow-sm">
                        {sectionLinks.map(({ title, target }: {title: string; target: string}) => (
                          <button key={target} type="button"
                            className="text-text-2 hover:bg-hover focus:bg-accent-weak focus:text-accent rounded-control shrink-0 px-3 py-2 text-sm font-medium"
                            onClick={event => {
                              const section = Array.from(event.currentTarget.form?.querySelectorAll<HTMLElement>('.form-section') ?? [])
                                .find(node => node.dataset.testid === target);
                              if (!section) return;
                              if (section instanceof HTMLDetailsElement) section.open = true;
                              section.scrollIntoView({ block: 'start' });
                            }}>{title}</button>
                        ))}
                      </nav>
                    )}
                    {!formInteractionReady ? (
                      <div
                        className="text-text-3 py-8 text-center text-sm"
                        data-testid="dynamic-form-loading"
                      >
                        {t('common.loading') || 'Loading...'}
                      </div>
                    ) : (
                      <>
                        {renderTabs(layoutBlocks.filter((block: BlockConfig) => block.region === 'header'), 'form-layout-header')}
                        {/* B-003: top-level non-whitelist blocks (ai-fill-banner etc.) via the kernel
                    BlockRenderer, rendered above the form so operators see them first. */}
                        {runtime && !studioBody &&
                          renderBlockGroup<BlockConfig>(miscFormBlocks, (block, idx) => (
                            <div
                              key={block.id || `misc-form-${idx}`}
                              data-block-id={block.id}
                              className="mb-4"
                            >
                              {renderContent(block, idx)}
                            </div>
                          ))}
                        {aiFill.receipt && (
                          <Suspense fallback={null}>
                            <FormFillReceipt
                              receipt={aiFill.receipt}
                              fields={aiFields}
                              t={t}
                              onUndo={aiFill.undo}
                              locale={locale}
                              currentValues={formData}
                              onReview={aiFill.reviewField}
                            />
                          </Suspense>
                        )}
                        {customBlocks.length > 0 &&
                          customBlocks.map((block: any) => {
                            // Honour DSL visibility condition (matches form-section behavior below).
                            if (
                              block.visibleWhen &&
                              !evaluateCondition(block.visibleWhen, pageContext)
                            ) {
                              return null;
                            }
                            // Missing component name → surface a visible error, mirroring
                            // BlockRenderer's pattern. Silent-null would hide DSL typos.
                            if (!block.component) {
                              return (
                                <BlockErrorBoundary
                                  key={block.id}
                                  blockType="custom"
                                  blockId={block.id}
                                >
                                  <div
                                    className="border-status-red bg-status-red-bg mb-5 rounded border p-4"
                                    data-block-id={block.id}
                                  >
                                    <p className="text-red-800">
                                      Custom block missing `component`: {block.id}
                                    </p>
                                  </div>
                                </BlockErrorBoundary>
                              );
                            }
                            return (
                              <BlockErrorBoundary
                                key={block.id}
                                blockType="custom"
                                blockId={block.id}
                              >
                                <div
                                  data-block-id={block.id}
                                  className={`block-custom mb-5 ${block.className || ''}`}
                                >
                                  {block.extension?.collapsible ? (
                                    <FormSection
                                      title={getLocalizedText(block.title, locale, t)}
                                      collapsible
                                      defaultCollapsed={block.extension.defaultCollapsed === true}
                                      testId={`custom-section-${block.id}`}
                                    >
                                      <ComponentLoader
                                        componentName={block.component}
                                        props={{
                                          block,
                                          runtime: customBlockRuntime,
                                        }}
                                      />
                                    </FormSection>
                                  ) : (
                                    <ComponentLoader
                                      componentName={block.component}
                                      props={{
                                        block,
                                        runtime: customBlockRuntime,
                                      }}
                                    />
                                  )}
                                </div>
                              </BlockErrorBoundary>
                            );
                          })}
                        {studioBody ? renderBlockGroup(studioBody, renderContent, 'space-y-5') : formBlocks.length > 0 && (
                          renderBlockGroup(formBlocks, renderFormSection, 'space-y-5')
                        )}
                        {!tablesBeforeTabs && renderTabs(bodyTabs, 'form-layout-blocks')}
                      </>
                    )}

                    {/* Sub-table blocks */}
                    {renderBlockGroup(subTableBlocks, (block: any, blockIndex: number) => {
                      const childModel = block.subTable?.childModel || (block as any).childModel;
                      const subTableConfig = block.subTable;
                      const source = typeof block.dataSource === 'string'
                        ? schema.dataSources?.[block.dataSource] : block.dataSource;
                      const hasCommands =
                        subTableConfig?.commands?.create || subTableConfig?.commands?.delete;
                      // Use enhanced columns (with proper types) if available, fall back to DSL-derived columns
                      const columns = childModel
                        ? enhancedColumns[childModel] || subTableColumnsMap[childModel]
                        : undefined;
                      const blockKey = block.id || `sub-table-${blockIndex}`;
                      const createEmptyState = resolveCreateSubTableEmptyState(
                        subTableConfig,
                        locale,
                        t,
                      );

                      return (
                        <div key={blockKey} className="mt-6">
                          {block.title && (
                            <h3 className="border-border text-text mb-4 border-b pb-2 text-base font-semibold">
                              {getLocalizedText(block.title, locale, t)}
                            </h3>
                          )}
                          <Suspense fallback={null}>
                            {!subTableConfig && !childModel && source?.model && block.blocks?.length ? (
                              <DesignerSubTable key={blockKey + recordPid} block={block} source={source}
                                record={formData} recordPid={recordPid || ''} hasPermission={hasPermission}
                                locale={locale} token={token || undefined} />
                            ) : isEditMode && hasCommands && subTableConfig ? (
                              /* Edit mode with commands: use SubTableViewer for command-based CRUD */
                              <SubTableViewer
                                key={`${blockKey}-${recordPid}`}
                                config={subTableConfig}
                                parentRecordPid={recordPid!}
                                parentRecordData={{ ...formData, pid: recordPid }}
                                token={token || undefined}
                                locale={locale}
                                t={t}
                                isEditable={!subTableConfig.readOnly}
                                runtime={runtime}
                              />
                            ) : !editDataLoaded ? (
                              <div className="text-text-3 py-4 text-center text-sm">
                                {t('common.loading') || 'Loading...'}
                              </div>
                            ) : !isEditMode ? (
                              /* Create mode: show placeholder — lines can be added after saving */
                              <div className="rounded-card border-border-strong flex flex-col items-center border border-dashed px-6 py-8 text-center">
                                <div className="text-text-2 text-sm font-medium">
                                  {createEmptyState.title}
                                </div>
                                <div className="text-text-3 mt-2 max-w-xl text-sm leading-6">
                                  {createEmptyState.description}
                                </div>
                              </div>
                            ) : columns && columns.length > 0 ? (
                              <SubTable
                                key={`${blockKey}-${recordPid || 'new'}`}
                                columns={columns}
                                value={subTableData[blockKey] || []}
                                onChange={(rows) =>
                                  setSubTableData((prev) => ({
                                    ...prev,
                                    [blockKey]: rows,
                                  }))
                                }
                              />
                            ) : null}
                          </Suspense>
                        </div>
                      );
                    })}

                    {formInteractionReady && tablesBeforeTabs && renderTabs(bodyTabs, 'form-layout-blocks')}

                    {/* Form Buttons */}
                    {mainRecordLoaded &&
                      effectiveButtonBlock &&
                      effectiveButtonBlock.buttons &&
                      effectiveButtonBlock.buttons.length > 0 && (
                        <div
                          className={
                            embedded
                              ? 'border-border mt-5 flex flex-wrap justify-end gap-3 border-t pt-4'
                              : fixedActions
                                ? 'border-border bg-panel fixed right-0 bottom-0 z-30 flex flex-wrap items-center justify-end gap-3 border-t px-8 py-4'
                                : `border-border bg-panel rounded-card ${presentation.actions === 'sticky' ? 'sticky bottom-0 z-20' : ''} record-actions mt-4 flex flex-wrap justify-end gap-2 border px-4 py-3 shadow-card sm:px-6`
                          }
                          style={fixedActions ? { left: sidebarWidth } : formActionWidth(effectiveButtonBlock.span, 0)}
                          data-testid="form-action-footer"
                        >
                          {effectiveButtonBlock.title && (
                            <span className="mr-auto self-center text-sm font-semibold">
                              {getLocalizedText(effectiveButtonBlock.title, locale, t)}
                            </span>
                          )}
                          {schema.extension?.footerNote && (
                            <p className="text-text-3 mr-auto text-xs">
                              {getLocalizedText(schema.extension.footerNote, locale, t)}
                            </p>
                          )}
                          {[...effectiveButtonBlock.buttons]
                            .sort(
                              (a: any, b: any) =>
                                Number(Boolean(a.primary)) - Number(Boolean(b.primary)),
                            )
                            .map((button: any) => {
                              if (!canRenderFormButton(button, hasPermission)) return null;
                              // Check button visibility condition
                              if (button.visibleWhen) {
                                const isVisible = visible(button.visibleWhen);
                                if (!isVisible) {
                                  return null;
                                }
                              }

                              if (!button.action && ['drawer', 'modal'].includes(button.actionType)) {
                                return <FormPageOverlay key={button.code} button={button}
                                  disabled={loading || submitting || Boolean(button.disabledWhen && visible(button.disabledWhen))}
                                  title={getLocalizedText(button.title || button.label, locale, t)}
                                  label={resolveFormButtonContent(button, locale, t)} />;
                              }
                              return (
                                <FormWizardActionGate
                                  key={button.code}
                                  bypass={shouldBypassFormSubmit(
                                    button,
                                    resolveActionType(button.action),
                                  )}
                                >
                                  <button
                                    type="button"
                                    key={button.code}
                                    style={formActionWidth(button.span, 0.75)}
                                    data-testid={`form-btn-${button.code}`}
                                    data-ab-testid={buttonTestId(
                                      'form',
                                      schema?.modelCode || tableName,
                                      button.code,
                                    )}
                                    onClick={() => handleFormAction(button)}
                                    disabled={(button.disabledWhen && visible(button.disabledWhen)) || isFormButtonDisabled(
                                      button,
                                      loading,
                                      submitting,
                                      formInteractionReady,
                                    )}
                                    className={`rounded-control px-4 py-2 text-sm font-medium ${
                                      button.primary
                                        ? 'bg-accent hover:bg-accent-hover text-white disabled:bg-blue-400'
                                        : 'border-border-strong bg-panel text-text-2 hover:bg-hover border disabled:bg-gray-100'
                                    } ${button.danger ? 'bg-red-600 text-white hover:bg-red-700' : ''} disabled:cursor-not-allowed`}
                                  >
                                    {(loading || submitting) &&
                                      (button.code === 'submit' ||
                                        button.code === 'save' ||
                                        button.primary) && (
                                        <span className="loading loading-spinner loading-sm mr-2"></span>
                                      )}
                                    {resolveFormButtonContent(button, locale, t)}
                                  </button>
                                </FormWizardActionGate>
                              );
                            })}
                        </div>
                      )}
                  </form>
                  {renderReports(false)}
                </div>
                {hasGuidance && (
                  <WorkspaceGuidance
                    config={
                      (isEditMode && schema.extension?.editGuidance) ||
                      schema.extension.formGuidance
                    }
                    locale={locale}
                    t={t}
                  />
                )}
              </div>
            </div>
          </div>
        </DslFormFillProvider>
      </NativeFormWizardProvider>
    </DataSourceProvider>
  );
}
