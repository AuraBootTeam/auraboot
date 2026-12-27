import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FormDialogProvider } from '../FormDialogProvider';

vi.mock('~/contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('~/contexts/I18nContext', () => ({
  useI18n: () => ({ locale: 'en', t: (key: string, _args?: unknown, fallback?: string) => fallback ?? key }),
}));
vi.mock('~/contexts/TimezoneContext', () => ({ useTimezone: () => ({ timezone: 'UTC' }) }));

it('discards a cancelled request and delivers the next one during lazy loading', async () => {
  render(<MemoryRouter><FormDialogProvider><div /></FormDialogProvider></MemoryRouter>);
  const first = vi.fn(), second = vi.fn();
  function open(onCancel: () => void) {
    window.dispatchEvent(new CustomEvent('dialog:form', {
      detail: { title: 'Edit', fields: [], presentation: { showClose: true }, onCancel, onSubmit: vi.fn() },
    }));
  }
  act(() => {
    open(first);
    window.dispatchEvent(new CustomEvent('dialog:form:cancel'));
    open(second);
  });
  expect(first).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByTestId('form-dialog-close', {}, { timeout: 5000 }));
  expect(second).toHaveBeenCalledOnce();
  expect(first).toHaveBeenCalledOnce();
});

it('submits the first deferred request once under StrictMode without cancelling it', async () => {
  const onSubmit = vi.fn(), onCancel = vi.fn();
  render(
    <StrictMode>
      <MemoryRouter><FormDialogProvider><div /></FormDialogProvider></MemoryRouter>
    </StrictMode>,
  );
  act(() => {
    window.dispatchEvent(new CustomEvent('dialog:form', {
      detail: { title: 'Review', fields: [], submitLabel: 'Decide', onCancel, onSubmit },
    }));
  });
  const submit = await screen.findByRole('button', { name: 'Decide' }, { timeout: 5000 });
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.click(submit);
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(onCancel).not.toHaveBeenCalled();
});
