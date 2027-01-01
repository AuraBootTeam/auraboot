import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { pinnedField, PinnedCommandInput } from './PinnedCommandInput';

const button = {
  code: 'enter', pinnedInputField: 'serial', permissionCode: 'work',
  action: { type: 'command' as const, command: 'operation:enter', inputFields: [
    { field: 'serial', type: 'text' }, { field: 'side', type: 'select' },
  ] },
};

it('requires permission, visibility and an existing text field', () => {
  expect(pinnedField(button, () => false, () => true)).toBe(false);
  expect(pinnedField(button, () => true, () => false)).toBe(false);
  expect(pinnedField({ ...button, pinnedInputField: 'side' }, () => true, () => true)).toBe(false);
  expect(pinnedField(button, () => true, () => true)).toBe(true);
});

it('prefills only the designated input and preserves the command confirmation', () => {
  const handleAction = vi.fn();
  const view = render(<PinnedCommandInput button={button} recordData={{ pid: 'op' }} label="Scan"
    evaluateVisibleWhen={() => true} actionLoading={false} handleAction={handleAction} locale="en" t={x => x} />);
  const input = view.getByRole('textbox');
  fireEvent.change(input, { target: { value: '  PN:J10 ' } });
  fireEvent.submit(view.getByTestId('pinned-command'));
  expect(handleAction.mock.calls[0][0].action.inputFields).toEqual([
    { field: 'serial', type: 'text', defaultValue: 'PN:J10' }, { field: 'side', type: 'select' },
  ]);
  expect(input).toHaveValue('');
  expect(button.action.inputFields[0]).not.toHaveProperty('defaultValue');
});

it('keeps invalid scan input out of dialog defaults and respects busy state', () => {
  const handleAction = vi.fn();
  const props = { button, recordData: { pid: 'op' }, label: 'Scan', evaluateVisibleWhen: () => true,
    handleAction, locale: 'en', t: (key: string) => key };
  const view = render(<PinnedCommandInput {...props} actionLoading={false} />);
  const input = view.getByRole('textbox');
  fireEvent.input(input, { target: { value: '${record.pid}' } });
  fireEvent.submit(view.getByTestId('pinned-command'));
  expect(input).toBeInvalid();
  fireEvent.input(input, { target: { value: 'B2' } });
  expect(input).toBeValid();
  view.rerender(<PinnedCommandInput {...props} actionLoading />);
  expect(input).toBeDisabled();
  fireEvent.submit(view.getByTestId('pinned-command'));
  expect(handleAction).not.toHaveBeenCalled();
});
