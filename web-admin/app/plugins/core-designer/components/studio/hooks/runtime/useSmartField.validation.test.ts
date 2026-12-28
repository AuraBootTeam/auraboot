import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useSmartField, type ValidationRule } from './useSmartComponent';

it('validates local input once and still validates restored values and blur', () => {
  const constraint = vi.fn(() => 3);
  const rule: ValidationRule = { type: 'maxLength', get maxLength() { return constraint(); } };
  const { result } = renderHook(() => {
    const [value, restore] = useState('');
    return { restore, field: useSmartField({ name: 'title', value, onChange: restore, validationRules: [rule] }) };
  });
  act(() => result.current.field.setValue('long'));
  expect(constraint).toHaveBeenCalledTimes(1);
  expect(result.current.field.isValid).toBe(false);
  act(() => result.current.restore('ok'));
  expect(result.current.field.isValid).toBe(true);
  expect(constraint).toHaveBeenCalledTimes(2);
  act(() => result.current.field.onBlur());
  expect(constraint).toHaveBeenCalledTimes(3);
});

it('evaluates custom rules with current linked values without mutating the shared context', () => {
  const { result } = renderHook(() => {
    const [value, setValue] = useState('');
    const context = Object.freeze({ global: {}, form: { copy: value } });
    return useSmartField({
      name: 'title', value, onChange: setValue, context,
      validationRules: [{ type: 'custom', validator: 'form.copy === currentValue' }],
    });
  });
  act(() => result.current.setValue('linked'));
  expect(result.current.isValid).toBe(true);
});
