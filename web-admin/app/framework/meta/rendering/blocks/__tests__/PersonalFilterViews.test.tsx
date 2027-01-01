import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PersonalFilterViews, filterSnapshot, restoreFilterSnapshot } from '../PersonalFilterViews';
import { ScopedStateManager } from '../../../runtime/state/scoped-state';

const mocks = vi.hoisted(() => ({
  getPersonalViews: vi.fn(),
  getView: vi.fn(),
  createView: vi.fn(),
  deleteView: vi.fn(),
  permission: vi.fn(),
}));
vi.mock('~/contexts/AuthContext', () => ({ usePermission: mocks.permission }));
vi.mock('~/shared/services/savedViewService', () => ({ savedViewService: mocks }));
vi.mock('~/utils/confirmDialog', () => ({ confirmDialog: async () => true }));

const view = {
  pid: 'v1',
  scope: 'personal',
  pageKey: 'queue',
  modelCode: 'item',
  viewType: 'table',
  name: 'Ready',
  viewConfig: {
    filters: [{ fieldCode: 'status', operator: 'eq', value: 'READY' }],
    columns: [{ fieldCode: 'price', visible: false }],
  },
};
function setup() {
  const manager = new ScopedStateManager({ locale: 'en', theme: 'light' } as any);
  manager.createScope('filters', {
    form: { phone: 'private', status: 'NEW' },
    state: { store: 'B' },
  });
  const runtime = {
    getSchema: () => ({
      pageKey: 'queue',
      modelCode: 'item',
      blocks: [
        {
          id: 'list',
          blockType: 'table',
          columns: [{ field: 'price', label: 'Price' }],
          props: { columnPreferences: { bind: 'hidden', fields: ['price'] } },
        },
      ],
    }),
    getScopeId: () => 'filters',
    getStateManager: () => manager,
    getContext: () => manager.getContext('filters'),
  };
  const search = vi.fn(async () => {});
  render(
    <PersonalFilterViews
      runtime={runtime as any}
      fields={[{ field: 'status' }, { field: 'phone' }] as any}
      config={{ fields: ['status'], table: 'list' }}
      search={search}
    />,
  );
  return { manager, search };
}
describe('personal workbench filters', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.permission.mockReturnValue(true);
    mocks.getPersonalViews.mockResolvedValue([
      view,
      { ...view, scope: 'team', name: 'Team' },
      { ...view, pageKey: 'other', name: 'Other' },
    ]);
    mocks.getView.mockResolvedValue(view);
  });
  it('only serializes declared fields and column visibility', () => {
    expect(
      filterSnapshot(
        { status: 'READY', phone: 'private', checked: ['pid'] },
        ['status'],
        ['price'],
        ['price', 'id'],
      ),
    ).toEqual(view.viewConfig);
  });
  it('rejects unknown fields and non-scalar values instead of broadening the query', () => {
    for (const [fieldCode, value] of [
      ['unknown', 'READY'],
      ['status', { expression: 'test' }],
    ] as const) {
      expect(() =>
        restoreFilterSnapshot({ filters: [{ fieldCode, operator: 'eq', value }] }, ['status'], []),
      ).toThrow();
    }
  });
  it('does not fetch or display when permission is missing', () => {
    mocks.permission.mockReturnValue(false);
    setup();
    expect(screen.queryByText(/My views/)).toBeNull();
    expect(mocks.getPersonalViews).not.toHaveBeenCalled();
  });
  it('rechecks the selected view, clears sensitive values and searches only in the current scope', async () => {
    const { manager, search } = setup();
    fireEvent.click(screen.getByRole('button', { name: /My views/ }));
    fireEvent.click(await screen.findByText('Ready'));
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    expect(mocks.getView).toHaveBeenCalledWith('v1');
    expect(manager.getScope('filters')?.form).toMatchObject({ status: 'READY', phone: null });
    expect(manager.getScope('filters')?.state).toMatchObject({ store: 'B', hidden: ['price'] });
  });
  it('keeps existing fields intact on revoked access', async () => {
    mocks.getView.mockRejectedValue(new Error('403'));
    const { manager, search } = setup();
    fireEvent.click(screen.getByRole('button', { name: /My views/ }));
    fireEvent.click(await screen.findByText('Ready'));
    await screen.findByRole('alert');
    expect(manager.getScope('filters')?.form).toMatchObject({ status: 'NEW', phone: 'private' });
    expect(search).not.toHaveBeenCalled();
  });
});
