/**
 * DateRange - Date range picker for filter forms
 *
 * Outputs { start: string, end: string } value.
 * Supports defaultRange presets like THIS_MONTH, THIS_WEEK, LAST_MONTH.
 */

import React, { forwardRef, useEffect, useRef } from 'react';
import clsx from 'clsx';
import { CalendarDays } from 'lucide-react';
import { useSmartField } from '~/plugins/core-designer/components/studio/hooks/runtime/useSmartComponent';
import { useSmartFieldContract } from '~/plugins/core-designer/components/studio/hooks/runtime/useSmartFieldContract';
import { useSmartFieldMeta } from '~/plugins/core-designer/components/studio/hooks/runtime/useSmartFieldMeta';
import { useSmartText } from '~/utils/i18n';
import { FieldBase } from '~/ui/ui/field-base';
import { FieldControl } from '~/ui/ui/field-control';
import { FieldActionGroup } from '~/ui/ui/field-action-group';
import { FieldActionButton } from '~/ui/ui/field-action-button';
import {
  fieldSizeStyles,
  fieldVariantStyles,
  fieldErrorFocusStyles,
  fieldInputHeightStyles,
  fieldFocusStyles,
  fieldControlBase,
} from '~/ui/ui/field-styles';

interface DateRangeValue {
  start?: string;
  end?: string;
}

type DefaultRange =
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'this_quarter'
  | 'this_year';

interface DateRangeProps {
  name: string;
  label?: string;
  placeholder?: string;
  value?: DateRangeValue;
  defaultValue?: DateRangeValue;
  onChange?: (value: DateRangeValue | undefined) => void;
  onBlur?: () => void;
  onFocus?: () => void;
  onClear?: () => void;
  disabled?: boolean;
  required?: boolean;
  visible?: boolean | string;
  clearable?: boolean;
  inline?: boolean;
  size?: 'small' | 'medium' | 'large';
  variant?: 'default' | 'outline' | 'filled';
  defaultRange?: DefaultRange;
  displayFormat?: 'YYYY-MM-DD';
  minDate?: string;
  maxDate?: string;
  validationRules?: any[];
  expressions?: any;
  context?: any;
  className?: string;
}

const baseStyles = `${fieldControlBase} focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed`;

function computeDefaultRange(preset: DefaultRange): DateRangeValue {
  const today = new Date();
  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  switch (preset) {
    case 'today':
      return { start: fmt(today), end: fmt(today) };
    case 'yesterday': {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      return { start: fmt(yesterday), end: fmt(yesterday) };
    }
    case 'this_week': {
      const day = today.getDay();
      const monday = new Date(today);
      monday.setDate(today.getDate() - (day === 0 ? 6 : day - 1));
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      return { start: fmt(monday), end: fmt(sunday) };
    }
    case 'last_week': {
      const day = today.getDay();
      const lastMonday = new Date(today);
      lastMonday.setDate(today.getDate() - (day === 0 ? 6 : day - 1) - 7);
      const lastSunday = new Date(lastMonday);
      lastSunday.setDate(lastMonday.getDate() + 6);
      return { start: fmt(lastMonday), end: fmt(lastSunday) };
    }
    case 'this_month': {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      return { start: fmt(start), end: fmt(end) };
    }
    case 'last_month': {
      const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const end = new Date(today.getFullYear(), today.getMonth(), 0);
      return { start: fmt(start), end: fmt(end) };
    }
    case 'this_quarter': {
      const q = Math.floor(today.getMonth() / 3);
      const start = new Date(today.getFullYear(), q * 3, 1);
      const end = new Date(today.getFullYear(), q * 3 + 3, 0);
      return { start: fmt(start), end: fmt(end) };
    }
    case 'this_year': {
      const start = new Date(today.getFullYear(), 0, 1);
      const end = new Date(today.getFullYear(), 11, 31);
      return { start: fmt(start), end: fmt(end) };
    }
    default:
      return {};
  }
}

export const DateRange = forwardRef<HTMLDivElement, DateRangeProps>(
  (
    {
      name,
      label: propLabel,
      placeholder: propPlaceholder,
      value: propValue,
      defaultValue,
      onChange,
      onBlur,
      onFocus,
      onClear,
      disabled: propDisabled,
      required: propRequired,
      visible,
      clearable = true,
      inline = true,
      size = 'medium',
      variant = 'default',
      defaultRange,
      displayFormat,
      minDate,
      maxDate,
      validationRules = [],
      expressions = {},
      context = {},
      className,
    },
    ref,
  ) => {
    const st = useSmartText();
    const initializedRef = useRef(false);

    const {
      labelText,
      placeholderText: _placeholderText,
      required: requiredValue,
      disabled: disabledValue,
      visible: isVisible,
    } = useSmartFieldContract({
      label: propLabel,
      placeholder: propPlaceholder,
      required: propRequired,
      disabled: propDisabled,
      expressions,
      context,
      visible,
    });

    const field = useSmartField<DateRangeValue>({
      name,
      value: propValue,
      defaultValue: defaultValue,
      onChange,
      onBlur,
      validationRules,
      required: requiredValue,
      context,
    });

    // Apply defaultRange on mount if no value is set
    useEffect(() => {
      if (initializedRef.current) return;
      if (defaultRange && !field.value?.start && !field.value?.end) {
        const range = computeDefaultRange(defaultRange);
        field.setValue(range);
        initializedRef.current = true;
      }
    }, [defaultRange]); // eslint-disable-line react-hooks/exhaustive-deps

    const meta = useSmartFieldMeta({ field, externalError: undefined });
    const errorText = meta.meta.error ? st(meta.meta.error) : undefined;
    const finalVariant = meta.showError ? 'error' : variant;

    if (!isVisible) return null;

    const rangeValue = (field.value as DateRangeValue) ?? {};

    const handleClear = () => {
      field.setValue(undefined as any);
      onClear?.();
    };

    const hasValue = rangeValue.start || rangeValue.end;
    const isoDisplay = displayFormat === 'YYYY-MM-DD';

    const renderBoundary = (boundary: keyof DateRangeValue, min?: string, max?: string) => {
      const id = `${name}_${boundary}`;
      const value = rangeValue[boundary] || '';
      const styles = clsx(
        baseStyles,
        fieldSizeStyles[size],
        fieldInputHeightStyles[size],
        fieldVariantStyles[finalVariant],
        fieldFocusStyles,
        meta.showError && fieldErrorFocusStyles,
      );
      const label = boundary === 'start'
        ? st({ 'zh-CN': '开始日期', 'en-US': 'Start date' })
        : st({ 'zh-CN': '结束日期', 'en-US': 'End date' });

      // Date inputs always store ISO dates, but browsers choose their own visual order.
      // Keep the native input and calendar while rendering the ISO value as the visible face.
      const openPicker = (event: React.MouseEvent<HTMLInputElement> | React.KeyboardEvent<HTMLInputElement>) => {
        const input = event.currentTarget;
        if (!input.showPicker || input.disabled) return;
        if ('key' in event && event.key !== 'Enter' && event.key !== ' ') return;
        event.stopPropagation();
        try {
          input.showPicker();
          event.preventDefault();
        } catch (error) {
          // A browser may refuse the imperative picker in an embedded frame.
          if (!(error instanceof DOMException) || !['NotAllowedError', 'SecurityError'].includes(error.name)) throw error;
        }
      };
      const input = (
        <input
          type="date"
          id={id}
          name={id}
          value={value}
          min={min}
          max={max}
          disabled={disabledValue}
          onChange={(event) => field.setValue({ ...rangeValue, [boundary]: event.target.value })}
          onBlur={field.onBlur}
          onFocus={onFocus}
          data-testid={`daterange-${name}-${boundary}`}
          aria-label={isoDisplay ? label : undefined}
          onClick={isoDisplay ? openPicker : undefined}
          onKeyDown={isoDisplay ? openPicker : undefined}
          className={isoDisplay
            ? 'pointer-events-auto absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed'
            : clsx(styles, 'min-w-0 flex-1')}
        />
      );

      if (!isoDisplay) return input;

      return (
        <div className="relative min-w-32 flex-1">
          <div
            data-testid={`daterange-${name}-${boundary}-display`}
            className={clsx(styles, 'pointer-events-none flex items-center justify-between gap-2 tabular-nums',
              'focus-within:shadow-focus', disabledValue && 'opacity-50')}
          >
            <span aria-hidden="true" className={clsx('whitespace-nowrap', !value && 'text-text-3')}>{value || displayFormat}</span>
            <CalendarDays aria-hidden="true" className="shrink-0" size={14} />
            {input}
          </div>
        </div>
      );
    };

    return (
      <FieldBase
        id={name}
        label={labelText}
        required={requiredValue}
        inline={inline}
        className={isoDisplay ? '[&>div:first-child]:max-sm:flex-col' : undefined}
        controlClassName={isoDisplay ? 'min-w-0 max-sm:w-full' : undefined}
        error={meta.showError ? errorText : undefined}
      >
        <FieldControl inline={inline}>
          <div
            ref={ref}
            className={clsx('flex w-full items-center gap-2', isoDisplay && 'flex-wrap sm:flex-nowrap', className)}
            data-testid={`daterange-${name}`}
          >
            <div className={clsx('flex flex-1 items-center gap-2', isoDisplay ? 'min-w-max' : 'min-w-0')}>
              {renderBoundary('start', minDate, rangeValue.end || maxDate)}
              <span className="text-text-3 shrink-0">—</span>
              {renderBoundary('end', rangeValue.start || minDate, maxDate)}
            </div>
            {clearable && hasValue && !disabledValue && (
              <FieldActionGroup>
                <FieldActionButton
                  type="button"
                  onClick={handleClear}
                  aria-label={st({ 'zh-CN': '清除日期范围', 'en-US': 'Clear date range' })}
                  iconOnly
                >
                  <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </FieldActionButton>
              </FieldActionGroup>
            )}
          </div>
        </FieldControl>
      </FieldBase>
    );
  },
);

DateRange.displayName = 'DateRange';

export default DateRange;
