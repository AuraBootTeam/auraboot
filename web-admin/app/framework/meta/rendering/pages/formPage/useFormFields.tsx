import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { ControlledFieldRenderer, type ControlledFieldRendererProps } from '../../ControlledFieldRenderer';
import type { FieldConfig } from '~/framework/meta/schemas/types';
import { applyFormFieldChange } from '../form/applyFormFieldChange';
import { useFormDraft } from '~/framework/meta/rendering/pages/form/useFormDraft';
import { getFormFieldValueWithAlias } from './formRecordValues';
import type { useFormPageState } from './useFormPageState';
import type { useFormPageRuntime } from './useFormPageRuntime';
import type { useFormRecord } from './useFormRecord';

type UseFormFieldsArgs = Pick<
  ReturnType<typeof useFormPageState>,
  | 'formData'
  | 'setFormData'
  | 'fieldErrors'
  | 'dirtyFieldsRef'
  | 'initialFormData'
  | 'recordPid'
  | 'tableName'
  | 'token'
  | 'schema'
  | 'isEditMode'
  | 'onSubmitOverride'
  | 'clearFormDraftRef'
> &
  Pick<
    ReturnType<typeof useFormPageRuntime>,
    'pageContext' | 'staticFieldContext' | 'runtime' | 'locale' | 't' | 'schemaDefaultValues' | 'urlDefaultValues'
  > &
  Pick<ReturnType<typeof useFormRecord>, 'clearFieldError'>;

// Only audited built-ins with literal options can omit the live record.
// Unknown props, custom validators and all contributed controls stay reactive.
const scalarControls = new Set(['SmartInput', 'SmartNumberInput', 'SmartSwitch', 'SmartDatePicker', 'SmartTextarea']);
const literalProps = new Set(['feature', 'maxLength', 'minLength', 'helpText', 'placeholder', 'precision', 'scale']);

export function needsFormValues(field: FieldConfig): boolean {
  const legacy = field as FieldConfig & { disabledWhen?: string; readonlyWhen?: string; dependsOn?: unknown; dataType?: string };
  return !scalarControls.has(String(field.component)) ||
    Boolean(field.visibleWhen || field.disableWhen || legacy.disabledWhen || field.enableWhen ||
      field.readOnlyWhen || legacy.readonlyWhen || field.dependOn || legacy.dependsOn ||
      field.dictCode || field.dataSource || field.allowCreate ||
      ['reference', 'enum', 'json', 'jsonb'].includes(String(legacy.dataType || field.type).toLowerCase()) ||
      field.validation?.some(rule => rule.type === 'custom') ||
      Object.keys(field.props || {}).some(key => !literalProps.has(key)));
}

const FormControl = memo(function FormControl({
  field, commit, ...props
}: Omit<ControlledFieldRendererProps, 'onChange'> & {
  commit: (code: string, value: unknown) => void;
}) {
  const onChange = useCallback((value: unknown) => commit(field.field, value), [commit, field.field]);
  return <ControlledFieldRenderer {...props} field={field} onChange={onChange} />;
});

export function useFormFields({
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
}: UseFormFieldsArgs) {
  useEffect(() => {
    if (!runtime) return;
    const manager = runtime.getStateManager();
    const scope = runtime.getScopeId();
    return manager.subscribe(
      scope,
      (state) => state.form,
      (next) => {
        if (!next) return;
        setFormData((previous) => {
          const changes = Object.entries(next).filter(
            ([key, value]) => key !== 'mode' && key !== 'pid' && previous[key] !== value,
          );
          if (!changes.length) return previous;
          for (const [key] of changes) {
            dirtyFieldsRef.current.add(key);
            clearFieldError(key);
          }
          return { ...previous, ...Object.fromEntries(changes) };
        });
      },
    );
  }, [runtime, setFormData, dirtyFieldsRef, clearFieldError]);

  // Runtime initialization follows the first mount. Only the event handler
  // needs the committed runtime, not the render of every scalar control.
  const runtimeRef = useRef(runtime);
  useLayoutEffect(() => {
    runtimeRef.current = runtime;
  }, [runtime]);

  const commit = useCallback((code: string, value: unknown) => {
    // The runtime already holds the linked value. Writing the raw input again
    // would overwrite normalization and notify subscribers a second time.
    const patch = applyFormFieldChange(runtimeRef.current, code, value);
    for (const key of Object.keys(patch)) {
      dirtyFieldsRef.current.add(key);
      clearFieldError(key);
    }
    setFormData(prev => Object.keys(patch).every(key => Object.is(prev[key], patch[key]))
      ? prev : { ...prev, ...patch });
  }, [dirtyFieldsRef, clearFieldError, setFormData]);

  const renderSmartField = (field: FieldConfig) => (
    <FormControl
      key={field.field}
      field={field}
      commit={commit}
      value={formData[field.field]}
      context={needsFormValues(field) ? pageContext : staticFieldContext}
      error={fieldErrors[field.field]}
    />
  );

  // Stable runtime context for custom blocks. Memoized so the props
  // reference passed to ComponentLoader is identity-stable across re-renders
  // unless one of the source values changes; otherwise every keystroke in
  // a form input would re-mount the custom block subtree and blow away
  // local state (drag selection, cached fetches, etc.).
  // Must be declared before the schema null-guard early return so hook order
  // stays stable across renders (react-hooks/rules-of-hooks).
  const customBlockRuntime = useMemo(
    () => ({
      record: formData,
      initialRecord: initialFormData ?? formData,
      recordPid,
      tableName,
      token,
      locale,
      t,
      getFieldValue: (fieldCode: string) => getFormFieldValueWithAlias(formData, fieldCode),
      updateField: (fieldCode: string, value: unknown) => {
        dirtyFieldsRef.current.add(fieldCode);
        clearFieldError(fieldCode);
        setFormData((prev) => {
          if (prev[fieldCode] === value) return prev;
          return {
            ...prev,
            [fieldCode]: value,
          };
        });
      },
      getContext: () => ({ record: formData, pageContext }),
    }),
    [
      formData,
      initialFormData,
      recordPid,
      tableName,
      token,
      locale,
      t,
      clearFieldError,
      pageContext,
      dirtyFieldsRef,
      setFormData,
    ],
  );

  // --- T10: local draft autosave (create-form focused) -----------------------
  // Persist in-progress create-form input to localStorage so an accidental
  // reload/navigation doesn't lose work, with restore-on-reopen + clear-on-submit.
  // Scoped to create mode: edit forms hydrate from the server record and we don't
  // want a stale local draft to silently shadow loaded values. (The store key
  // still scopes by recordPid, so enabling edit later is a one-line change.)
  const draftModelCode = (schema as any)?.modelCode || tableName;
  const draftPageKey = (schema as any)?.pageKey;
  const draftEnabled = !isEditMode && !onSubmitOverride;
  const {
    restorable: restorableDraft,
    restore: restoreDraft,
    discard: discardDraft,
    clearDraft: clearFormDraft,
  } = useFormDraft({
    enabled: draftEnabled,
    modelCode: draftModelCode,
    pageKey: draftPageKey,
    recordPid,
    values: formData,
    initialValues: useMemo(
      () => ({ ...schemaDefaultValues, ...urlDefaultValues }),
      [schemaDefaultValues, urlDefaultValues],
    ),
  });

  const handleRestoreDraft = useCallback(() => {
    const values = restoreDraft();
    if (!values) return;
    setFormData((prev) => {
      const next = { ...prev, ...values };
      for (const fieldCode of Object.keys(values)) {
        dirtyFieldsRef.current.add(fieldCode);
      }
      return next;
    });
  }, [restoreDraft, dirtyFieldsRef, setFormData]);

  // `handleFormAction` (declared above) clears the draft on a successful submit
  // via this ref, since the hook's `clearFormDraft` is defined after it.
  clearFormDraftRef.current = clearFormDraft;
  return {
    renderSmartField,
    customBlockRuntime,
    restorableDraft,
    discardDraft,
    handleRestoreDraft,
  };
}
