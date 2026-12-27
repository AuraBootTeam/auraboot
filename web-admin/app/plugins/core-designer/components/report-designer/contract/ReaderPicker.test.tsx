import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { GrantPicker } from './GrantPicker';
import { request } from '../services/reportDesignerService';
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
vi.mock('./grid/GridSetup', () => ({
  useLabel: () => (_zh: string, en: string) => en,
  inputClass: '',
  buttonClass: '',
}));
afterEach(cleanup);
it('selects the exact reader code without requesting the organization directory', async () => {
  const grant = vi.fn();
  vi.mocked(request).mockResolvedValue([
    { label: 'Finance', value: 'east' },
    { label: 'Finance', value: 'west' },
  ]);
  render(<GrantPicker kind="reader" single subject="" onChange={grant} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Finance' } });
  fireEvent.click(await screen.findByRole('checkbox', { name: /west/ }));
  expect(grant).toHaveBeenCalledWith('west', 'Finance');
  expect(
    vi
      .mocked(request)
      .mock.calls.every(([url]) => String(url).startsWith('/api/report-analysis/readers?')),
  ).toBe(true);
});
