import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useComputedFields } from '../useComputedFields';

it('keeps empty results stable but clears previous computations on disable', () => {
  const fields = [{
    fieldCode: 'total', type: 'computed_readonly' as const,
    expression: '1 + 2', dependencies: [],
  }];
  const formData = {};
  const { result, rerender } = renderHook(
    (enabled: boolean) => useComputedFields({ fields: enabled ? fields : [], formData, enabled }),
    { initialProps: false },
  );
  const empty = result.current;
  rerender(false);
  expect(result.current.results).toBe(empty.results);
  expect(result.current.computedValues).toBe(empty.computedValues);
  rerender(true);
  expect(result.current.results.has('total')).toBe(true);
  rerender(false);
  expect(result.current.results.size).toBe(0);
  expect(result.current.computedValues).toEqual({});
  expect(result.current.isComputed('total')).toBe(false);
});
