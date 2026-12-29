import { collectFormSections } from '~/framework/meta/schemas/formSections';
import { useMemo } from 'react';
import { createFormFieldResolver } from './formPage/formFieldMetadata';
import { DetailChecks, useDetailChecks } from '../formDetailChecks';
import { type PageContentProps } from '@auraboot/runtime-kernel';
import { useFormPageState } from './formPage/useFormPageState';
import { useFormPageRuntime } from './formPage/useFormPageRuntime';
import { useFormRecord } from './formPage/useFormRecord';
import { useFormMetadata } from './formPage/useFormMetadata';
import { useFormValidation } from './formPage/useFormValidation';
import { useFormSubmission } from './formPage/useFormSubmission';
import { useFormChildren } from './formPage/useFormChildren';
import { useFormFields } from './formPage/useFormFields';
import { renderFormPageView } from './formPage/renderFormPageView';

export {
  normalizeCommandPayloadValue,
  getBomUploadReviewError,
  buildFormCommandPayload,
  buildDynamicCrudFormPayload,
  collectAttachmentRelationIds,
  normalizePayloadValue,
} from './formPage/formPayload';
export {
  mergeLoadedRecordWithDirtyFields,
  getFormFieldValueWithAlias,
  collectFormFieldDataTypes,
  getJsonFormValueError,
  unwrapJsonLikeValue,
  normalizeLoadedFormValue,
  normalizeLoadedRecordForForm,
  normalizeLoadedRecordResponseForForm,
} from './formPage/formRecordValues';
export {
  resolveValidationToastMessage,
  parseValidationSummaryMessages,
} from './formPage/formValidationValues';
export {
  resolveFormButtonContent,
  resolveAsyncCommandDispatch,
  shouldBypassFormSubmit,
  isFormButtonDisabled,
  canRenderFormButton,
  isFormAuthoringDenied,
  resolveAfterSubmitRedirect,
  resolveFormBackLink,
  resolveEditRecordEndpoint,
  shouldLoadMainRecordForForm,
  resolveDynamicCrudFormOperation,
  resolveFormSubmitEndpoint,
  resolveSubmitCommandCode,
  resolveCreateSubTableEmptyState,
} from './formPage/formActions';

export function FormPageContent(props: PageContentProps) {
  const {
    sidebarWidth,
    schema,
    tableName,
    token,
    initialValues,
    fieldPermissions: suppliedPermissions,
    onSubmitOverride,
    onCancelOverride,
    showSuccessToast,
    showErrorToast,
    showInfoToast,
    showToast,
    formData,
    setFormData,
    initialFormData,
    setInitialFormData,
    fieldErrors,
    setFieldErrors,
    summaryErrors,
    setSummaryErrors,
    dirtyFieldsRef,
    clearFormDraftRef,
    searchParams,
    urlCommandCode,
    sourceRecordPid,
    routeRecordPid,
    isEditMode,
    recordPid,
  } = useFormPageState({ props });
  const {
    schemaFieldNames,
    urlDefaultValues,
    schemaDefaultValues,
    urlSeededModelCode,
    hasModelCodeAndKindFields,
    runtime,
    dataSourceManager,
    t,
    locale,
    navigate,
    hasPermission,
    kindCapabilities,
    pageContext,
    staticFieldContext,
  } = useFormPageRuntime({
    schema,
    isEditMode,
    searchParams,
    token,
    formData,
    recordPid,
    tableName,
    dirtyFieldsRef,
    setFormData,
  });
  const {
    mainRecordLoaded,
    fieldDataTypesRef,
    loadMainRecord,
    syncRuntimeFieldValue,
    submitting,
    setSubmitting,
    handleAction,
    loading,
    error,
    setError,
    clearFieldError,
  } = useFormRecord({
    isEditMode,
    recordPid,
    schema,
    dirtyFieldsRef,
    tableName,
    token,
    setFormData,
    setInitialFormData,
    runtime,
    formData,
    navigate,
    dataSourceManager,
    locale,
    t,
    showToast,
    setFieldErrors,
    setSummaryErrors,
  });
  const fieldPermissions = useMemo(() => {
    const access = { ...suppliedPermissions };
    for (const section of collectFormSections(schema?.blocks)) {
      for (const field of section.fields) {
        const code = (field as { permissionCode?: string }).permissionCode ?? field.props?.permissionCode;
        if (field.field && typeof code === 'string' && code && !hasPermission(code)) {
          access[field.field] = 'hidden';
        }
      }
    }
    return access;
  }, [schema?.blocks, suppliedPermissions, hasPermission]);
  const { modelFields, fieldMetaLoaded, aiFields, aiFill } = useFormMetadata({
    formMetadata: props.formMetadata,
    schema,
    fieldPermissions,
    locale,
    t,
    tableName,
    routeRecordPid,
    formData,
    setFormData,
    mainRecordLoaded,
    fieldDataTypesRef,
    token,
    syncRuntimeFieldValue,
  });
  const checks = useDetailChecks();
  const { validateFormBeforeSubmit, notifyValidationFailure } = useFormValidation({
    schema,
    fieldPermissions,
    recordPid,
    initialFormData,
    formData,
    pageContext,
    modelFields,
    t,
    locale,
    hasModelCodeAndKindFields,
    kindCapabilities,
    showErrorToast,
  });
  const { handleFormAction } = useFormSubmission({
    onCancelOverride,
    onSubmitOverride,
    setFieldErrors,
    setSummaryErrors,
    setError,
    handleAction,
    formData,
    schemaFieldNames,
    fieldMetaLoaded,
    showInfoToast,
    t,
    validateFormBeforeSubmit: () => {
      const validation = validateFormBeforeSubmit();
      for (const check of checks) validation.summaryErrors.push(...check());
      return validation;
    },
    notifyValidationFailure,
    setSubmitting,
    showErrorToast,
    recordPid,
    initialFormData,
    sourceRecordPid,
    modelFields,
    token,
    clearFormDraftRef,
    urlCommandCode,
    schema,
    dirtyFieldsRef,
    showSuccessToast,
    navigate,
    tableName,
    locale,
  });
  const {
    subTableData,
    setSubTableData,
    editDataLoaded,
    subTableBlocks,
    subTableColumnsMap,
    enhancedColumns,
  } = useFormChildren({
    isEditMode,
    schemaDefaultValues,
    urlDefaultValues,
    setFormData,
    recordPid,
    schema,
    loadMainRecord,
    initialValues,
    token,
    locale,
  });
  const {
    renderSmartField,
    customBlockRuntime,
    restorableDraft,
    discardDraft,
    handleRestoreDraft,
  } = useFormFields({
    formData,
    setFormData,
    pageContext,
    fieldErrors,
    staticFieldContext,
    runtime,
    dirtyFieldsRef,
    clearFieldError,
    initialFormData,
    recordPid,
    tableName,
    token,
    locale,
    t,
    schema,
    isEditMode,
    onSubmitOverride,
    schemaDefaultValues,
    urlDefaultValues,
    clearFormDraftRef,
  });
  const modelCode = schema?.modelCode || tableName;
  const resolveField = useMemo(
    () => createFormFieldResolver(modelFields, modelCode, t, locale),
    [modelFields, modelCode, t, locale],
  );
  const content = renderFormPageView({
    resolveField,
    schema,
    urlCommandCode,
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
    validateWizardStep: (blocks) => {
      const validation = validateFormBeforeSubmit(blocks);
      setFieldErrors(validation.fieldErrors);
      setSummaryErrors(validation.summaryErrors);
      const valid =
        Object.keys(validation.fieldErrors).length === 0 && validation.summaryErrors.length === 0;
      if (!valid) notifyValidationFailure(validation);
      return valid;
    },
    loading,
    submitting,
  });
  return <DetailChecks.Provider value={checks}>{content}</DetailChecks.Provider>;
}
