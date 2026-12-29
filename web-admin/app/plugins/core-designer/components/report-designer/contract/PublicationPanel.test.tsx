import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PublicationPanel } from './PublicationPanel';
import { request } from '../services/reportDesignerService';
vi.mock('../services/reportDesignerService', () => ({ request: vi.fn() }));
vi.mock('./grid/GridSetup', () => ({
  buttonClass: '',
  useLabel: () => (_: string, en: string) => en,
}));
vi.mock('./PublicationAudience', () => ({
  PublicationAudience: () => null,
  complete: Boolean,
  scopeOf: () => 'all',
  useScopes: () => ({ all: 'All readers' }),
}));
vi.mock('./ReviewPanel', () => ({ ReviewPanel: () => null }));
afterEach(cleanup);
it('compares the audience and acknowledges withdrawal only after the server confirms it', async () => {
  const current = {
    role: 'sales',
    title: 'Orders',
    revision: 2,
    generation: 2,
    action: 'PUBLISH',
    created: '2026-12-29',
  };
  vi.mocked(request)
    .mockResolvedValueOnce([current, { ...current, generation: 1, revision: 1, role: 'finance' }])
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ ...current, generation: 3, action: 'WITHDRAW' });
  render(<PublicationPanel pid="orders" revision={3} blocked status="Invalid formula" />);
  fireEvent.click(screen.getByText(/Publication and access/));
  fireEvent.click(await screen.findByText('Compare releases #1'));
  expect(screen.getByTestId('release-comparison').textContent).toContain('Audience changed');
  expect((screen.getByText('Publish revision v3') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Withdraw release'));
  await screen.findByRole('alert');
  expect(screen.queryByTestId('release-receipt')).toBeNull();
  fireEvent.click(screen.getByText('Withdraw release'));
  expect((await screen.findByTestId('release-receipt')).textContent).toContain(
    'cannot be recalled',
  );
  expect(screen.queryByText('Open reader')).toBeNull();
});
