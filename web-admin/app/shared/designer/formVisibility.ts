function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getStringProp(value: unknown) {
  return typeof value === 'string' ? value : '';
}

export function evaluateRuntimeVisibleWhen(rule: unknown, values: Record<string, unknown>): boolean {
  if (Array.isArray(rule)) return rule.every((item) => evaluateRuntimeVisibleWhen(item, values));
  if (!isRecord(rule)) return Boolean(rule);

  if (Array.isArray(rule.all)) {
    return rule.all.every((item) => evaluateRuntimeVisibleWhen(item, values));
  }
  if (Array.isArray(rule.any)) {
    return rule.any.some((item) => evaluateRuntimeVisibleWhen(item, values));
  }

  const field = getStringProp(rule.field);
  if (!field) return true;

  const actualValue = getRuntimeConditionValue(values, field);
  const expectedValue = rule.value;
  const operator = normalizeRuntimeVisibleOperator(rule.operator);

  if (operator === 'empty') return isRuntimeFieldValueEmpty(actualValue);
  if (operator === 'notempty') return !isRuntimeFieldValueEmpty(actualValue);
  if (operator === 'notequals') return !runtimeValuesEqual(actualValue, expectedValue);
  if (operator === 'contains') return runtimeValueContains(actualValue, expectedValue);
  if (operator === 'in') return runtimeValueContains(expectedValue, actualValue);
  if (operator === 'notin') return !runtimeValueContains(expectedValue, actualValue);
  if (operator === 'gt') return compareRuntimeNumbers(actualValue, expectedValue) > 0;
  if (operator === 'gte') return compareRuntimeNumbers(actualValue, expectedValue) >= 0;
  if (operator === 'lt') return compareRuntimeNumbers(actualValue, expectedValue) < 0;
  if (operator === 'lte') return compareRuntimeNumbers(actualValue, expectedValue) <= 0;

  return runtimeValuesEqual(actualValue, expectedValue);
}

function getRuntimeConditionValue(values: Record<string, unknown>, field: string): unknown {
  if (Object.prototype.hasOwnProperty.call(values, field)) return values[field];
  return field.split('.').reduce<unknown>((current, part) => {
    if (!isRecord(current)) return undefined;
    return current[part];
  }, values);
}

function normalizeRuntimeVisibleOperator(value: unknown): string {
  const operator = getStringProp(value).replace(/[_\s-]/g, '').toLowerCase();
  if (!operator) return 'equals';
  if (operator === 'neq' || operator === 'ne' || operator === 'notequal') return 'notequals';
  if (operator === 'notempty' || operator === 'exists') return 'notempty';
  if (operator === 'isempty' || operator === 'blank') return 'empty';
  if (operator === 'greaterthan') return 'gt';
  if (operator === 'greaterthanorequal') return 'gte';
  if (operator === 'lessthan') return 'lt';
  if (operator === 'lessthanorequal') return 'lte';
  return operator;
}

function runtimeValuesEqual(actualValue: unknown, expectedValue: unknown): boolean {
  if (Array.isArray(actualValue)) {
    return actualValue.some((item) => runtimeValuesEqual(item, expectedValue));
  }
  if (Array.isArray(expectedValue)) {
    return expectedValue.some((item) => runtimeValuesEqual(actualValue, item));
  }
  return String(actualValue ?? '') === String(expectedValue ?? '');
}

function runtimeValueContains(container: unknown, item: unknown): boolean {
  if (Array.isArray(container)) {
    return container.some((value) => runtimeValuesEqual(value, item));
  }
  return String(container ?? '').includes(String(item ?? ''));
}

function compareRuntimeNumbers(actualValue: unknown, expectedValue: unknown): number {
  const actualNumber = getRuntimeNumber(actualValue);
  const expectedNumber = getRuntimeNumber(expectedValue);
  if (actualNumber === null || expectedNumber === null) return Number.NaN;
  return actualNumber - expectedNumber;
}

export function getRuntimeNumber(value: unknown): number | null {
  const nextValue = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(nextValue) ? nextValue : null;
}

export function isRuntimeFieldValueEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (typeof value === 'boolean') return !value;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}
