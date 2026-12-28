import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EntryPanel } from './EntryPanel';
import { request } from '../../services/reportDesignerService';

vi.mock('~/contexts/AuthContext', () => ({ usePermission: () => true }));
vi.mock('~/shared/services/approvalAccess', () => ({ useApprovalAccess: () => undefined }));
vi.mock('../../services/reportDesignerService', () => ({ request: vi.fn() }));
vi.mock('./GridSetup', () => ({
  buttonClass: '',
  inputClass: '',
  useLabel: () => (_: string, en: string) => en,
}));
afterEach(cleanup);

it.each([
  [403, 'ENTRY_WRITE', 'revisions require update permission'],
  [403, 'ENTRY_ROWS', 'Access denied'],
  [401, 'ENTRY_WRITE', 'Access denied'],
] as const)('explains only confirmed write denials (%i, %s)', async (status, code, expected) => {
  vi.mocked(request).mockRejectedValueOnce(Object.assign(new Error(code), { status }));
  render(<EntryPanel target={{ pid: 'budget', generation: 1, revision: 1 }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Open entry' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(expected);
  expect(alert.textContent).not.toContain(code);
});
