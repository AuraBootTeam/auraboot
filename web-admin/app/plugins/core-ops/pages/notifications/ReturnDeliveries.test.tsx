import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReturnDeliveries } from './ReturnDeliveries';

const mocks = vi.hoisted(() => ({ request: vi.fn(), role: vi.fn(), permission: vi.fn() }));
vi.mock('~/contexts/AuthContext', () => ({
  useAuth: () => ({ hasRole: mocks.role, hasPermission: mocks.permission }),
}));
vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => ({ locale: 'zh-CN' }) }));
vi.mock('~/shared/services/http-client', () => ({ fetchResult: mocks.request }));

const entry = {
  eventId: 'return_001',
  eventType: 'inventory.production_material.returned.v1',
  failedAt: '2026-12-27T08:00:00Z',
  status: 'open',
  replayCount: 2,
  subject: 'inv_material_return/01MATR9H7TY6ZJTDJ112345678',
};
const detail = { deadLetter: entry, receipts: [], replayHistory: [] };
const ok = (data: unknown) => ({ code: '0', data });
const list = ok({ records: [entry], pages: 1, total: 1 });
const click = async (name: RegExp | string) =>
  fireEvent.click(await screen.findByRole('button', { name }));
async function inspect(value = detail) {
  mocks.request.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(value));
  render(<ReturnDeliveries />);
  await click(/退料回执异常/);
  await click(/核对回执/);
}

describe('Material return delivery operations', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.role.mockImplementation((role) => role === 'tenant_admin');
  });
  afterEach(cleanup);
  it('does not request or expose admin data to a warehouse operator', () => {
    mocks.role.mockReturnValue(false);
    render(<ReturnDeliveries />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it('loads only return events and refuses stale submissions without another post', async () => {
    await inspect();
    expect(mocks.request).toHaveBeenCalledWith('/api/admin/reliable-integration/dead-letters', {
      method: 'get',
      params: { status: 'open', eventType: entry.eventType, pageNum: 1, pageSize: 10 },
    });
    await click('重试原回执');
    fireEvent.change(screen.getByLabelText('处理原因'), { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: '确认重试' })).toBeDisabled();
    mocks.request.mockResolvedValueOnce({ code: '409' });
    fireEvent.change(screen.getByLabelText('处理原因'), { target: { value: ' 核对完成 ' } });
    await click('确认重试');
    expect(await screen.findByRole('alert')).toHaveTextContent('已更新');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/admin/reliable-integration/dead-letters/return_001/replay',
      { method: 'post', params: { expectedReplayCount: 2, reason: '核对完成' } },
    );
    expect(screen.queryByText('确认重试')).toBeNull();
  });
  it('requires explicit quarantine confirmation and re-reads the disposition', async () => {
    await inspect();
    await click('隔离回执');
    expect(screen.getByText(/隔离后无法再重试/)).toBeVisible();
    await click('取消');
    expect(mocks.request).toHaveBeenCalledTimes(2);
    await click('隔离回执');
    fireEvent.change(screen.getByLabelText('处理原因'), { target: { value: '暂停投递' } });
    mocks.request.mockResolvedValueOnce(ok({})).mockResolvedValueOnce(
      ok({
        ...detail,
        deadLetter: { ...entry, status: 'quarantined' },
        quarantine: { reason: '暂停投递' },
      }),
    );
    await click('确认隔离');
    expect(await screen.findByText(/隔离原因/)).toHaveTextContent('暂停投递');
    expect(screen.queryByText('重试原回执')).toBeNull();
  });
  it('does not show a mismatched event returned by the detail endpoint', async () => {
    await inspect({ ...detail, deadLetter: { ...entry, eventId: 'other' } });
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText('重试原回执')).toBeNull();
  });
  it('keeps application separate from replay and hides actions on an applied receipt', async () => {
    await inspect();
    await click('重试原回执');
    fireEvent.change(screen.getByLabelText('处理原因'), { target: { value: '确认' } });
    mocks.request
      .mockResolvedValueOnce(ok({}))
      .mockResolvedValueOnce(ok({ ...detail, deadLetter: { ...entry, status: 'replayed' } }));
    await click('确认重试');
    expect(await screen.findByText(/未确认 MES 应用/)).toBeVisible();
    mocks.request.mockResolvedValueOnce(
      ok({
        ...detail,
        receipts: [{ consumerCode: 'manufacturing.material-return-receipt.v1', status: 'applied' }],
      }),
    );
    await click('刷新');
    await waitFor(() => expect(screen.getByText(/MES 已应用/)).toBeVisible());
    expect(screen.queryByText('重试原回执')).toBeNull();
  });
  it('links to the source only when the warehouse read returns the same record', async () => {
    mocks.permission.mockImplementation((code) => code === 'model.inv_material_return.read');
    const pid = entry.subject.split('/')[1];
    mocks.request
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(ok(detail))
      .mockResolvedValueOnce(ok({ pid, inv_mr_code: 'MR-421' }));
    render(<ReturnDeliveries />);
    await click(/退料回执异常/);
    await click(/核对回执/);
    expect(await screen.findByRole('link', { name: /MR-421/ })).toHaveAttribute(
      'href',
      '/p/inv_material_return/view/' + pid,
    );
    mocks.request
      .mockResolvedValueOnce(ok(detail))
      .mockResolvedValueOnce(ok({ pid: 'other', inv_mr_code: 'MR-555' }));
    await click('刷新');
    await screen.findByText('重试原回执');
    expect(screen.queryByRole('link')).toBeNull();
  });
  it('omits a malformed subject and never follows it', async () => {
    mocks.permission.mockReturnValue(true);
    await inspect({
      ...detail,
      deadLetter: { ...entry, subject: 'inv_material_return/../../other' },
    });
    await screen.findByText('重试原回执');
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('link')).toBeNull();
  });
});
