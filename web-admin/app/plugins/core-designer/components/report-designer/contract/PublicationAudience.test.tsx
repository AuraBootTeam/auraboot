import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { complete, PublicationAudience, scopeOf } from './PublicationAudience';
import { request } from '../services/reportDesignerService';
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
vi.mock('./grid/GridSetup', () => ({
  useLabel: () => (_zh: string, en: string) => en,
  inputClass: '',
  buttonClass: '',
}));
vi.mock('./GrantPicker', () => ({
  GrantPicker: ({ onChange }: { onChange: (v: string) => void }) => (
    <button onClick={() => onChange('bob')}>Pick Bob</button>
  ),
}));
afterEach(cleanup);
it('never turns a cleared member or department selection into all readers', () => {
  for (const value of ['', '@user:', '@user:a,', '@department:', '@department_tree:', '@x:a'])
    expect(complete(value)).toBe(false);
  expect(scopeOf('*')).toBe('all');
  expect(scopeOf('sales')).toBe('role');
  expect(complete('@user:alice,bob')).toBe(true);
});
it('discards a permission result after revision or audience changes', async () => {
  const grant = vi.fn();
  const panel = (revision: number, role = '*') => (
    <PublicationAudience
      api="/api/report-publications/demo"
      revision={revision}
      role={role}
      grant={grant}
    />
  );
  const { rerender } = render(panel(2));
  fireEvent.click(screen.getByText('Simulate reader'));
  vi.mocked(request).mockResolvedValue({ audience: true, folder: true, view: true, export: false });
  fireEvent.click(screen.getByText('Pick Bob'));
  fireEvent.click(screen.getByText('Check access'));
  await screen.findByText('Export · Denied');
  rerender(panel(3));
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(screen.getByText('Pick Bob'));
  fireEvent.click(screen.getByText('Check access'));
  await screen.findByText('View · Allowed');
  rerender(panel(3, '@department:east'));
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.change(screen.getByLabelText('Share with'), { target: { value: 'user' } });
  expect(grant).toHaveBeenCalledWith('@user:');
});
