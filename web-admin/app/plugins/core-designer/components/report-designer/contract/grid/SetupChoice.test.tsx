import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SetupChoice } from './SetupChoice';
vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
afterEach(cleanup);
const choices = [
  { value: 'orders', label: 'Orders' },
  { value: 'lines', label: 'Orders by customer' },
  { value: 'a', label: '财务' },
  { value: 'b', label: '财务' },
];
function mount() {
  const select = vi.fn();
  const props = {
    label: 'Model',
    search: 'Find by name',
    placeholder: 'Choose',
    value: '',
    options: choices,
    onSelect: select,
    className: '',
  };
  const view = render(<SetupChoice {...props} />);
  const trigger = screen.getByRole('button', { name: props.search });
  const open = () => {
    fireEvent.click(trigger);
    return screen.getByRole('searchbox');
  };
  return { select, open, trigger, props, view };
}
it('prioritizes a unique exact label, ignores a partial ambiguity, then returns focus', () => {
  const { select, open, trigger } = mount();
  const input = open();
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: 'order' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(select).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: ' ORDERS ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(select).toHaveBeenCalledWith('orders');
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole('searchbox')).toBeNull();
});
it('does not silently select duplicate names or commit IME composition', () => {
  const { select, open } = mount();
  const input = open();
  fireEvent.change(input, { target: { value: '财务' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.change(input, { target: { value: 'customer' } });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(select).toHaveBeenCalledWith('lines');
});
it('keeps cancellation and disabled states independent of native selection', () => {
  const { select, open, trigger, props, view } = mount();
  const input = open();
  fireEvent.change(input, { target: { value: 'unknown' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
  expect(select).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'orders' } });
  expect(select).toHaveBeenCalledWith('orders');
  view.rerender(<SetupChoice {...props} disabled />);
  expect(trigger.hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('combobox').hasAttribute('disabled')).toBe(true);
});
