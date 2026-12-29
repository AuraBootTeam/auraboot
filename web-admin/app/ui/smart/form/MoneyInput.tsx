/**
 * MoneyInput Component
 *
 * Currency-aware number input with symbol prefix pill, thousand separators,
 * and optional base currency equivalent display.
 *
 * Features:
 * - Currency symbol shown as a gray background pill prefix inside the input
 * - Thousand separator formatting in display/readOnly mode (e.g., 12,345.67)
 * - Input mode: plain number input without separators, auto-format on blur
 * - Precision enforcement: truncate to N decimal places on blur
 * - ReadOnly mode: formatted value with currency symbol, no input border
 * - Range indicator below input when min/max are set
 *
 * Activated by `extension.renderComponent: "money"` or `dataType: "money"`.
 *
 * @since 3.3.0
 */

import React, { useRef, useCallback, useMemo, useState, useEffect } from 'react';
import type { FormFieldProps } from '~/framework/smart/schema/smart-components';
import { useSmartField } from '~/plugins/core-designer/components/studio/hooks/runtime/useSmartComponent';
import { useSmartFieldContract } from '~/plugins/core-designer/components/studio/hooks/runtime/useSmartFieldContract';
import { useSmartFieldMeta } from '~/plugins/core-designer/components/studio/hooks/runtime/useSmartFieldMeta';
import { useSmartText } from '~/utils/i18n';
import { FieldBase } from '~/ui/ui/field-base';

const designerCurrencySymbols = new Map([
  ['CNY', '¥'], ['JPY', '¥'], ['EUR', '€'], ['USD', '$'],
]);

export interface MoneyInputProps extends FormFieldProps {
  min?: number;
  max?: number;
  precision?: number;
  size?: 'small' | 'medium' | 'large';
  variant?: 'default' | 'outline' | 'filled';
  readOnly?: boolean;
  /** ISO 4217 currency code, e.g. "usd" */
  currencyCode?: string;
  currency?: string;
  /** Display symbol, e.g. "$" */
  currencySymbol?: string;
  /** Base (home) currency symbol, e.g. "Y" */
  baseCurrencySymbol?: string;
  /** Exchange rate from this currency to base currency */
  exchangeRate?: number;
  /** Whether to show base currency equivalent line (default true) */
  showBaseEquivalent?: boolean;
  className?: string;
}

const SIZE_CONFIG = {
  small: { height: 'h-8', text: 'text-sm', pill: 'px-2 py-0.5 text-xs', input: 'px-2' },
  medium: { height: 'h-[var(--ds-control-field)]', text: 'text-sm', pill: 'px-2.5 py-1 text-sm', input: 'px-3' },
  large: { height: 'h-12', text: 'text-base', pill: 'px-3 py-1.5 text-base', input: 'px-4' },
} as const;

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(/[,\s]/g, '');
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

const MoneyInput: React.FC<MoneyInputProps> = ({
  name,
  label,
  placeholder,
  value,
  defaultValue,
  required = false,
  disabled = false,
  readOnly = false,
  min,
  max,
  precision: requestedPrecision = 2,
  size = 'medium',
  currency,
  currencySymbol = currency ? designerCurrencySymbols.get(currency) ?? '' : '',
  baseCurrencySymbol = '\u00a5',
  exchangeRate,
  showBaseEquivalent = true,
  className = '',
  validationRules = [],
  context,
  expressions = {},
  visible,
  onChange,
  onBlur,
  onFocus,
}) => {
  const precision = Number.isFinite(requestedPrecision) ? Math.max(0, Math.min(20, Math.trunc(requestedPrecision))) : 2;
  const st = useSmartText();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [editingValue, setEditingValue] = useState('');

  const {
    labelText,
    placeholderText,
    helpText: helpTextText,
    required: requiredValue,
    disabled: disabledValue,
    visible: isVisible,
  } = useSmartFieldContract({
    label,
    placeholder,
    required,
    disabled,
    expressions,
    context,
    visible,
  });

  const field = useSmartField<number | undefined>({
    name,
    value,
    defaultValue,
    required: requiredValue,
    validationRules,
    context,
    onChange,
    onBlur,
  });

  const meta = useSmartFieldMeta({ field });
  const errorText = meta.meta.error ? st(meta.meta.error) : undefined;

  const sizeConfig = SIZE_CONFIG[size];

  // Intl formatter for display (with thousand separators)
  const displayFormatter = useMemo(
    () =>
      new Intl.NumberFormat('en-US', {
        minimumFractionDigits: precision,
        maximumFractionDigits: precision,
      }),
    [precision],
  );

  // Format number for display with thousand separators
  const formatDisplay = useCallback(
    (val: unknown): string => {
      const normalized = toFiniteNumber(val);
      if (normalized === undefined) return '';
      return displayFormatter.format(normalized);
    },
    [displayFormatter],
  );

  // Format value for edit mode (no thousand separators, just precision)
  const formatEdit = useCallback(
    (val: unknown): string => {
      const normalized = toFiniteNumber(val);
      if (normalized === undefined) return '';
      return precision > 0 ? normalized.toFixed(precision) : String(normalized);
    },
    [precision],
  );

  // Parse input string to number
  const parseValue = useCallback(
    (str: string): number | undefined => {
      // Strip thousand separators and whitespace
      const cleaned = str.replace(/[,\s]/g, '');
      if (cleaned === '' || cleaned === '-') return undefined;
      const num = parseFloat(cleaned);
      if (isNaN(num)) return undefined;
      return precision > 0 ? parseFloat(num.toFixed(precision)) : num;
    },
    [precision],
  );

  useEffect(() => {
    if (!isFocused) {
      setEditingValue(formatEdit(field.value));
    }
  }, [field.value, formatEdit, isFocused]);

  // Clamp value to min/max
  const clampValue = useCallback(
    (val: number | undefined): number | undefined => {
      if (val === undefined) return undefined;
      let result = val;
      if (min !== undefined && result < min) result = min;
      if (max !== undefined && result > max) result = max;
      return result;
    },
    [min, max],
  );

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextEditingValue = e.target.value;
    setEditingValue(nextEditingValue);
    const parsed = parseValue(nextEditingValue);
    field.setValue(parsed);
  };

  const handleBlur = () => {
    setIsFocused(false);
    const currentValue = toFiniteNumber(field.value);
    const clamped = clampValue(currentValue);
    if (clamped !== currentValue) {
      field.setValue(clamped);
      setEditingValue(formatEdit(clamped));
    }
    field.onBlur();
  };

  const handleFocus = () => {
    setIsFocused(true);
    setEditingValue(formatEdit(field.value));
    onFocus?.();
  };

  // Compute base currency equivalent
  const baseEquivalent = useMemo(() => {
    if (!showBaseEquivalent || !exchangeRate || exchangeRate === 1) return null;
    const numericValue = toFiniteNumber(field.value);
    if (numericValue === undefined) return null;
    const converted = numericValue * exchangeRate;
    return {
      amount: displayFormatter.format(converted),
      rate: exchangeRate.toFixed(4),
    };
  }, [field.value, exchangeRate, showBaseEquivalent, displayFormatter]);

  if (!isVisible) {
    return null;
  }

  // Determine the display value: formatted with separators when not focused, plain when editing
  const displayValue = isFocused ? editingValue : formatDisplay(field.value);

  const hasError = meta.showError;

  // Read-only display
  if (readOnly) {
    const hasValue = toFiniteNumber(field.value) !== undefined;

    return (
      <FieldBase
        id={name}
        label={labelText}
        required={requiredValue}
        helpText={helpTextText}
        className="mb-4"
      >
        <div className="flex items-baseline gap-1 py-2">
          {hasValue ? (
            <>
              {currencySymbol && (
                <span className="text-body text-text-2 font-medium">{currencySymbol}</span>
              )}
              <span className="text-text text-lg font-semibold tabular-nums">
                {formatDisplay(field.value)}
              </span>
            </>
          ) : (
            <span className="text-body text-text-3">-</span>
          )}
          {baseEquivalent && (
            <span className="text-aux text-text-3 ml-2">
              \u2248 {baseCurrencySymbol}
              {baseEquivalent.amount} @ {baseEquivalent.rate}
            </span>
          )}
        </div>
      </FieldBase>
    );
  }

  // Variant-based border colors
  const borderColor = hasError
    ? 'border-status-red'
    : isFocused
      ? 'border-accent shadow-focus'
      : 'border-border-strong hover:border-text-3';

  return (
    <FieldBase
      id={name}
      label={labelText}
      required={requiredValue}
      helpText={helpTextText}
      error={hasError ? errorText : undefined}
      className="mb-4"
    >
      <div
        className={`rounded-control bg-panel shadow-card flex items-center overflow-hidden border transition-all duration-150 ${borderColor} ${sizeConfig.height} ${className}`}
      >
        {/* Currency symbol pill prefix */}
        {currencySymbol && (
          <div
            className={`border-border bg-subtle text-text-2 flex h-full shrink-0 items-center border-r font-medium select-none ${sizeConfig.pill}`}
          >
            {currencySymbol}
          </div>
        )}

        <input
          ref={inputRef}
          id={name}
          name={name}
          type="text"
          inputMode="decimal"
          value={displayValue}
          placeholder={placeholderText || formatDisplay(0)}
          disabled={disabledValue}
          className={`text-text placeholder:text-text-3 h-full w-full border-none bg-transparent text-right tabular-nums outline-none ${sizeConfig.input} ${sizeConfig.text}`}
          onChange={handleChange}
          onBlur={handleBlur}
          onFocus={handleFocus}
          aria-required={requiredValue}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={field.value}
        />
      </div>

      {/* Base currency equivalent */}
      {baseEquivalent && (
        <div className="text-aux text-text-3 mt-1.5 flex items-center gap-1">
          <svg
            className="h-3 w-3"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M1 8L4 4L7 6L11 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>
            \u2248 {baseCurrencySymbol}
            {baseEquivalent.amount}
          </span>
          <span className="text-text-3">|</span>
          <span>Rate: {baseEquivalent.rate}</span>
        </div>
      )}

      {/* Range indicator */}
      {(min !== undefined || max !== undefined) && (
        <div className="text-aux text-text-3 mt-1.5 flex items-center gap-1">
          <svg
            className="h-3 w-3"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path
              d="M2 6h8M2 6l2-2M2 6l2 2M10 6l-2-2M10 6l-2 2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span>
            {min !== undefined && max !== undefined
              ? `Range: ${currencySymbol}${displayFormatter.format(min)} \u2013 ${currencySymbol}${displayFormatter.format(max)}`
              : min !== undefined
                ? `Min: ${currencySymbol}${displayFormatter.format(min)}`
                : `Max: ${currencySymbol}${displayFormatter.format(max!)}`}
          </span>
        </div>
      )}
    </FieldBase>
  );
};

export { MoneyInput };
export default MoneyInput;
