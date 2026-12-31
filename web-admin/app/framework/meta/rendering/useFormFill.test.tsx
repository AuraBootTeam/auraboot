// @vitest-environment jsdom
import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useFormFill } from './useFormFill';

function setup() {
  const hook = renderHook(
    ({ locked, identity }: { locked: boolean; identity: string }) => {
      const [values, set] = useState<Record<string, unknown>>({ name: 'manual' });
      const fill = useFormFill(
        identity,
        'customer',
        [
          { code: 'name', label: 'Name', type: 'string', locked },
          { code: 'email', label: 'Email', type: 'string' },
        ],
        values,
        set,
        true,
      );
      return { ...fill, values, set };
    },
    { initialProps: { locked: false, identity: 'a' } },
  );
  act(() => {
    hook.result.current.target.apply({ name: 'suggested', email: 'demo@example.test' });
  });
  return hook;
}

it('accepts and reverts one conflict without undoing another draft field', () => {
  const { result } = setup();
  expect(result.current.receipt?.conflicts).toEqual(['name']);
  act(() => result.current.reviewField('name', 'accept'));
  expect(result.current.values.name).toBe('suggested');
  act(() => result.current.reviewField('name', 'revert'));
  expect(result.current.values).toEqual({ name: 'manual', email: 'demo@example.test' });
});

it('protects later edits and allows keeping the original value', () => {
  const { result } = setup();
  act(() => result.current.set({ ...result.current.values, name: 'later' }));
  act(() => result.current.reviewField('name', 'accept'));
  expect(result.current.values.name).toBe('later');
  act(() => result.current.reviewField('name', 'keep'));
  expect(result.current.receipt?.conflicts).toEqual([]);
});

it('rechecks writable fields and form identity before accepting', () => {
  const { result, rerender } = setup();
  rerender({ locked: true, identity: 'a' });
  act(() => result.current.reviewField('name', 'accept'));
  expect(result.current.values.name).toBe('manual');
  rerender({ locked: false, identity: 'b' });
  act(() => result.current.reviewField('name', 'accept'));
  expect(result.current.values.name).toBe('manual');
  expect(result.current.receipt).toBeNull();
});
