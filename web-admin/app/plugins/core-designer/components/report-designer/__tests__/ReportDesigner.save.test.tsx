import { MemoryRouter } from 'react-router';
import { renderToString } from 'react-dom/server';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blank } from '../contract/grid/commands';
import { newBlockReport } from '../contract/blockCommands';
import { ReportDesigner } from '../ReportDesigner';

const mock = vi.hoisted(() => ({ manage: true, request: vi.fn() }));
vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
vi.mock('~/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { pid: 'editor', tenantId: 'tenant' } }),
  usePermission: (code: string) => code === 'report.definition.manage' && mock.manage,
}));
vi.mock('../services/reportDesignerService', () => ({
  request: mock.request,
  reportDesignerService: { save: (doc: unknown, target: unknown) => mock.request(doc, target) },
}));
vi.mock('../contract/grid/GridSetup', () => ({
  GridSetup: () => null,
  inputClass: '',
  buttonClass: '',
  useLabel: () => (_: string, en: string) => en,
}));
vi.mock('../contract/DatasetPreview', () => ({ DatasetPreview: () => null }));
const doc = {
  title: 'Brief',
  page: {
    paper: { kind: 'standard', size: 'A4' },
    orientation: 'portrait',
    marginMm: { top: 12, right: 12, bottom: 12, left: 12 },
    fit: 'width',
    maxDataRows: 30,
    keepGroup: true,
    keepTotal: true,
  },
  parameters: [],
  measures: [],
  version: '2.1.0',
  layout: { kind: 'block', blocks: [] },
  datasets: [],
};
const saved = (pid: string) => ({ pid, code: pid, version: 1, dsl: { ...doc, title: pid } });
describe('Report workspace', () => {
  beforeEach(() => {
    mock.manage = true;
    mock.request
      .mockReset()
      .mockImplementation(async (url) =>
        String(url).startsWith('/api/report-reviews/')
          ? { reviews: [], changes: [], sources: [], subscriptions: 0, truncated: false }
          : [],
      );
  });
  afterEach(cleanup);
  it('loads the dataset workspace without fetching the full library', async () => {
    render(<ReportDesigner datasets />, { wrapper: MemoryRouter });
    expect(await screen.findByTestId('dataset-studio')).toBeTruthy();
    expect(mock.request.mock.calls.map(([url]) => url)).toEqual(['/api/report-datasets']);
  });
  it('keeps the dataset workspace closed without report management permission', async () => {
    mock.manage = false;
    render(<ReportDesigner datasets />, { wrapper: MemoryRouter });
    await waitFor(() => expect(mock.request).toHaveBeenCalled());
    expect(screen.queryByTestId('dataset-studio')).toBeNull();
    expect(mock.request.mock.calls.map(([url]) => url)).not.toContain('/api/report-datasets');
  });
  it('does not expose a server placeholder as editable', () => {
    expect(renderToString(<ReportDesigner reportId="first" />)).not.toContain('Save report');
  });
  it('only enables creation when the catalog is ready', async () => {
    render(<ReportDesigner />, { wrapper: MemoryRouter });
    const create = screen.getByRole('button', { name: /Import report template/ });
    expect(create).toBeDisabled();
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    expect(screen.getByLabelText('Report code')).toBeVisible();
  });
  it('ignores superseded task searches and hides file-only categories from readers', async () => {
    mock.manage = false;
    let finish!: (result: unknown) => void;
    const activity = {
      pid: 'one',
      title: 'Most recent',
      revision: 1,
      state: 'SUCCEEDED',
      format: 'view',
      createdAt: '2026-12-18T00:00:00Z',
    };
    mock.request.mockImplementation(async (url: string) => {
      if (!url.startsWith('/api/report-portal/tasks')) return [];
      if (url.includes('query=North')) return { items: [activity], more: false };
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    render(<ReportDesigner />, { wrapper: MemoryRouter });
    const header = await screen.findByText('My report tasks');
    fireEvent.click(header);
    const filter = await screen.findByLabelText('Find report tasks');
    expect(screen.queryByRole('option', { name: 'Exports' })).toBeNull();
    await waitFor(() => expect(finish).toBeDefined());
    fireEvent.change(filter, { target: { value: 'North' } });
    const link = await screen.findByRole('link', { name: 'Most recent' });
    expect(link).toHaveAttribute('href', '/reports/view/one?jobs=1');
    await act(async () => finish({ items: [{ ...activity, title: 'Older' }], more: true }));
    expect(screen.queryByText('Older')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  });
  it('ignores late results when changing drafts', async () => {
    let done!: (v: unknown) => void;
    mock.request
      .mockReturnValueOnce(
        new Promise((r) => {
          done = r;
        }),
      )
      .mockResolvedValueOnce(saved('second'));
    const host = render(<ReportDesigner reportId="first" />);
    expect(screen.queryByText('Save report')).toBeNull();
    host.rerender(<ReportDesigner reportId="second" />);
    await screen.findByText('second');
    await act(async () => done(saved('first')));
    expect(screen.getByText('second')).toBeVisible();
  });
  it('rejects non-current documents without falling back to an editor', async () => {
    mock.request.mockResolvedValueOnce({ pid: 'old', dsl: { version: '1.0.0' } });
    render(<ReportDesigner reportId="old" />);
    await screen.findByRole('alert');
    expect(screen.queryByLabelText('Report code')).toBeNull();
  });
  it('requests only published metadata for a reader', async () => {
    mock.manage = false;
    render(<ReportDesigner reportId="private" />);
    await screen.findByRole('alert');
    expect(mock.request).toHaveBeenCalledExactlyOnceWith('/api/report-library?pid=private');
  });
  it('shows published reports without author actions', async () => {
    mock.manage = false;
    mock.request
      .mockResolvedValueOnce([
        {
          pid: 'one',
          revision: 1,
          title: 'Public',
          place: { folder: 'East/Orders', revision: 1, entry: true, schedule: false, export: true },
        },
      ])
      .mockResolvedValueOnce([]);
    render(<ReportDesigner />, { wrapper: MemoryRouter });
    expect(await screen.findByRole('link')).toHaveAttribute('href', '/reports/view/one');
    expect(screen.queryByRole('button', { name: /Import report template/ })).toBeNull();
    expect(screen.queryByText('Folders and readership')).toBeNull();
    expect(screen.getByRole('option', { name: 'East' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'All reports' }));
    mock.request.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Favorite report' }));
    await screen.findByRole('button', { name: 'Unfavorite' });
    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getByRole('link')).toHaveAttribute('href', '/reports/view/one');
  });
  it('retains the compiled draft on failure and only notifies the host after persistence', async () => {
    const complete = vi.fn();
    render(<ReportDesigner onSaveComplete={complete} />, { wrapper: MemoryRouter });
    const create = screen.getByRole('button', { name: /Import report template/ });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    fireEvent.change(screen.getByLabelText('Report code'), { target: { value: 'brief' } });
    mock.request.mockResolvedValueOnce({ steps: 1, edges: 0, stages: 1, digest: 'compiled' });
    fireEvent.change(screen.getByLabelText('Template file'), {
      target: { files: [{ text: async () => JSON.stringify(doc) }] },
    });
    await screen.findByText('Brief');
    const button = screen.getByRole('button', { name: 'Save report' });
    mock.request.mockRejectedValueOnce(Error('failed'));
    fireEvent.click(button);
    await screen.findByRole('alert');
    expect(complete).not.toHaveBeenCalled();
    expect(screen.getByText('Brief')).toBeVisible();
    let resolve!: (v: unknown) => void;
    mock.request.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(complete).not.toHaveBeenCalled();
    await act(async () => resolve({ pid: 'one', version: 1 }));
    expect(complete).toHaveBeenCalledExactlyOnceWith('one');
    expect(mock.request).toHaveBeenLastCalledWith(doc, { code: 'brief' });
  });
});

describe('tab recovery', () => {
  it('offers a draft only for the active tenant and editor', async () => {
    const backup = JSON.stringify({
      version: 1,
      code: 'first',
      doc: newBlockReport(
        blank('Local draft', {
          id: 'orders',
          source: { kind: 'model', modelCode: 'orders' },
          grain: ['region'],
          fields: [{ id: 'region', label: 'Region', type: 'string', nullable: false }],
          filters: [],
          orderBy: [],
        }),
      ),
      updated: 1,
    });
    sessionStorage.setItem('report.draft.' + JSON.stringify(['other', 'editor', 'first']), backup);
    sessionStorage.setItem('report.draft.' + JSON.stringify(['tenant', 'other', 'first']), backup);
    mock.request
      .mockReset()
      .mockImplementation(async (url: string) =>
        url === '/api/report-definitions/first'
          ? saved('first')
          : String(url).startsWith('/api/report-reviews/')
            ? { reviews: [], changes: [], sources: [], subscriptions: 0, truncated: false }
            : [],
      );
    mock.manage = true;
    const host = render(<ReportDesigner reportId="first" />);
    await screen.findByText('first');
    expect(screen.queryByTestId('draft-offer')).toBeNull();
    host.unmount();
    sessionStorage.setItem('report.draft.' + JSON.stringify(['tenant', 'editor', 'first']), backup);
    render(<ReportDesigner reportId="first" />);
    await screen.findByTestId('draft-offer');
    fireEvent.click(screen.getByText('Restore draft'));
    expect(screen.getByRole('heading', { name: 'Local draft' })).toBeVisible();
    cleanup();
    sessionStorage.clear();
  });
});
