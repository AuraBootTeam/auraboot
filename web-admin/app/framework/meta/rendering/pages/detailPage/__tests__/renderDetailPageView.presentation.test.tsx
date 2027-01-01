import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { renderDetailPageView } from '../renderDetailPageView';
vi.mock('~/framework/meta/rendering/components/PrintButton', () => ({
  PrintButton: () => <button>Print</button>,
}));
vi.mock('~/framework/smart/components/data-tools/ExportPdfButton', () => ({
  ExportPdfButton: () => <button>Export PDF</button>,
}));
vi.mock('~/framework/meta/rendering/components/AsyncTaskModalContext', () => ({
  AsyncTaskModalHost: () => null,
}));
vi.mock('~/framework/meta/runtime/actions/FormDialog', () => ({ default: () => null }));
function args(presentation: object | null) {
  return {
    presentation,
    recordLoading: false,
    recordError: null,
    recordAccessDenied: false,
    recordNotFound: false,
    schema: {
      modelCode: 'case',
      title: 'Case details',
      extension: {
        presentation: 'workspace',
        headerTitleField: 'subject',
        workspaceShell: { headerHeight: 64, mobileHeaderHeight: 55 },
        showBack: false,
        showShare: false,
        showReport: false,
        showInlineApprovalPanel: false,
        detailBodyOrder: 'schema',
      },
      blocks: [],
    },
    tableName: 'case',
    recordData: { subject: 'Actual event subject' },
    locale: 'en',
    t: (key: string) => key,
    headerLayout: { container: '', actions: '' },
    location: { search: '', key: 'default' },
    pdfExportTargetRef: createRef(),
    effectiveHeaderToolbar: { buttons: [] },
    canManageRecordShares: false,
    shareDialogOpen: false,
    tabs: [],
    asideBlockIds: new Set(),
    workspaceContentBlocks: [],
    persistentHeaderBlocks: [],
    renderWorkspaceBlock: vi.fn(),
    topLevelDetailBlocks: [],
    directMiscBlocks: [],
    effectiveDirectFormBlocks: [],
    directSubTableBlocks: [],
    directMonthlyGridBlocks: [],
    directEmbeddedListBlocks: [],
    directSpecializedBlocks: [],
    headerMiscBlocks: [],
    DETAIL_SPECIALIZED_BLOCK_TYPES: new Set(),
  } as unknown as Parameters<typeof renderDetailPageView>[0];
}
describe('actual detail presentation body', () => {
  it('links directly to the configured list with its saved query rather than moving back in history', () => {
    const view = args(null);
    view.schema = { ...view.schema, extension: {
      ...view.schema?.extension,
      showBack: true,
      preserveListContext: true,
      returnListPath: '/p/c/record_list',
    } };
    view.location = { ...view.location, search: '?keyword=prototype&page=3', key: 'from-list' };
    render(<MemoryRouter>{renderDetailPageView(view)}</MemoryRouter>);
    expect(screen.getAllByRole('link', { name: 'Back' })[0])
      .toHaveAttribute('href', '/p/c/record_list?keyword=prototype&page=3');
  });

  it('leaves the sole event title to the modal host while retaining utilities and a zero minimum height', () => {
    render(
      <MemoryRouter>
        {renderDetailPageView(args({ mode: 'modal', footerTarget: null, onClose: vi.fn() }))}
      </MemoryRouter>,
    );
    expect(screen.queryByRole('heading', { name: 'Actual event subject' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeInTheDocument();
    expect(screen.getByTestId('ab:detail:case:container')).toHaveStyle({ minHeight: 0 });
  });
  it.each([undefined, false])('uses the standard utility menu unless explicitly overridden (%s)', (override) => {
    const view = args(null);
    view.schema = { ...view.schema, extension: { showReport: false, compactHeaderActions: override } };
    render(<MemoryRouter>{renderDetailPageView(view)}</MemoryRouter>);
    const menu = screen.queryByText('More actions');
    if (override === false) {
      expect(menu).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
    } else {
      expect(menu?.closest('details')).not.toHaveAttribute('open');
      expect(menu?.closest('details')).toContainElement(screen.getByText('Print'));
    }
  });

  it('checks only the active sidebar and avoids mounting denied content', () => {
    const view = args(null);
    const blocks = Array.from({ length: 100 }, (_, i) => ({
      id: 'panel-' + i, blockType: 'detail-section' as const, permissionCode: 'deny-' + i,
    }));
    const tab = { key: 'receipt', label: 'Receipt', blocks };
    view.tabs = [tab];
    view.activeTab = 0;
    view.activeDetailTab = { index: 0, tab };
    view.asideBlockIds = new Set(blocks.map(block => block.id));
    const check = vi.fn((_code: string) => false);
    view.hasPermission = check;
    render(<MemoryRouter>{renderDetailPageView(view)}</MemoryRouter>);
    expect(screen.queryByTestId('detail-workspace-aside')).not.toBeInTheDocument();
    expect(view.renderWorkspaceBlock).not.toHaveBeenCalled();
    expect(check.mock.calls.filter(call => String(call[0]).startsWith('deny-'))).toHaveLength(100);
  });

  it.each([undefined, 'compact'] as const)('applies workspace detail density %s independently of shell sizing', (detailWorkspaceDensity) => {
    const view = args(null);
    const tab = { key: 'receipt', label: 'Receipt', blocks: [] };
    view.schema = { ...view.schema!, extension: { ...view.schema?.extension, detailWorkspaceDensity } };
    view.tabs = [tab];
    view.activeTab = 0;
    view.activeDetailTab = { index: 0, tab };
    render(<MemoryRouter>{renderDetailPageView(view)}</MemoryRouter>);
    const main = screen.getByTestId('ab:detail:case:container');
    expect(main).toHaveClass(detailWorkspaceDensity ? 'px-4' : 'px-6');
    expect(main).toHaveStyle({ minHeight: 'calc(100vh - var(--workspace-header-height, 64px))' });
    expect(screen.getByTestId('detail-workspace-layout')).toHaveClass(detailWorkspaceDensity ? 'gap-3' : 'gap-5');
    expect(screen.getByRole('heading', { name: 'Actual event subject' }).closest('[data-print="hide"]'))
      .toHaveClass(detailWorkspaceDensity ? 'pb-3.5' : 'pb-6');
  });

  it.each([undefined, 'compact'] as const)('aligns a schema-ordered workspace body with mobile density %s', (detailWorkspaceDensity) => {
    const view = args(null);
    view.schema = { ...view.schema!, extension: { ...view.schema?.extension, detailBodyOrder: 'schema', detailWorkspaceDensity } };
    render(<MemoryRouter>{renderDetailPageView(view)}</MemoryRouter>);
    const body = screen.getByTestId('detail-schema-body');
    expect(body).toHaveClass(detailWorkspaceDensity ? 'space-y-3' : 'space-y-4');
    expect(body.parentElement).toHaveClass(detailWorkspaceDensity ? 'sm:p-5' : 'p-5');
    if (detailWorkspaceDensity) expect(body.parentElement).not.toHaveClass('p-5');
  });

  it('keeps direct workspaces stacked on phones and expands the aside on wide screens', () => {
    const view = args(null);
    view.schema = { ...view.schema!, extension: { presentation: 'workspace', detailAsideWidth: 'wide',
      detailWorkspaceDensity: 'compact', mobileTitleInShell: true, showBack: false } };
    view.asideBlockIds = new Set(['receipt']);
    render(<MemoryRouter>{renderDetailPageView(view)}</MemoryRouter>);
    expect(screen.getByTestId('detail-workspace-layout')).toHaveClass('grid-cols-1', 'xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]');
    expect(screen.getByTestId('detail-workspace-layout').parentElement).not.toHaveClass('p-5');
    expect(screen.getByRole('heading')).toHaveClass('sr-only', 'sm:not-sr-only');
  });

  it('keeps the normal detail heading and reads the same actual-height variable for its minimum height', () => {
    render(<MemoryRouter>{renderDetailPageView(args(null))}</MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Actual event subject' })).toBeInTheDocument();
    expect(screen.getByTestId('ab:detail:case:container')).toHaveStyle({
      minHeight: 'calc(100vh - var(--workspace-header-height, 64px))',
    });
  });
});

describe('detail permission recovery', () => {
  it.each([
    ['en', 'Go to home'],
    ['zh-CN', '返回首页'],
  ])('returns denied deep links to an accessible home in %s', (locale, label) => {
    render(
      <MemoryRouter>
        {renderDetailPageView({
          ...args(null),
          locale,
          recordError: 'Forbidden',
          recordAccessDenied: true,
        })}
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', '/home');
    expect(screen.getByRole('heading', { name: locale === 'en' ? 'Cannot access this record' : '无法访问此记录' })).toBeInTheDocument();
    expect(screen.queryByText('Actual event subject')).not.toBeInTheDocument();
  });

  it('keeps non-permission errors on the original model list', () => {
    render(
      <MemoryRouter>
        {renderDetailPageView({ ...args(null), recordError: 'Not found', recordNotFound: true })}
      </MemoryRouter>,
    );
    expect(screen.getByRole('link')).toHaveAttribute('href', '/p/case');
    expect(screen.getByRole('heading', { name: 'Record not found' })).toBeInTheDocument();
  });

  it.each([
    ['en', 'Unable to load record', 'This record could not be loaded. Reopen it later; if the problem persists, contact your administrator.'],
    ['zh-CN', '记录加载失败', '暂时无法加载此记录，请稍后重新打开；如果持续失败，请联系管理员。'],
  ])('distinguishes server read failures from missing records in %s', (locale, title, message) => {
    render(<MemoryRouter>{renderDetailPageView({
      ...args(null), locale, recordError: 'Internal system error',
    })}</MemoryRouter>);
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByText('Internal system error')).not.toBeInTheDocument();
    expect(screen.queryByText('Actual event subject')).not.toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/p/case');
  });

  it('retains an actionable read error instead of claiming the record does not exist', () => {
    render(<MemoryRouter>{renderDetailPageView({
      ...args(null), recordError: 'The address service is unavailable. Contact the administrator.',
    })}</MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Unable to load record' })).toBeInTheDocument();
    expect(screen.getByText('The address service is unavailable. Contact the administrator.')).toBeInTheDocument();
  });

  it('closes a denied modal without navigating its host', () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        {renderDetailPageView({
          ...args({ mode: 'modal', footerTarget: null, onClose }),
          closeLabel: 'Close',
          recordError: 'Forbidden',
          recordAccessDenied: true,
        })}
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('detail header business status', () => {
  it('does not display header values retained for a different record', () => {
    render(<MemoryRouter>{renderDetailPageView({
      ...args(null), recordData: { pid: 'current', subject: 'Current record' },
      runtime: { getContext: () => ({ form: { pid: 'previous', subject: 'Previous record' } }) } as any,
    } as Parameters<typeof renderDetailPageView>[0])}</MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Current record', exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Previous record')).not.toBeInTheDocument();
  });

  it('reflects refreshed form header facts without replacing the persisted record or drafts', () => {
    const base = args(null);
    const persisted = { subject: 'Original title', progress: 'ready', deadline_display: 'Original cutoff' };
    let form: Record<string, unknown> = {};
    const renderView = () => <MemoryRouter>{renderDetailPageView({
      ...base,
      schema: { ...base.schema, extension: { ...base.schema.extension,
        headerStatusField: 'progress', headerStatusDictCode: 'business_status', headerStatusTones: {ready:'success',collecting:'warning'}, headerSubtitleFields: ['deadline'], headerFacts: [{field:'buyerName',label:'Buyer'}],
      } },
      recordData: persisted,
      runtime: { getContext: () => ({ form }) } as any,
      enrichField: (field: any) => field,
      getDictItems: () => [{ value: 'ready', label: 'All replied' }, { value: 'collecting', label: 'Awaiting reply' }],
    } as Parameters<typeof renderDetailPageView>[0])}</MemoryRouter>;
    const view = render(renderView());
    expect(screen.getByText('All replied')).toHaveClass('text-status-green');
    form = { subject: 'Updated title', buyerName: 'Confirmed buyer', progress: 'collecting', deadline_display: 'Updated cutoff', rows: [{ quantity: '99' }] };
    view.rerender(renderView());
    expect(screen.getByRole('heading', { name: 'Updated title', exact: true })).toBeInTheDocument();
    expect(screen.getByText('Awaiting reply')).toHaveClass('text-status-amber');
    expect(screen.getByText('Updated cutoff')).toBeInTheDocument();
    expect(screen.getByTestId('detail-header-facts')).toHaveTextContent('Confirmed buyer');
    expect(persisted.progress).toBe('ready');
    expect(form.rows).toEqual([{ quantity: '99' }]);
  });

  it.each([['business_status', 'business_status'], [undefined, 'native_status']])(
    'uses the configured header dictionary %s while retaining the field default', (override, expected) => {
      const base = args(null);
      const getDictItems = vi.fn(() => [{ value: 'ready', label: 'All suppliers replied' }]);
      render(<MemoryRouter>{renderDetailPageView({
        ...base,
        schema: { ...base.schema, extension: { ...base.schema.extension, headerStatusField: 'progress', headerStatusDictCode: override } },
        recordData: { subject: 'Event', progress: 'ready' },
        enrichField: (field: any) => ({ ...field, dictCode: 'native_status' }),
        getDictItems,
      } as Parameters<typeof renderDetailPageView>[0])}</MemoryRouter>);
      expect(getDictItems).toHaveBeenCalledWith(expected);
      expect(screen.getByText('All suppliers replied')).toBeInTheDocument();
    },
  );
});

vi.mock('~/framework/smart/components/approval/InlineApprovalPanel', () => ({
  InlineApprovalPanel: ({ recordPid, onRecordChange }: { recordPid: string; onRecordChange?: () => Promise<void> }) => (
    <button onClick={onRecordChange}>Refresh {recordPid}</button>
  ),
}));

it('passes the existing detail refresh handler to the workflow contribution', () => {
  const view = args(null);
  view.schema = { ...view.schema, extension: { ...view.schema?.extension, showInlineApprovalPanel: true } };
  view.recordData = { ...view.recordData, pid: 'case-23' };
  const refresh = vi.fn(async () => {});
  view.refreshDetailAfterChildChange = refresh;
  render(<MemoryRouter>{renderDetailPageView(view)}</MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh case-23' }));
  expect(refresh).toHaveBeenCalledTimes(1);
});
