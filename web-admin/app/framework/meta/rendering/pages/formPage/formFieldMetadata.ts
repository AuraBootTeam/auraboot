import { DESIGNER_COMPONENT_TO_PLATFORM, resolvePickerPlatformComponent } from '~/shared/designer/formFieldComponents';
import { buildRequiredFieldMessage } from '~/framework/meta/utils/validationMessages';
import type { SubTableColumn } from '~/framework/meta/components/types';
import type { FieldMetaInfo, NormalizedValidationRule } from './formPageTypes';

/**
 * Map field dataType to Smart component name.
 * Used to infer component when DSL field does not specify `component`.
 */
export const DATA_TYPE_TO_COMPONENT: Record<string, string> = {
  string: 'SmartInput',
  text: 'SmartTextarea',
  decimal: 'SmartNumberInput',
  integer: 'SmartNumberInput',
  number: 'SmartNumberInput',
  enum: 'SmartSelect',
  date: 'SmartDatePicker',
  datetime: 'SmartDatePicker',
  timestamp: 'SmartDatePicker',
  boolean: 'SmartSwitch',
  reference: 'SmartSelect',
  json: 'SmartJsonEditor',
  jsonb: 'SmartJsonEditor',
  file: 'SmartUpload',
  money: 'SmartMoneyInput',
};

export function mergeRefTarget(
  primary?: Record<string, any> | null,
  secondary?: Record<string, any> | null,
): Record<string, any> | undefined {
  const merged = {
    ...(secondary || {}),
    ...(primary || {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function resolveComponentByFieldMeta(
  dataType?: string,
  extension?: Record<string, any>,
): string | undefined {
  // Plugin import may store under nested extension.extension (legacy shape),
  // while runtime may also have the properties hoisted at the top level.
  const nested = (extension as any)?.extension as Record<string, any> | undefined;
  const preferred = String(
    extension?.renderComponent ??
      extension?.component ??
      extension?.uiComponent ??
      nested?.renderComponent ??
      nested?.component ??
      nested?.uiComponent ??
      '',
  )
    .trim()
    .toLowerCase();

  if (preferred) {
    if (
      preferred === 'richtext' ||
      preferred === 'rich_text' ||
      preferred === 'smartrichtexteditor'
    ) {
      return 'richtext';
    }
    return preferred;
  }

  if (!dataType) return undefined;
  return DATA_TYPE_TO_COMPONENT[String(dataType).toLowerCase()];
}

/**
 * Map field dataType to SubTableColumn type for sub-table cell editors.
 */
export function mapDataTypeToColumnType(dataType: string): SubTableColumn['type'] {
  switch (dataType?.toLowerCase()) {
    case 'integer':
    case 'decimal':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'date':
    case 'datetime':
      return 'date';
    case 'enum':
      return 'select';
    default:
      return 'text';
  }
}

export function mergeFieldValidationRules(
  rawField: any,
  meta?: FieldMetaInfo,
  t?: (key: string) => string,
  locale?: string,
): NormalizedValidationRule[] {
  const authoredRules = rawField?.validation ?? rawField?.validationRules;
  const existingRules: NormalizedValidationRule[] = Array.isArray(authoredRules)
    ? authoredRules.filter(rule => rule && (!rawField?.readOnly || rule.type !== 'required'))
        .map(rule => {
          if (rule.value == null || rule[rule.type] != null) return rule;
          if (rule.type === 'pattern') return { ...rule, pattern: String(rule.value) };
          if (['maxLength', 'minLength', 'minValue', 'maxValue'].includes(rule.type)) {
            return { ...rule, [rule.type]: Number(rule.value) };
          }
          return rule;
        })
    : [];
  const byType = new Set(existingRules.map((r) => r?.type));

  // Read-only fields are often populated by backend auto-set/default logic in create mode.
  // Enforcing them as user-entered required inputs blocks valid submissions before command execution.
  const required = !rawField?.readOnly && Boolean(rawField?.required ?? meta?.required);
  if (required && !byType.has('required')) {
    const label = rawField?.label || meta?.displayName || rawField?.field;
    existingRules.push({
      type: 'required',
      message: buildRequiredFieldMessage(label, {
        dataType: meta?.dataType,
        component: rawField?.component ?? meta?.component,
        locale,
        t,
      }),
    });
    byType.add('required');
  }

  const validationConfig = meta?.feature?.validation || {};
  const maxLength = Number(validationConfig?.maxLength);
  const minLength = Number(validationConfig?.minLength);
  const pattern =
    typeof validationConfig?.pattern === 'string' ? validationConfig.pattern : undefined;

  if (Number.isFinite(maxLength) && maxLength > 0 && !byType.has('maxLength')) {
    existingRules.push({ type: 'maxLength', maxLength });
    byType.add('maxLength');
  }
  if (Number.isFinite(minLength) && minLength > 0 && !byType.has('minLength')) {
    existingRules.push({ type: 'minLength', minLength });
    byType.add('minLength');
  }
  if (pattern && !byType.has('pattern')) {
    existingRules.push({ type: 'pattern', pattern });
  }

  // constraints use "min"/"max", feature.validation uses "minValue"/"maxValue"
  const minValue = Number(validationConfig?.minValue ?? validationConfig?.min);
  const maxValue = Number(validationConfig?.maxValue ?? validationConfig?.max);
  if (Number.isFinite(minValue) && !byType.has('minValue')) {
    existingRules.push({ type: 'minValue', minValue });
    byType.add('minValue');
  }
  if (Number.isFinite(maxValue) && !byType.has('maxValue')) {
    existingRules.push({ type: 'maxValue', maxValue });
    byType.add('maxValue');
  }

  return existingRules;
}

// Owned by one mounted form. Resolve immutable schema inputs lazily, so a
// keystroke never rebuilds validation and component props for every field.
// Visibility, errors and external permissions stay in the live render path.
export function createFormFieldResolver(
  modelFields: Record<string, FieldMetaInfo>,
  modelCode: string,
  t: (key: string) => string,
  locale: string,
) {
  const resolved = new WeakMap<object, any>();
  return (rawField: any) => {
    const existing = resolved.get(rawField);
    if (existing) return existing;
    const meta = modelFields[rawField.field];
    const mergedValidationRules = mergeFieldValidationRules(rawField, meta, t, locale);
    const maxLength = Number(meta?.feature?.validation?.maxLength);
    // Use pre-computed extensionProps (stable reference from modelFields)
    const extensionProps = meta?.extensionProps;
    const field = meta
      ? {
          ...rawField,
          modelCode,
          label: rawField.label || meta.displayName || rawField.label,
          dataType: rawField.dataType || meta.dataType,
          component:
            rawField.component ||
            meta.component ||
            resolveComponentByFieldMeta(meta.dataType),
          dictCode: rawField.dictCode || meta.dictCode || extensionProps?.dictCode,
          refTarget: mergeRefTarget(rawField.refTarget, meta.refTarget),
          referenceModelCode: rawField.referenceModelCode || meta.referenceModelCode,
          // A read-only field is never user-required (it is
          // auto-generated / system-managed and cannot be typed
          // into), so the `*` marker must match the submit gate,
          // which excludes read-only fields from required
          // validation (mergeFieldValidationRules: `!rawField.readOnly`).
          // Without this guard an auto-numbered read-only field
          // (e.g. sc_code) shows a misleading required `*`.
          required: rawField.readOnly ? false : (rawField.required ?? meta.required),
          readOnly:
            rawField.readOnly ??
            meta.extension?.readOnly ??
            (meta.extension as any)?.extension?.readOnly ??
            (extensionProps?.computed === true ? true : undefined),
          validation: mergedValidationRules,
          props: {
            ...(extensionProps || {}),
            ...(rawField.props || {}),
            ...(Number.isFinite(maxLength) && maxLength > 0 && !rawField.props?.maxLength
              ? { maxLength }
              : {}),
          },
        }
      : {
          ...rawField,
          modelCode,
        };
    // Flat designer field entries store control options alongside the binding.
    // Forward only declared control settings, never structural or permission keys.
    // Removing the last advanced setting can leave an empty object. Registering
    // it as an API source would fetch a synthetic id instead of using the dictionary.
    if (field.dataSource && typeof field.dataSource === 'object' &&
        Object.keys(field.dataSource).length === 0) delete field.dataSource;
    const props = { ...field.props };
    for (const key of [
      'rows', 'min', 'max', 'step', 'precision', 'currency', 'accept', 'multiple',
      'format', 'options', 'searchable', 'searchField', 'valueField', 'pageSize',
    ]) {
      if (rawField[key] !== undefined) props[key] = rawField[key];
    }
    if (rawField.maxFiles > 0) props.maxCount = rawField.maxFiles;
    if (rawField.richTextToolbar) props.toolbar = rawField.richTextToolbar;
    const component = String(field.component ?? '').toLowerCase();
    if (component === 'picker') {
      field.component = resolvePickerPlatformComponent(rawField, meta);
      if (rawField.pickerDataSource === 'static') {
        field.component = 'SmartSelect';
        delete field.dataSource;
        delete field.dictCode;
        field.dataType = 'text';
      } else if (rawField.pickerDataSource === 'model' && rawField.pickerSource) {
        field.dataType = 'reference';
        // A model picker owns its lookup. Leftover named-query or pagination
        // settings must not register an unrelated temporary options endpoint.
        const pageSize = rawField.pageSize ?? field.dataSource?.pageSize ?? field.refTarget?.pageSize;
        delete field.dataSource;
        delete field.dictCode;
        field.refTarget = { ...field.refTarget, modelCode: rawField.pickerSource,
          targetModel: rawField.pickerSource, displayField: rawField.displayField ?? field.refTarget?.displayField,
          pageSize };
      } else if (rawField.pickerDataSource === 'named-query' && rawField.pickerQueryCode) {
        field.dataSource = {
          // The datasource endpoint has already mapped labelField/valueField into label/value.
          type: 'namedQuery', adaptor: 'raw', queryCode: rawField.pickerQueryCode,
          params: rawField.pickerParameters,
          labelField: rawField.displayField, valueField: rawField.valueField,
          searchField: rawField.searchField, maxItems: rawField.pageSize,
        };
        if (rawField.searchable) props.querySearchParameter = rawField.searchParameter || 'keyword';
      }
      if (rawField.searchable && rawField.searchPlaceholder) props.placeholder = rawField.searchPlaceholder;
    } else if (Object.hasOwn(DESIGNER_COMPONENT_TO_PLATFORM, component)) {
      field.component = DESIGNER_COMPONENT_TO_PLATFORM[component];
    }
    if (component === 'treeselect' || component === 'cascadeselect') props.dictCode ??= field.dictCode;
    if (Object.keys(props).length) field.props = props;
    if (!meta && mergedValidationRules.length) field.validation = mergedValidationRules;
    resolved.set(rawField, field);
    return field;
  };
}
