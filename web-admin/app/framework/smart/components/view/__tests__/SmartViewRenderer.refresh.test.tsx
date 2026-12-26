import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { SavedView } from '~/framework/smart/types/savedView';
import { SmartViewRenderer } from '../SmartViewRenderer';

const fetch = vi.hoisted(() => vi.fn());
vi.mock('~/shared/services/http-client', () => ({ fetchResult: fetch }));
vi.mock('~/contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => false }) }));
vi.mock('~/framework/meta/rendering/ControlledFieldRenderer', () => ({
  ControlledFieldRenderer: () => <input aria-label="Name" />,
}));

it('refreshes the host list only after a successful form submission', async () => {
  const refresh = vi.fn();
  fetch.mockResolvedValueOnce({ code: '0', data: [{ code: 'name', dataType: 'string', displayName: 'Name' }] })
    .mockResolvedValueOnce({ code: '403', message: 'Access denied' })
    .mockResolvedValueOnce({ code: '0', data: { pid: 'created' } });
  const view = { viewType: 'form', modelCode: 'example', viewConfig: {} } as SavedView;
  render(<SmartViewRenderer view={view} onDataRefresh={refresh} />);
  const form = (await screen.findByLabelText('Name')).closest('form')!;
  fireEvent.submit(form);
  expect(await screen.findByText('Access denied')).toBeVisible();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.submit(form);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
});
