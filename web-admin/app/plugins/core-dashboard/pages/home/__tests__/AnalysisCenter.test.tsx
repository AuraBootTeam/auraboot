import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, it, expect, vi } from 'vitest';
import AnalysisCenter from '../AnalysisCenter';
import {
  assetKey,
  loadCatalog,
  selectAssets,
  toggleFavorite,
  type Asset,
} from '../analysisCatalog';

vi.unmock('react-router');
const { auth, read, list, get, set } = vi.hoisted(() => ({
  auth: {
    user: { pid: 'first', tenantId: 1 },
    impersonation: false,
    hasPermission: (p: string): boolean => p === 'report.definition.view',
  },
  read: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
}));
vi.mock('../Explore', () => ({ default: () => <div>Personal exploration</div> }));
vi.mock('~/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('~/contexts/I18nContext', () => ({
  useI18n: () => ({ locale: 'en', t: (s: string) => s }),
}));
vi.mock(
  '~/plugins/core-designer/components/report-designer/services/reportDesignerService',
  () => ({ request: read }),
);
vi.mock('~/shared/services/userPreferenceService', () => ({ userPreferenceService: { get, set } }));
vi.mock('../../../services/dashboardService', () => ({ dashboardService: { list } }));
vi.mock('~/plugins/core-designer/components/report-designer/contract/TaskCenter', () => ({
  TaskCenter: () => null,
}));
vi.mock('~/plugins/core-designer/components/report-designer/contract/Portal', () => ({
  PortalAdmin: () => null,
}));
vi.mock('~/plugins/core-designer/components/report-designer/contract/Operations', () => ({
  Operations: () => null,
}));

const view = (section = 'all') => (
  <MemoryRouter initialEntries={['/home?workspace=analysis#' + section]}>
    <AnalysisCenter />
  </MemoryRouter>
);
const access = { reports: true, boards: false, manage: false };
const signal = () => new AbortController().signal;
beforeEach(() => {
  vi.resetAllMocks();
  auth.user = { tenantId: 1, pid: 'first' };
  auth.impersonation = false;
  read.mockResolvedValue({ items: [] });
  list.mockResolvedValue([]);
  get.mockResolvedValue([]);
});
it('opens personal exploration without a report or dashboard grant', async () => {
  const previous = auth.hasPermission;
  try {
    auth.hasPermission = (p) => p === 'report.analysis.explore';
    render(view(''));
    expect(await screen.findByText('Personal exploration')).toBeVisible();
    expect(screen.queryByTestId('center-manage')).toBeNull();
    expect(screen.queryByTestId('center-dataset')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  } finally {
    auth.hasPermission = previous;
  }
});
it('never reads denied sections or impersonated personal data', () => {
  const { unmount } = render(view('manage'));
  expect(screen.getByRole('alert')).toBeVisible();
  unmount();
  auth.impersonation = true;
  render(view());
  expect(screen.queryByText('Favorites')).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
});
it('drops stale requests across a tenant change, including late results', async () => {
  let finish!: (v: unknown) => void;
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const { rerender } = render(view());
  const old = read.mock.calls[0][1].signal;
  auth.user.tenantId = 2;
  read.mockResolvedValueOnce({
    items: [{ report: { pid: '2', title: 'Second' }, favorite: false }],
  });
  rerender(view());
  expect(old.aborted).toBe(true);
  expect(await screen.findByText('Second')).toBeVisible();
  await act(async () =>
    finish({ items: [{ report: { pid: '1', title: 'First' }, favorite: false }] }),
  );
  expect(screen.queryByText('First')).toBeNull();
  expect(screen.queryByText('Report designs')).toBeNull();
});
it('clears the mounted catalog on refresh and never renders unauthorized history', async () => {
  read.mockResolvedValueOnce({
    items: [{ report: { pid: 'r', title: 'Revenue' }, favorite: true }],
  });
  render(view('favorite'));
  expect(await screen.findByText('Revenue')).toBeVisible();
  read.mockResolvedValueOnce({ items: [] });
  fireEvent.click(screen.getByLabelText('Refresh assets'));
  expect(await screen.findByText('No matching assets')).toBeVisible();
  expect(screen.queryByText('Revenue')).toBeNull();
});
it('isolates failed sources and keeps dashboard pagination, identity and favorites', async () => {
  read.mockRejectedValueOnce(Error('denied'));
  const page = Array.from({ length: 100 }, (_, i) => ({ code: String(i), title: 'Board ' + i }));
  list
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce([
      { title: 'Orders', code: 'my board', extension: { analyticsOrigin: {} } },
    ]);
  get.mockResolvedValue(['my board', 'private']);
  const result = await loadCatalog({ ...access, boards: true }, signal());
  expect(result.failed).toEqual(['report']);
  expect(result.rows).toHaveLength(101);
  expect(list.mock.calls[1][0].pageNum).toBe(1);
  const [asset] = selectAssets(result.rows, 'favorite', 'dashboard', 'orders');
  expect(asset).toMatchObject({ analysis: true, href: '/dashboards/view/my%20board' });
  await toggleFavorite(asset, signal());
  expect(set).toHaveBeenCalledWith('dashboard_favorites', ['private']);
});
it('rejects an aborted favorite read before writing under another user', async () => {
  const c = new AbortController();
  const job = toggleFavorite({ code: 'a', kind: 'dashboard', title: 'A', href: '/a' }, c.signal);
  c.abort();
  await expect(job).rejects.toThrow();
  expect(set).not.toHaveBeenCalled();
});
it('sorts recent reports by visit and searches folder names', () => {
  const rows: Asset[] = ['2025', '2026'].map((id) => ({
    pid: id,
    title: 'A',
    folder: 'West',
    href: '/a',
    kind: 'report',
    seen: id + '-01-01',
  }));
  expect(selectAssets(rows, 'recent', '', ' west ').map(assetKey)).toEqual(['2026', '2025']);
  expect(selectAssets(rows, 'favorite', '', '')).toEqual([]);
});

it('does not overwrite favorites when reading the current preference fails', async () => {
  get.mockRejectedValueOnce(Error('unavailable'));
  await expect(
    toggleFavorite({ code: 'a', kind: 'dashboard', title: 'A', href: '/a' }, signal()),
  ).rejects.toThrow();
  expect(set).not.toHaveBeenCalled();
});

it('prioritizes favorites then recent reads ahead of other content without changing the source', () => {
  const asset: Asset = { kind: 'report', title: 'West', href: '/view', pid: 'other' };
  const rows: Asset[] = [
    { ...asset, kind: 'design', pid: 'draft' },
    asset,
    { ...asset, pid: 'recent', seen: '2026-12-01' },
    { ...asset, pid: 'star', favorite: true },
  ];
  expect(selectAssets(rows, 'all', '', '').map(assetKey)).toEqual([
    'star',
    'recent',
    'other',
    'draft',
  ]);
  expect(rows[0].kind).toBe('design');
  expect(selectAssets(rows, 'all', 'design', 'West').map(assetKey)).toEqual(['draft']);
});
it('keeps authorized reports readable when personal metadata fails without offering unsafe writes', async () => {
  read.mockResolvedValueOnce({ items: [{ report: { pid: 'x', title: 'Orders' } }] });
  render(view());
  expect(await screen.findByText('Orders')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Refresh');
  expect(screen.queryByRole('button', { name: 'Favorite Orders' })).toBeNull();
  expect(screen.queryByText('Designs')).toBeNull();
  expect(screen.queryByText('Dashboards')).toBeNull();
});

it('requests bounded pages with the same period and search, stopping at the visible limit', async () => {
  read
    .mockResolvedValueOnce({
      items: [{ report: { pid: 'p', title: 'A' }, favorite: true }],
      next: 'next',
    })
    .mockResolvedValueOnce({
      items: [{ report: { pid: 'q', title: 'A' }, favorite: true }],
      next: 'more',
    });
  const result = await loadCatalog(access, signal(), false, {
    section: 'favorite',
    query: 'A',
    period: true,
    currentOnly: true,
    limit: 2,
  });
  expect(result.rows.map(assetKey)).toEqual(['p', 'q']);
  expect(result.reportMore).toBe(true);
  expect(read.mock.calls.at(-1)?.[0]).toContain(
    'section=favorite&query=A&period=true&currentOnly=true&size=1&cursor=next',
  );
});

it('shows permitted reports before slower dashboard discovery completes', async () => {
  let finish!: () => void;
  list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([]);
      }),
  );
  read.mockResolvedValueOnce({ items: [{ report: { pid: 'a', title: 'Sales' }, favorite: true }] });
  const early = vi.fn();
  const result = loadCatalog({ ...access, boards: true }, signal(), false, undefined, early);
  await vi.waitFor(() =>
    expect(early).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ pid: 'a' })] }),
    ),
  );
  finish();
  expect((await result).rows.map(assetKey)).toEqual(['a']);
});

it('keeps metric-only hits only while the server query matches', async () => {
  read.mockResolvedValue({ items: [{ report: { pid: 'r', title: 'June' }, favorite: false }] });
  const result = await loadCatalog(access, signal(), false, {
    section: 'all',
    query: 'Profit',
    period: false,
    currentOnly: false,
    limit: 24,
  });
  expect(selectAssets(result.rows, 'all', '', ' PROFIT ').map(assetKey)).toEqual(['r']);
  expect(selectAssets(result.rows, 'all', '', 'different')).toEqual([]);
});
it('scopes folder navigation to the permitted catalog and clears the cursor', async () => {
  read.mockResolvedValue({
    items: [
      { report: { pid: 'r', title: 'Sales', place: { folder: 'Orders/West' } }, favorite: false },
    ],
  });
  render(view());
  fireEvent.click(await screen.findByRole('button', { name: 'Orders/West' }));
  expect(read.mock.lastCall?.[0]).toContain('folder=Orders%2FWest');
  expect(read.mock.lastCall?.[0]).toMatch(/cursor=$/);
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(read.mock.lastCall?.[0]).not.toContain('folder=');
  expect(screen.getByTestId('workspace-role')).toHaveTextContent('Reader workspace');
});
it('distinguishes drafts from administrative privileges', async () => {
  const prior = auth.hasPermission;
  try {
    auth.hasPermission = (p) =>
      ['report.definition.view', 'report.analysis.explore', 'report.analysis.draft'].includes(p);
    render(view());
    expect(screen.getByTestId('workspace-role')).toHaveTextContent('Author workspace');
    expect(screen.getByTestId('center-quick')).toBeVisible();
    expect(screen.queryByTestId('center-manage')).toBeNull();
    expect(await screen.findByText('No matching assets')).toBeVisible();
  } finally {
    auth.hasPermission = prior;
  }
});

it('counts matching dashboards and retains period controls when collapsed', async () => {
  const previous = auth.hasPermission;
  try {
    auth.hasPermission = (p) => previous(p) || p === 'dashboard.read';
    list.mockResolvedValue([{ code: 'west', title: 'West dashboard' }]);
    render(view());
    const shortcuts = screen.getByTestId('center-shortcuts');
    await screen.findByText('West dashboard');
    expect(shortcuts).toHaveTextContent('Dashboards1');
    const toggle = screen.getByRole('button', { name: /Period and certification/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing matches' } });
    expect(await screen.findByText('No matching assets')).toBeVisible();
    expect(shortcuts).toHaveTextContent('Dashboards0');
  } finally {
    auth.hasPermission = previous;
  }
});

it('shows at most three recent links, scoped to authorized rows and removed during search', async () => {
  const items = [2, 4, 1, 3].map((i) => ({
    report: { pid: String(i), title: 'Revenue ' + i },
    favorite: i === 1,
    seen: '2026-05-0' + i + 'T12:00:00Z',
  }));
  read.mockResolvedValue({ items });
  render(view());
  await screen.findByText('Recently viewed');
  const highlights = () =>
    Array.from(document.querySelectorAll('.hub-highlights strong'), (el) => el.textContent);
  expect(highlights()).toEqual(['Revenue 4', 'Revenue 3', 'Revenue 2']);
  read.mockResolvedValue({ items: [] });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'absent' } });
  expect(highlights()).toEqual([]);
  await screen.findByText('No matching assets');
  fireEvent.click(screen.getByText('Clear search and filters'));
  expect(screen.getByRole('searchbox')).toHaveValue('');
  await screen.findByText('No matching assets');
  expect(screen.queryByText('Revenue 4')).toBeNull();
});

it('opens one matching asset on Enter, ignores composition and restores browsing on Escape', async () => {
  read.mockResolvedValue({
    items: [{ report: { pid: 'profit', title: 'Retail' }, favorite: false }],
  });
  render(view());
  await screen.findByText('Retail');
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'Retail' } });
  const link = (await screen.findByText('Retail')).closest('a')!;
  const click = vi.spyOn(link, 'click').mockImplementation(() => {});
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(click).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(click).toHaveBeenCalledOnce();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(input).toHaveValue('');
});

it('clears only the period, preserving the query, trust requirement and first page', async () => {
  read.mockImplementation(async (url: string) => ({
    items: url.includes('period=true')
      ? []
      : [{ report: { pid: 'board', title: 'Retail', sourceTrust: 'CURRENT' }, favorite: false }],
  }));
  render(view());
  await screen.findByText('Retail');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Retail' } });
  const toggle = screen.getByRole('button', { name: /Period and certification/ });
  fireEvent.click(toggle);
  fireEvent.click(screen.getByLabelText('Certified and current only'));
  fireEvent.change(screen.getByLabelText('Business month'), { target: { value: '2024-02' } });
  fireEvent.click(toggle);
  expect(screen.getByLabelText('Business month')).not.toBeVisible();
  expect(toggle).toHaveTextContent('2024-02');
  fireEvent.click(await screen.findByText('Search without period'));
  expect(await screen.findByText('Retail')).toBeVisible();
  const params = new URL(read.mock.lastCall![0], 'https://local.test').searchParams;
  expect(Object.fromEntries(params)).toMatchObject({
    period: 'false',
    currentOnly: 'true',
    query: 'Retail',
    cursor: '',
  });
});

it('renders a single recent asset and removes it when a refresh revokes access', async () => {
  read.mockResolvedValueOnce({
    items: [
      {
        report: { pid: 'private', title: 'Confidential' },
        favorite: true,
        seen: '2026-05-02T00:00:00Z',
      },
    ],
  });
  render(view());
  await screen.findByText('Recently viewed');
  expect(screen.getAllByText('Confidential')).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('Refresh assets'));
  await screen.findByText('No matching assets');
  expect(screen.queryByText('Confidential')).toBeNull();
  expect(screen.queryByText('Recently viewed')).toBeNull();
});
