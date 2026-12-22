import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useParams, useSearchParams } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardViewByCode from '../view.$code';

const { findByCode, dashboardViewer, hasPermission, identity } = vi.hoisted(() => ({
  identity: vi.fn(),
  findByCode: vi.fn(),
  dashboardViewer: vi.fn(),
  hasPermission: vi.fn(),
}));

vi.mock('~/contexts/AuthContext', () => ({
  useAuth: identity,
  usePermissions: () => ({ hasPermission }),
}));

vi.mock('~/plugins/core-dashboard/services/dashboardService', () => ({
  dashboardService: { findByCode },
}));

vi.mock('~/plugins/core-dashboard/components/DashboardViewer', () => ({
  DashboardViewer: (props: unknown) => {
    dashboardViewer(props);
    return <div data-testid="dashboard-viewer" />;
  },
}));

vi.mock('~/framework/smart/components/data-tools/ExportPdfButton', () => ({
  ExportPdfButton: () => <button type="button">Export</button>,
}));

vi.mock('~/contexts/ToastContext', () => ({
  useToastContext: () => ({ showSuccessToast: vi.fn() }),
}));

vi.mock('~/contexts/I18nContext', () => ({
  useI18n: () => ({
    locale: 'zh-CN',
    t: (key: string) => ({
      'page.crm_account_360.title': '客户360°视图',
      'page.crm_account_360.description': '客户关键指标、近期商机与活动全景',
    })[key] ?? key,
  }),
}));

describe('DashboardViewByCode responsive header', () => {
  beforeEach(() => {
    identity.mockReturnValue({ user: { tenantId: 1, pid: 'reader' } });
    hasPermission.mockReset().mockReturnValue(true);
    dashboardViewer.mockReset();
    vi.mocked(useParams).mockReturnValue({ code: 'billing_dashboard' });
    vi.mocked(useSearchParams).mockReturnValue([new URLSearchParams(), vi.fn()]);
    findByCode.mockResolvedValue({
      pid: 'dashboard-pid',
      code: 'billing_dashboard',
      title: '计费运营驾驶舱',
      description: '一段可能很长、但不应挤压操作区的说明',
      widgets: [],
      layoutConfig: { columns: 12, rowHeight: 80, gap: 16 },
    });
  });

  it('drops the previous dashboard immediately when the playback identity changes', async () => {
    const view = render(<MemoryRouter><DashboardViewByCode /></MemoryRouter>);
    await screen.findByTestId('dashboard-viewer');
    identity.mockReturnValue({ user: { tenantId: 2, pid: 'reader' } });
    findByCode.mockRejectedValue(new Error('Denied'));
    view.rerender(<MemoryRouter><DashboardViewByCode /></MemoryRouter>);
    expect(screen.queryByTestId('dashboard-viewer')).not.toBeInTheDocument();
    expect(await screen.findByText(/未找到仪表盘/)).toBeVisible();
  });

  it('keeps the dashboard visible without offering edit to a read-only user', async () => {
    hasPermission.mockImplementation(code => code === 'dashboard.read');
    render(<MemoryRouter><DashboardViewByCode /></MemoryRouter>);
    await screen.findByTestId('dashboard-viewer');
    expect(screen.queryByRole('link', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刷新' })).toBeVisible();
  });

  it('offers the existing designer only when dashboard.update is granted', async () => {
    hasPermission.mockImplementation(code => code === 'dashboard.update');
    render(<MemoryRouter><DashboardViewByCode /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: '编辑' }))
      .toHaveAttribute('href', '/dashboard-designer/dashboard-pid');
  });

  it('removes the edit entry when write permission is revoked', async () => {
    const view = render(<MemoryRouter><DashboardViewByCode /></MemoryRouter>);
    await screen.findByRole('link', { name: '编辑' });
    hasPermission.mockReturnValue(false);
    view.rerender(<MemoryRouter><DashboardViewByCode /></MemoryRouter>);
    expect(screen.queryByRole('link', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.getByTestId('dashboard-viewer')).toBeVisible();
  });

  it('materializes record-scoped widget data and drill-down values from the URL', async () => {
    vi.mocked(useSearchParams).mockReturnValue([
      new URLSearchParams('recordPid=ACC-001'),
      vi.fn(),
    ]);
    findByCode.mockResolvedValue({
      pid: 'account-dashboard-pid',
      code: 'crm_account_360',
      title: '$i18n:page.crm_account_360.title',
      description: '$i18n:page.crm_account_360.description',
      widgets: [
        {
          id: 'contacts',
          config: {
            dataSource: { parameters: { accountId: '${recordPid}' } },
            drillDown: { filters: [{ value: '${recordPid}' }] },
          },
        },
      ],
      layoutConfig: { columns: 12, rowHeight: 80, gap: 16 },
    });

    render(
      <MemoryRouter initialEntries={['/dashboards/view/crm_account_360?recordPid=ACC-001']}>
        <DashboardViewByCode />
      </MemoryRouter>,
    );

    await screen.findByTestId('dashboard-viewer');
    expect(screen.getByRole('heading', { name: '客户360°视图' })).toBeVisible();
    expect(screen.getByText('客户关键指标、近期商机与活动全景')).toBeVisible();
    await waitFor(() => {
      expect(dashboardViewer).toHaveBeenLastCalledWith(
        expect.objectContaining({
          title: '客户360°视图',
          hideWidgetActions: true,
          widgets: [
            expect.objectContaining({
              config: {
                dataSource: { parameters: { accountId: 'ACC-001' } },
                drillDown: { filters: [{ value: 'ACC-001' }] },
              },
            }),
          ],
        }),
      );
    });
  });

  it('keeps refresh action on one line when title space is constrained', async () => {
    render(
      <MemoryRouter>
        <DashboardViewByCode />
      </MemoryRouter>,
    );

    const refresh = await screen.findByRole('button', { name: /刷新/ });
    expect(refresh).toHaveClass('shrink-0', 'whitespace-nowrap');
    expect(refresh.parentElement).toHaveClass('shrink-0');
  });
});
