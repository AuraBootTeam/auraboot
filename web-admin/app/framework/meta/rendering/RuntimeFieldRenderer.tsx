/**
 * RuntimeFieldRenderer - 用于 SchemaRuntime 集中式状态管理
 *
 * 使用场景:
 * - 在 BlockRenderer 体系中使用
 * - SchemaRuntime 管理所有表单状态
 * - 支持 ActionFlow、验证、事件系统等高级功能
 *
 * 使用示例:
 * ```tsx
 * <RuntimeFieldRenderer field={field} runtime={runtime} />
 * ```
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FieldConfig, DataSourceConfig } from '~/framework/meta/schemas/types';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import { evaluateCondition } from '~/framework/meta/runtime/expression/evaluator';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import { ComponentLoader } from '~/framework/meta/rendering/components/ComponentLoader';
import { usePermission } from '~/contexts/AuthContext';
import { useActionHandler } from '~/framework/meta/hooks/useActionHandler';
import { ReferenceCreateDialog } from '~/framework/meta/runtime/reference-create/ReferenceCreateDialog';
import { tryParseJsonText } from '~/framework/meta/rendering/pages/formPage/formRecordValues';
import { hasMissingFieldDependency } from '~/framework/meta/rendering/fieldDependencies';

export interface RuntimeFieldRendererProps {
  field: FieldConfig;
  runtime: SchemaRuntime;
  /** A controlled collection can share its render snapshot across sibling fields. */
  renderContext?: ReturnType<SchemaRuntime['getContext']>;
  /** An explicitly supplied value is controlled, including read-only summaries. */
  value?: unknown;
  onChange?: (value: unknown) => void;
}

function resolveCreateInitialValues(
  configured: Record<string, unknown> | undefined,
  context: Record<string, any>,
): Record<string, unknown> | undefined {
  if (!configured) return undefined;
  return Object.fromEntries(
    Object.entries(configured).map(([key, value]) => {
      if (typeof value !== 'string') return [key, value];
      const match = value.trim().match(/^\$\{form\.([^}]+)\}$/);
      return [
        key,
        match
          ? match[1].split('.').reduce((current, part) => current?.[part], context.form)
          : value,
      ];
    }),
  );
}

/**
 * Platform-provided reference models that are NOT stored in ab_meta_model and therefore cannot
 * be resolved via the generic /api/dynamic/{code}/list route. Each entry maps a system model
 * code to the picker endpoint that returns its options.
 *
 * Add new entries here (e.g. sys_role, sys_dept) when new platform pickers come online.
 */
const SYSTEM_MODEL_ENDPOINTS: Record<
  string,
  { endpoint: string; valueField: string; labelField: string }
> = {
  sys_user: {
    endpoint: '/api/admin/users/search',
    valueField: 'pid',
    labelField: 'displayName',
  },
};

const MAX_DYNAMIC_REFERENCE_PAGE_SIZE = 500;

function isJsonLikeField(field: FieldConfig): boolean {
  return ['json', 'jsonb'].includes(
    String((field as any).dataType || field.type || '').toLowerCase(),
  );
}

function shouldInferJsonEditor(component?: string): boolean {
  const normalized = String(component || '')
    .replace(/[-_]/g, '')
    .toLowerCase();
  return !normalized || ['input', 'smartinput', 'textarea', 'smarttextarea'].includes(normalized);
}

function FieldReferenceDialog({ runtime, ...dialog }: {
  runtime: SchemaRuntime;
} & Omit<React.ComponentProps<typeof ReferenceCreateDialog>, 'executeCommand'>) {
  const context = runtime.getContext();
  const { executeCommand } = useActionHandler({
    runtime,
    navigate: (() => undefined) as any,
    tableName: dialog.targetModel,
    locale: context.locale || 'zh-CN',
    t: context.t,
    token: (context as any).token,
  });
  return <ReferenceCreateDialog {...dialog} executeCommand={executeCommand} />;
}

/**
 * Runtime 模式字段渲染器
 *
 * 特点:
 * - 状态由 SchemaRuntime 的 ScopedStateManager 管理
 * - 自动处理表单验证和错误收集
 * - 支持复杂的 ActionFlow 流程
 */
export const RuntimeFieldRenderer: React.FC<RuntimeFieldRendererProps> = (props) => {
  const {
  field,
  runtime,
  value: controlledValue,
  onChange,
  } = props;
  const controlled = Boolean(onChange) || Object.prototype.hasOwnProperty.call(props, 'value');
  // 从 runtime 获取 context
  const context = props.renderContext ?? runtime.getContext();
  const locale = context.locale || 'zh-CN';
  const t = context.t;

  // Get fieldMeta from state manager (linkage-driven overrides)
  const stateManager = runtime.getStateManager();
  const scopeId = runtime.getScopeId();
  const [, refreshField] = useState(0);
  useEffect(() => {
    if (controlled || !stateManager.subscribe) return;
    return stateManager.subscribe(
      scopeId,
      (state) => state.form?.[field.field],
      () => refreshField((version) => version + 1),
    );
  }, [field.field, controlled, scopeId, stateManager]);
  const fieldMeta = stateManager.getFieldMeta(scopeId, field.field);
  const dependencyMissing = hasMissingFieldDependency(field, context);

  // Visibility: fieldMeta.hidden takes priority over visibleWhen
  const visible = useMemo(() => {
    if (fieldMeta?.hidden === true) return false;
    if (!field.visibleWhen) return true;
    return evaluateCondition(field.visibleWhen, context);
  }, [fieldMeta?.hidden, field.visibleWhen, context]);

  // 从 SchemaRuntime 获取字段值
  const rawValue = controlled ? controlledValue : stateManager.getFieldValue(scopeId, field.field);
  const value = useMemo(() => {
    const component = String(field.component || '')
      .replace(/^smart/i, '')
      .toLowerCase();
    const structuredControls = [
      'cascadeselect',
      'multiselect',
      'treeselect',
      'daterange',
      'timerangepicker',
      'upload',
      'fileattachment',
      'addressfield',
      'memberpicker',
    ];
    return typeof rawValue === 'string' && structuredControls.includes(component)
      ? tryParseJsonText(rawValue)
      : rawValue;
  }, [rawValue, field.component]);

  // 字段更新函数 — also triggers linkage
  const handleChange = (newValue: any) => {
    stateManager.updateField(scopeId, field.field, newValue);
    // Commit the containing form array before linkage reads the form payload.
    onChange?.(newValue);
    // `bindState` mirrors the field value to a page state key that data sources
    // read (e.g. a filter field feeding `${state.statusFilter}`). updateField
    // only writes form scope, so without this the search/filter inputs never
    // reach the list query. Write the state key and refresh dependent sources.
    const boundStateKey = (field as { bindState?: string }).bindState;
    if (boundStateKey) {
      stateManager.updateState(scopeId, boundStateKey, newValue);
      void runtime?.getDataSourceManager?.()?.notifyStateChanged?.(boundStateKey);
    }
    runtime?.triggerFieldLinkage(field.field, 'change');
  };

  const handleBlur = () => {
    runtime?.triggerFieldLinkage(field.field, 'blur');
  };

  const handleFocus = () => {
    runtime?.triggerFieldLinkage(field.field, 'focus');
  };

  // --- Reference inline-create wiring (hooks called unconditionally) ---
  const fieldKind = String((field as any).dataType || field.type || '').toLowerCase();
  const isReferenceField = fieldKind === 'reference';
  const refTargetCfg = {
    ...(((field as any).props?.refTarget || {}) as Record<string, any>),
    ...(((field as any).refTarget || {}) as Record<string, any>),
  };
  const refTargetModel: string =
    refTargetCfg?.targetModel ||
    refTargetCfg?.modelCode ||
    refTargetCfg?.targetEntity ||
    (typeof field.dataSource === 'object' ? (field.dataSource as any).modelCode : '') ||
    '';
  const refDisplayField: string | undefined =
    refTargetCfg?.displayField ||
    refTargetCfg?.labelField ||
    refTargetCfg?.targetField ||
    (typeof field.dataSource === 'object' ? (field.dataSource as any).labelField : undefined);
  const createCommandCode =
    field.createCommand || (refTargetModel ? `${refTargetModel}:create` : '');
  const createPermissionCode = field.createPermission || createCommandCode;
  // usePermission('') returns false — harmless when no target model.
  const hasCreatePerm = usePermission(createPermissionCode);
  const allowCreate =
    Boolean(field.allowCreate) && isReferenceField && !!refTargetModel && hasCreatePerm;
  const [createOpen, setCreateOpen] = useState(false);
  const creationAuthorization = useRef({ allowed: allowCreate, generation: 0 });
  if (creationAuthorization.current.allowed !== allowCreate) {
    creationAuthorization.current = {
      allowed: allowCreate,
      generation: creationAuthorization.current.generation + 1,
    };
  }
  const creationGeneration = creationAuthorization.current.generation;
  const canApplyCreation = () =>
    creationAuthorization.current.allowed &&
    creationGeneration === creationAuthorization.current.generation;
  useEffect(() => {
    if (!allowCreate) setCreateOpen(false);
  }, [allowCreate]);
  const handleCreated = (selected: { value: string; label: string }) => {
    if (!canApplyCreation()) return;
    // Pin before selecting so controlled selects never see a value without a matching option.
    const dataSourceManager = runtime?.getDataSourceManager?.() as any;
    const ids =
      refTargetModel && typeof dataSourceManager?.getDataSourceIdsByModel === 'function'
        ? dataSourceManager.getDataSourceIdsByModel(refTargetModel)
        : [];
    const pinCreatedOption = () => {
      if (!canApplyCreation()) return;
      if (
        typeof dataSourceManager?.getState !== 'function' ||
        typeof dataSourceManager?.setData !== 'function'
      ) {
        return;
      }
      const createdOption = { value: selected.value, label: selected.label };
      ids.forEach((dsId: string) => {
        const currentData = dataSourceManager.getState(dsId)?.data;
        const options = Array.isArray(currentData) ? currentData : [];
        const exists = options.some(
          (option: any) => String(option?.value) === String(selected.value),
        );
        if (!exists) {
          dataSourceManager.setData(dsId, [createdOption, ...options]);
        }
      });
    };
    if (ids.length > 0) {
      pinCreatedOption();
    }

    const cur = stateManager.getFieldValue(scopeId, field.field);
    if (Array.isArray(cur)) {
      const nextValue = cur.some((item) => String(item) === String(selected.value))
        ? cur
        : [...cur, selected.value];
      handleChange(nextValue);
    } else {
      handleChange(selected.value);
    }

    // Reload target-model option data sources so the new record is present on next open.
    if (ids.length > 0 && typeof dataSourceManager?.reload === 'function') {
      void Promise.resolve(dataSourceManager.reload(ids)).then(pinCreatedOption);
    }
    setCreateOpen(false);
  };

  // Disabled: fieldMeta.disabled takes priority over disableWhen
  const disableExpr = field.disableWhen || (field as any).disabledWhen;
  const enableExpr = field.enableWhen;
  const isDisabled =
    dependencyMissing || fieldMeta?.disabled === true
      ? true
      : disableExpr
        ? evaluateCondition(disableExpr, context)
        : enableExpr
          ? !evaluateCondition(enableExpr, context)
          : false;

  const readOnlyExpr = field.readOnlyWhen || (field as any).readonlyWhen;
  const isRollUp = Boolean((field as any).feature?.rollUp);
  const isReadOnlyStatic =
    isRollUp ||
    Boolean(
      field.readOnly ?? (field as any).readonly ?? field.props?.readOnly ?? field.props?.readonly,
    );
  const isReadOnly =
    isReadOnlyStatic || (readOnlyExpr ? evaluateCondition(readOnlyExpr, context) : false);

  // Required: fieldMeta.required takes priority over validation rules.
  // A read-only field is never user-required — it is system-managed / auto-generated
  // (e.g. an auto-numbered code) and the user cannot type into it. Suppressing the
  // required marker keeps the display consistent with the submit gate, which already
  // excludes read-only fields from required validation (FormPageContent:
  // `!rawField.readOnly && (rawField.required ?? meta.required)`). Without this guard
  // an auto-generated read-only field shows a misleading `*` / "此字段为必填项".
  const isRequired = isReadOnly
    ? false
    : fieldMeta?.required !== undefined
      ? fieldMeta.required
      : Boolean((field as any).required) ||
        field.validation?.some((rule) => rule.type === 'required');

  // 构建组件 props
  // 如果有 dictCode 且未指定组件或组件为 SmartInput，自动使用 SmartSelect
  const componentName = useMemo(() => {
    const explicitComponent = field.component || (field as any).fieldType;
    if (isJsonLikeField(field) && shouldInferJsonEditor(explicitComponent)) {
      return 'SmartJsonEditor';
    }
    if (field.dictCode && (!explicitComponent || explicitComponent === 'SmartInput')) {
      return 'SmartSelect';
    }
    return explicitComponent || 'SmartInput';
  }, [field, field.dictCode, field.component, (field as any).fieldType]);

  const localizeText = useMemo(
    () => (value: unknown) =>
      typeof value === 'string' || (value && typeof value === 'object')
        ? getLocalizedText(value as any, locale, t)
        : value,
    [locale, t],
  );

  const localizedFieldLabel = useMemo(
    () => (field.label ? localizeText(field.label) : undefined),
    [field.label, localizeText],
  );
  const localizedFieldPlaceholder = useMemo(
    () => ((field as any).placeholder ? localizeText((field as any).placeholder) : undefined),
    [field, localizeText],
  );
  const localizedFieldHelpText = useMemo(
    () => ((field as any).helpText ? localizeText((field as any).helpText) : undefined),
    [field, localizeText],
  );

  const localizedProps = useMemo(() => {
    const props = { ...(field.props || {}) };
    if ('placeholder' in props) {
      props.placeholder = localizeText(props.placeholder);
    }
    if ('checkedLabel' in props) {
      props.checkedLabel = localizeText(props.checkedLabel);
    }
    if ('uncheckedLabel' in props) {
      props.uncheckedLabel = localizeText(props.uncheckedLabel);
    }
    if (Array.isArray(props.options)) {
      props.options = props.options.map((option: any) => ({
        ...option,
        label: localizeText(option?.label),
      }));
    }
    return props;
  }, [field.props, localizeText]);

  const localizedFieldDataSource = useMemo(() => {
    if (!field.dataSource || typeof field.dataSource === 'string') {
      return field.dataSource;
    }
    if (field.dataSource.type !== 'static' || !Array.isArray(field.dataSource.data)) {
      return field.dataSource;
    }
    return {
      ...field.dataSource,
      data: field.dataSource.data.map((item) => ({
        ...item,
        label: localizeText(item?.label),
      })),
    } satisfies DataSourceConfig;
  }, [field.dataSource, localizeText]);

  if (!visible) return null;

  const componentProps: Record<string, any> = {
    name: field.field,
    label: localizedFieldLabel,
    // Runtime state owns the value even when reset removes the field key.
    // Explicit null keeps Smart controls from reviving an uncontrolled draft.
    value: value === undefined ? null : value,
    onChange: handleChange,
    onBlur: handleBlur,
    onFocus: handleFocus,
    disabled: isDisabled,
    readOnly: isReadOnly,
    required: isRequired,
    placeholder: localizedFieldPlaceholder,
    helpText: localizedFieldHelpText,
    context,
    ...localizedProps, // 合并字段配置的其他 props
  };
  // Governance-only metadata is occasionally nested under `props` by legacy
  // schema projections. Keep it available on the field definition, but do not
  // leak it through SmartInput to the underlying DOM node.
  delete componentProps.immutableWhen;
  delete componentProps.allowedWriterCommands;

  // 如果有 dictCode 且没有 dataSource，自动生成字典数据源配置
  if (field.dictCode && !field.dataSource) {
    const dictDataSource: DataSourceConfig = {
      type: 'api',
      endpoint: `/api/meta/dict/by-code/${field.dictCode}/data`,
      method: 'get',
      adaptor: 'dictData',
      labelField: 'label',
      valueField: 'value',
      autoFetch: true,
    };
    componentProps.dataSource = dictDataSource;
  } else if (!dependencyMissing && fieldKind === 'reference' && !field.dataSource) {
    const refTarget = {
      ...(((field as any).props?.refTarget || {}) as Record<string, any>),
      ...(((field as any).refTarget || {}) as Record<string, any>),
    };
    const targetModelCode =
      refTarget?.targetModel ||
      refTarget?.modelCode ||
      refTarget?.targetEntity ||
      (field as any).referenceModelCode;
    const labelField = refTarget?.displayField || refTarget?.labelField || refTarget?.targetField;
    if (targetModelCode) {
      // System-model dispatch: sys_user / sys_role / sys_dept live in platform tables,
      // not in ab_meta_model, so they are not reachable via /api/dynamic/{code}/list.
      // Each one exposes a dedicated picker endpoint.
      const systemModel = SYSTEM_MODEL_ENDPOINTS[targetModelCode];
      if (systemModel) {
        componentProps.dataSource = {
          type: 'api',
          modelCode: targetModelCode,
          endpoint: systemModel.endpoint,
          method: 'get',
          params: { size: 200 },
          adaptor: 'optionList',
          valueField: systemModel.valueField,
          labelField: labelField || systemModel.labelField,
          autoFetch: true,
        } satisfies DataSourceConfig;
      } else {
        const configuredPageSize = Number(refTarget?.pageSize || refTarget?.maxItems || 200);
        const pageSize =
          Number.isFinite(configuredPageSize) && configuredPageSize > 0
            ? Math.min(configuredPageSize, MAX_DYNAMIC_REFERENCE_PAGE_SIZE)
            : 200;
        const params: Record<string, any> = { pageNum: 1, pageSize };
        if (refTarget?.sortField) {
          params.sortField = refTarget.sortField;
          params.sortOrder = refTarget.sortOrder || 'desc';
        }
        const referenceDataSource: DataSourceConfig = {
          type: 'api',
          modelCode: targetModelCode,
          endpoint: `/api/dynamic/${targetModelCode}/list`,
          method: 'get',
          params,
          adaptor: 'optionList',
          valueField: 'pid',
          autoFetch: true,
        };
        if (labelField) {
          referenceDataSource.labelField = labelField;
        }
        componentProps.dataSource = referenceDataSource;
      }
    }
  } else if (!dependencyMissing && localizedFieldDataSource) {
    // 如果有 dataSource 配置，传递给组件
    componentProps.dataSource = localizedFieldDataSource;
  }

  // Options: fieldMeta.options takes priority over static props.options
  if (fieldMeta?.options) {
    componentProps.options = fieldMeta.options;
  } else if (localizedProps.options) {
    componentProps.options = localizedProps.options;
  }

  // 如果有 validation，转换为验证规则
  if (field.validation) {
    componentProps.validationRules = field.validation;
  }

  // Reference inline-create: set canCreateNew on the selector when permission is held.
  if (allowCreate) {
    componentProps.canCreateNew = true;
    componentProps.onCreateNew = () => {
      if (canApplyCreation()) setCreateOpen(true);
    };
  }

  // 处理布局
  const colSpan = field.layout?.colSpan || 6;
  const colSpanClass =
    colSpan >= 12
      ? 'col-span-full'
      : colSpan >= 9
        ? 'col-span-9'
        : colSpan >= 6
          ? 'col-span-6'
          : colSpan >= 4
            ? 'col-span-4'
            : colSpan >= 3
              ? 'col-span-3'
              : '';

  return (
    <>
      <div
        className={`runtime-field-renderer ${colSpanClass}`}
        data-testid={`field-${field.field}`}
      >
        <ComponentLoader componentName={componentName} props={componentProps} />
      </div>
      {allowCreate && (
        <FieldReferenceDialog
          runtime={runtime}
          open={createOpen}
          targetModel={refTargetModel}
          createPageKey={field.createPageKey}
          createCommand={createCommandCode}
          displayField={refDisplayField}
          initialValues={resolveCreateInitialValues(
            field.createInitialValues,
            runtime.getContext(),
          )}
          onCreated={handleCreated}
          onClose={() => {
            if (canApplyCreation()) setCreateOpen(false);
          }}
        />
      )}
    </>
  );
};

export default RuntimeFieldRenderer;
