import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ReportShelf } from '../ReportShelf';

const { auth, api } = vi.hoisted(() => ({
  auth: { allowed: true, impersonation: false, user: { tenantId: 1, pid: 'first' } },
  api: vi.fn(),
}));
vi.mock('~/contexts/AuthContext', () => ({
  useAuth: () => ({
    ...auth,
    hasPermission: (p: string) => auth.allowed && p === 'report.definition.view',
  }),
}));
vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => ({ locale: 'en-US' }) }));
vi.mock('~/shared/services/http-client', () => ({ fetchResult: api }));
const view = () => (
  <MemoryRouter>
    <ReportShelf />
  </MemoryRouter>
);
const open = () => fireEvent.click(screen.getByText('My reports'));
const refresh = () => fireEvent.click(screen.getByLabelText('Refresh reports'));
const result = (title: string) => ({
  code: '0',
  data: [{ pid: 'a', title, revision: 2, favorite: true, folder: 'East' }],
});
beforeEach(() => {
  api.mockReset();
  auth.allowed = true;
  auth.impersonation = false;
  auth.user.pid = 'first';
});
it('does not fetch for denied and impersonated users or an unopened shelf', () => {
  auth.allowed = false;
  const { rerender } = render(view());
  expect(screen.queryByText('My reports')).toBeNull();
  auth.allowed = true;
  auth.impersonation = true;
  rerender(view());
  expect(screen.queryByText('My reports')).toBeNull();
  auth.impersonation = false;
  rerender(view());
  expect(screen.getByText('My reports')).toBeVisible();
  expect(api).not.toHaveBeenCalled();
});
it('discards a late response, clears the list on failed refresh and isolates sessions', async () => {
  let finish!: (v: unknown) => void;
  api
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(result('Current'))
    .mockResolvedValueOnce({ code: '403', data: result('Hidden').data })
    .mockResolvedValueOnce(result('Restored'));
  const { rerender } = render(view());
  open();
  refresh();
  await screen.findByText('Current');
  await act(async () => {
    finish(result('Late'));
  });
  expect(screen.queryByText('Late')).toBeNull();
  refresh();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load');
  expect(screen.queryByText('Current')).toBeNull();
  expect(screen.queryByText('Hidden')).toBeNull();
  refresh();
  await screen.findByText('Restored');
  auth.user.pid = 'second';
  rerender(view());
  expect(screen.queryByText('Restored')).toBeNull();
  expect(screen.getByRole('button', { name: 'My reports' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});
it('shows six at a time, searches folders and refreshes access when focused', async () => {
  api
    .mockResolvedValueOnce({
      code: '0',
      data: Array.from({ length: 7 }, (_, i) => ({
        pid: 'p' + i,
        title: 'Report ' + i,
        revision: 1,
        favorite: true,
        folder: 'Team ' + i,
      })),
    })
    .mockResolvedValueOnce({ code: '0', data: [] });
  render(view());
  open();
  fireEvent.click(await screen.findByText('Show more'));
  expect(screen.getByText('Report 6')).toBeVisible();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'team 6' } });
  expect(screen.queryByText('Report 1')).toBeNull();
  expect(screen.getByText('Report 6')).toBeVisible();
  fireEvent.focus(window);
  await screen.findByText('No matching reports');
  expect(screen.queryByText('Report 6')).toBeNull();
});
