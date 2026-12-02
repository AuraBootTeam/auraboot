import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useSearchParams, useLocation, useNavigate } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ProfileProvider } from '@auraboot/runtime-kernel';
import { adminProfile } from '~/framework/meta/profiles/admin';
import { ListPageContent, collectListMiscBlocks } from '../ListPageContent';
import { DataSourceManager } from '../../../runtime/data-pipeline/DataSourceManager';
import { ScopedStateManager } from '../../../runtime/state/scoped-state';
import { ExpressionEvaluator } from '../../../runtime/expression/evaluator';
import { createExpressionContext } from '../../../runtime/expression/context';
const owned = vi.hoisted(() => ({
  runtime: null as any,
  manager: null as any,
  transport: vi.fn(),
  pageLoader: null as null | ((params?: any) => Promise<void>),
}));
vi.mock('~/shared/services/http-client', () => ({
  fetchResult: (...args: any[]) => owned.transport(...args),
}));
vi.mock('~/contexts/AuthContext', async () => ({
  ...(await vi.importActual<any>('~/contexts/AuthContext')),
  useAuth: () => ({
    token: 'fixture',
    user: { id: '7', pid: 'fixture-buyer', tenantId: 1 },
    hasPermission: (code: string) => ['qo.srm.use', 'page.page.read'].includes(code),
  }),
  usePermission: () => true,
}));
vi.mock('~/contexts/ToastContext', () => ({
  useToastContext: () => ({
    showSuccessToast: vi.fn(),
    showErrorToast: vi.fn(),
    showWarningToast: vi.fn(),
    showInfoToast: vi.fn(),
  }),
}));
vi.mock('~/contexts/TimezoneContext', () => ({
  useTimezone: () => ({ formats: {}, timezone: 'UTC' }),
}));
vi.mock('../hooks/usePageRuntime', async () => ({
  ...(await vi.importActual<any>('../hooks/usePageRuntime')),
  usePageRuntime: (_schema: any, options: any) => {
    owned.pageLoader = options?.loadData;
    return {
      runtime: owned.runtime,
      dataSourceManager: owned.manager,
      t: (key: string) => key,
      locale: 'en',
      navigate: vi.fn(),
    };
  },
}));
vi.mock('~/framework/smart/hooks/useSavedViews', () => ({
  useSavedViews: () => ({
    views: [],
    accessibleViews: [],
    currentView: null,
    loading: false,
    selectDefaultView: vi.fn(),
  }),
}));
vi.mock('~/framework/smart/hooks/useAutoSaveView', () => ({
  useAutoSaveView: () => ({ autoSave: vi.fn() }),
}));
const source = {
  type: 'api',
  method: 'post',
  endpoint: '/api/meta/commands/execute/example:list_mine',
  adaptor: 'commandTable',
  autoFetch: false,
};
const table = {
  id: 'owned-table',
  blockType: 'table',
  dataSource: 'ownedRows',
  table: { rowKey: 'pid', columns: [{ field: 'title', label: 'Title' }] },
};
const toolbar = {
  id: 'queues',
  blockType: 'toolbar',
  buttons: [
    {
      code: 'pending',
      label: 'Pending',
      permissionCode: 'qo.srm.use',
      action: { type: 'flow', steps: [{ action: 'state.set', args: { bucket: 'pending' } }] },
    },
  ],
};
const schema = {
  pageKey: 'owned-workspace',
  modelCode: 'native_protected_model',
  kind: 'list',
  title: 'Owned workspace',
  extension: {
    customOnly: true,
    skipListData: true,
    skipFieldMeta: true,
    skipDynamicFieldMeta: true,
    hideSavedViews: true,
    showCreate: false,
    showEdit: false,
    showDelete: false,
    showExport: false,
  },
  dataSources: { ownedRows: source },
  blocks: [toolbar, table],
} as any;
function prepareRuntime() {
  const state = new ScopedStateManager({ locale: 'en', theme: 'light' } as any);
  state.createScope('list', {});
  const evaluator = new ExpressionEvaluator();
  const manager = new DataSourceManager(createExpressionContext({} as any));
  manager.register('ownedRows', source as any);
  owned.transport.mockReset();
  owned.transport.mockImplementation(async () => ({
    code: '0',
    data: {
      phaseReached: 'completed',
      data: {
        records: [{ pid: 'owned-123', title: 'Bound supplier row' }],
        total: 1,
        current: 1,
        size: 20,
      },
    },
  }));
  owned.manager = manager;
  owned.runtime = {
    getContext: () => ({ ...state.getContext('list'), locale: 'en', t: (key: string) => key }),
    getEvaluator: () => evaluator,
    getDataSourceManager: () => manager,
    getStateManager: () => state,
    getScopeId: () => 'list',
    getSchema: () => schema,
  };
  return manager;
}
function mount(pageSchema: any = schema) {
  return render(
    <MemoryRouter>
      <ProfileProvider value={adminProfile}>
        <ListPageContent schema={pageSchema} tableName="owned" token="fixture" />
      </ProfileProvider>
    </MemoryRouter>,
  );
}
describe('Actual ListPageContent→BlockRenderer external custom-only table', () => {
  it('provides the latest page-owned list loader to runtime flow refresh actions', async () => {
    prepareRuntime();
    let title = 'Initial contact phone';
    owned.transport.mockImplementation(async () => ({
      code: '0',
      data: { records: [{ pid: 'owned-123', title }], total: 1, current: 1, size: 20 },
    }));
    const normal = {
      ...schema,
      dataSources: {},
      blocks: [{ ...table, dataSource: undefined }],
      extension: {
        ...schema.extension,
        customOnly: false,
        skipListData: false,
        dataSource: { type: 'api', method: 'get', endpoint: '/api/example/contacts' },
      },
    };
    mount(normal);
    expect(await screen.findByText('Initial contact phone')).toBeVisible();
    expect(owned.pageLoader).toBeTypeOf('function');
    title = 'Persisted updated contact phone';
    await act(async () => {
      await owned.pageLoader!();
    });
    expect(await screen.findByText('Persisted updated contact phone')).toBeVisible();
    expect(screen.queryByText('Initial contact phone')).not.toBeInTheDocument();
  });

  it('renders exact owned rows once, without native model/field reads or duplicate toolbar', async () => {
    const manager = prepareRuntime();
    await manager.reload('ownedRows');
    mount();
    expect(await screen.findByTestId('table-row-owned-123')).toHaveTextContent(
      'Bound supplier row',
    );
    expect(screen.getAllByRole('button', { name: 'Pending', exact: true })).toHaveLength(1);
    expect(owned.transport).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(owned.transport.mock.calls)).not.toMatch(
      /field-meta|\/api\/dynamic|native_protected_model/,
    );
  });
  it('honors the declared grid for a custom-only list without changing its external rows', async () => {
    const manager = prepareRuntime();
    await manager.reload('ownedRows');
    mount({
      ...schema,
      layout: { type: 'grid', cols: 12, compactCols: 1, compactBreakpoint: 700 },
      blocks: [toolbar,
        { id: 'root-selector', blockType: 'rich-text', content: '<p>Root categories</p>', layout: { col: 0, colSpan: 3 } },
        { id: 'child-actions', blockType: 'toolbar', buttons: [{ code: 'child', label: 'Add children', action: { type: 'refresh' } }], layout: { col: 3, colSpan: 9 } },
        { ...table, layout: { col: 3, colSpan: 9 } },
      ],
    });
    expect(await screen.findByTestId('table-row-owned-123')).toHaveTextContent('Bound supplier row');
    expect(screen.getByTestId('grid-item-root-selector')).toHaveStyle({ gridColumn: '1 / span 3' });
    expect(screen.getByTestId('grid-item-owned-table')).toHaveStyle({ gridColumn: '4 / span 9' });
    expect(screen.getByTestId('grid-item-child-actions')).toHaveStyle({ gridColumn: '4 / span 9' });
    expect(await screen.findByRole('button', { name: 'Add children', exact: true })).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Pending', exact: true })).toHaveLength(1);
    expect(owned.transport).toHaveBeenCalledTimes(1);
  });

  it('renders loading and exact error state rather than silently losing the table', async () => {
    const manager = prepareRuntime();
    let finish!: (value: any) => void;
    owned.transport.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const loading = manager.reload('ownedRows');
    mount();
    expect(await screen.findByTestId('table-loading-state')).toBeVisible();
    await act(async () => {
      finish({ success: false, code: '403', message: 'Forbidden', httpStatus: 403 });
      await loading;
    });
    expect(await screen.findByTestId('table-error-state-403')).toBeVisible();
    expect(screen.queryByTestId('table-row-owned-123')).not.toBeInTheDocument();
  });
  it('keeps ordinary table specialization and rejects undefined, native and malformed sources', () => {
    expect(collectListMiscBlocks(schema, false)).toEqual([]);
    for (const config of [
      undefined,
      { type: 'dynamic', endpoint: '/api/dynamic/model' },
      { type: 'api' },
      { type: 'api', endpoint: '' },
    ])
      expect(
        collectListMiscBlocks({ ...schema, dataSources: { ownedRows: config } }, true),
      ).toEqual([]);
    expect(
      collectListMiscBlocks({ ...schema, blocks: [{ ...table, dataSource: undefined }] }, true),
    ).toEqual([]);
    expect(collectListMiscBlocks(schema, true)).toEqual([table]);
  });
});

function mountQueryContract(source?: Record<string, unknown>, failFirst = false, rowExpansion?: any) {
  prepareRuntime();
  const dynamicSchema = {
    ...schema,
    pageKey: 'owned_rows_list',
    modelCode: 'owned_rows',
    dataSource: source,
    extension: { ...schema.extension, customOnly: false, skipListData: false },
    dataSources: {},
    blocks: [{ ...table, table: { ...table.table, rowExpansion }, dataSource: undefined }],
  };
  owned.runtime.getSchema = () => dynamicSchema;
  const success = {
    code: '0',
    data: { records: [{ pid: 'owned-row', title: 'Owned row' }], total: 1 },
  };
  owned.transport.mockResolvedValue(success);
  if (failFirst)
    owned.transport.mockResolvedValueOnce({ code: '35000', message: 'Read rejected', data: null });
  render(
    <MemoryRouter initialEntries={['/p/owned_rows']}>
      <ProfileProvider value={adminProfile}>
        <ListPageContent schema={dynamicSchema} tableName="owned_rows" token="fixture" />
      </ProfileProvider>
    </MemoryRouter>,
  );
}

async function submitOwnedKeyword() {
  await waitFor(() =>
    expect(screen.getByTestId('dynamic-list')).toHaveAttribute('data-ready', 'true'),
  );
  const input = screen.getByTestId('list-search-input');
  fireEvent.change(input, { target: { value: 'needle' } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
}

describe('Actual ListPageContent ordinary query and retry contract', () => {
  it('keeps a filter on its own list when another model opens in the same route renderer', async () => {
    const router = await vi.importActual<typeof import('react-router')>('react-router');
    const storedHooks = [vi.mocked(useSearchParams).getMockImplementation(),
      vi.mocked(useLocation).getMockImplementation(), vi.mocked(useNavigate).getMockImplementation()] as const;
    vi.mocked(useSearchParams).mockImplementation(router.useSearchParams);
    vi.mocked(useLocation).mockImplementation(router.useLocation);
    vi.mocked(useNavigate).mockImplementation(router.useNavigate);
    try {
      prepareRuntime();
      const models = [
        { code: 'operation_rows', field: 'operation_only', label: 'Operation row' },
        { code: 'order_rows', field: 'order_only', label: 'Order row' },
      ];
      const lists = models.map(({ code, field, label }) => ({
        ...schema,
        pageKey: `${code}_list`,
        modelCode: code,
        extension: { ...schema.extension, customOnly: false, skipListData: false, hideSavedViews: true },
        dataSources: {},
        blocks: [{ ...table, table: { ...table.table, columns: [{ field, label }] }, dataSource: undefined }],
      }));
      owned.transport.mockImplementation(async (endpoint: string) => {
        const metadata = models.find(({ code }) => endpoint === `/api/dynamic/${code}/field-meta`);
        if (metadata) return { code: '0', data: [{ code: metadata.field, dataType: 'string' }] };
        const list = models.find(({ code }) => endpoint === `/api/dynamic/${code}/list`);
        return list
          ? { code: '0', data: { records: [{ pid: list.code, [list.field]: list.label }], total: 1 } }
          : { code: '0', data: [] };
      });
      function CurrentList() {
        const { pathname } = useLocation();
        const navigate = useNavigate();
        const active = pathname === '/p/order_rows' ? lists[1] : lists[0];
        owned.runtime.getSchema = () => active;
        return <>
          <button onClick={() => navigate('/p/order_rows')}>Open order list</button>
          <button onClick={() => navigate(-1)}>Return to operations</button>
          <ListPageContent schema={active} tableName={active.modelCode} token="fixture" />
        </>;
      }
      render(
        <MemoryRouter initialEntries={['/p/operation_rows?filter_operation_only=operation-filter']}>
          <ProfileProvider value={adminProfile}><CurrentList /></ProfileProvider>
        </MemoryRouter>,
      );
      const requestsFor = (model: string) => owned.transport.mock.calls
        .filter(([endpoint]) => endpoint === `/api/dynamic/${model}/list`)
        .map(([, request]) => JSON.stringify(request.params));
      await waitFor(() => expect(requestsFor('operation_rows').some(request => request.includes('operation-filter'))).toBe(true));
      fireEvent.click(screen.getByRole('button', { name: 'Open order list' }));
      await waitFor(() => expect(requestsFor('order_rows')).not.toHaveLength(0));
      expect(requestsFor('order_rows').every(request => !request.includes('operation_only'))).toBe(true);
      const operationRequestCount = requestsFor('operation_rows').length;
      fireEvent.click(screen.getByRole('button', { name: 'Return to operations' }));
      await waitFor(() => expect(requestsFor('operation_rows').length).toBeGreaterThan(operationRequestCount));
      expect(requestsFor('operation_rows').at(-1)).toContain('operation-filter');
    } finally {
      vi.mocked(useSearchParams).mockImplementation(storedHooks[0]!);
      vi.mocked(useLocation).mockImplementation(storedHooks[1]!);
      vi.mocked(useNavigate).mockImplementation(storedHooks[2]!);
    }
  });

  it('carries DSL row expansion into the actual ordinary list without eager child loading', async () => {
    mountQueryContract({ type: 'api', endpoint: '/api/owned-orders' }, false, {
      endpoint: '/api/owned-orders/${row.pid}/lines', titleField: 'title',
      columns: [{ field: 'material', label: 'Material' }],
    });
    await screen.findByText('Owned row');
    expect(owned.transport.mock.calls.some(([endpoint]) => String(endpoint).endsWith('/lines'))).toBe(false);
    owned.transport.mockResolvedValue({ code: '0', data: { records: [{ pid: 'line-a', material: 'Exact owned material' }], total: 1 } });
    fireEvent.click(screen.getByRole('button', { name: 'Expand details: Owned row' }));
    await screen.findByText('Exact owned material');
    expect(owned.transport).toHaveBeenCalledWith('/api/owned-orders/owned-row/lines', { method: 'get', params: { page: 0, size: 10 } });
  });
  it('forwards the submitted keyword on an ordinary dynamic list request', async () => {
    mountQueryContract();
    await submitOwnedKeyword();
    await waitFor(() =>
      expect(owned.transport).toHaveBeenCalledWith(
        '/api/dynamic/owned_rows/list',
        expect.objectContaining({ params: expect.objectContaining({ keyword: 'needle' }) }),
      ),
    );
  });
  it('forwards the named query code and submitted keyword together', async () => {
    mountQueryContract({ type: 'namedQuery', queryCode: 'owned_query' });
    await submitOwnedKeyword();
    await waitFor(() =>
      expect(owned.transport).toHaveBeenCalledWith(
        '/api/dynamic/owned_rows/list',
        expect.objectContaining({
          params: expect.objectContaining({ queryCode: 'owned_query', keyword: 'needle' }),
        }),
      ),
    );
  });
  it('forwards submitted keyword with API page and size', async () => {
    mountQueryContract({ type: 'api', endpoint: '/api/owned-list', method: 'get' });
    await submitOwnedKeyword();
    await waitFor(() =>
      expect(owned.transport).toHaveBeenCalledWith(
        '/api/owned-list',
        expect.objectContaining({
          params: expect.objectContaining({ keyword: 'needle', page: 0, size: 20 }),
        }),
      ),
    );
  });
  it('replays the exact failed API parameters through the real error-state button', async () => {
    mountQueryContract({ type: 'api', endpoint: '/api/owned-list', method: 'get' });
    await waitFor(() =>
      expect(screen.getByTestId('dynamic-list')).toHaveAttribute('data-ready', 'true'),
    );
    owned.transport.mockResolvedValueOnce({ code: '35000', message: 'Read rejected', data: null });
    await submitOwnedKeyword();
    const retry = await screen.findByRole('button', { name: 'Retry', exact: true });
    const reads = () =>
      owned.transport.mock.calls.filter(([endpoint]) => endpoint === '/api/owned-list');
    const first = structuredClone(reads().at(-1));
    const prior = reads().length;
    fireEvent.click(retry);
    await waitFor(() => expect(reads()).toHaveLength(prior + 1));
    expect(reads().at(-1)).toEqual(first);
  });
});

describe('Actual generic list selection to DSL runtime seam', () => {
  it('shows the selection-dependent toolbar and clears real checkboxes through state.set', async () => {
    prepareRuntime();
    const selected = { pid: 'owned-123', title: 'Actual selectable source', row_version: 3 };
    owned.transport.mockImplementation(async () => ({
      code: '0',
      data: { records: [selected], total: 1, current: 1, size: 20 },
    }));
    mount({
      ...schema,
      dataSources: {},
      extension: {
        ...schema.extension,
        customOnly: false,
        skipListData: false,
        dataSource: { type: 'api', method: 'get', endpoint: '/api/owned-sources' },
      },
      blocks: [
        {
          id: 'source-actions',
          blockType: 'toolbar',
          buttons: [
            {
              code: 'inspect-source',
              label: 'Inspect selected source',
              permissionCode: 'qo.srm.use',
              visibleWhen: '${state.selectedSources && state.selectedSources.length === 1}',
              action: { type: 'navigate', to: '/owned-review' },
            },
          ],
        },
        {
          ...table,
          dataSource: undefined,
          table: { ...table.table, selection: { mode: 'multiple', bind: 'selectedSources' } },
        },
      ],
    });
    expect(await screen.findByText('Actual selectable source')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Inspect selected source' }),
    ).not.toBeInTheDocument();
    const checkbox = screen.getAllByRole('checkbox').at(-1)!;
    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(owned.runtime.getContext().state.selectedSources).toEqual([selected]),
    );
    expect(await screen.findByRole('button', { name: 'Inspect selected source' })).toBeVisible();
    await act(async () => {
      owned.runtime.getStateManager().updateState('list', 'selectedSources', []);
    });
    await waitFor(() => expect(checkbox).not.toBeChecked());
    expect(
      screen.queryByRole('button', { name: 'Inspect selected source' }),
    ).not.toBeInTheDocument();
  });
});


describe("Actual list hydration on an explicit second page", () => {
  it("waits for URL filter metadata before loading and keeps the requested page", async () => {
    const router =
      await vi.importActual<typeof import("react-router")>("react-router");
    const prior = [
      vi.mocked(useSearchParams).getMockImplementation(),
      vi.mocked(useLocation).getMockImplementation(),
      vi.mocked(useNavigate).getMockImplementation(),
    ] as const;
    vi.mocked(useSearchParams).mockImplementation(router.useSearchParams);
    vi.mocked(useLocation).mockImplementation(router.useLocation);
    vi.mocked(useNavigate).mockImplementation(router.useNavigate);
    try {
      prepareRuntime();
      let releaseFields!: (value: any) => void;
      const fields = new Promise((resolve) => {
        releaseFields = resolve;
      });
      const dynamicSchema = {
        ...schema,
        pageKey: "owned_rows_list",
        modelCode: "owned_rows",
        dataSource: { type: "api", endpoint: "/api/owned-list", method: "get" },
        extension: {
          customOnly: false,
          skipListData: false,
          hideSavedViews: true,
        },
        dataSources: {},
        blocks: [{ ...table, dataSource: undefined }],
      };
      owned.runtime.getSchema = () => dynamicSchema;
      owned.transport.mockImplementation(async (endpoint: string) => {
        if (endpoint.endsWith("/field-meta")) return fields;
        if (endpoint === "/api/owned-list")
          return {
            code: "0",
            data: {
              records: [
                { pid: "owned-second-page", title: "Exact second-page record" },
              ],
              total: 21,
              current: 2,
              size: 20,
            },
          };
        return { code: "0", data: { pid: "owned-model" } };
      });
      function Location() {
        return (
          <output data-testid="hydration-url">
            {router.useLocation().search}
          </output>
        );
      }
      render(
        <MemoryRouter
          initialEntries={[
            "/p/owned_rows?filter_task=owned&pageNum=2&pageSize=20",
          ]}
        >
          <ProfileProvider value={adminProfile}>
            <Location />
            <ListPageContent
              schema={dynamicSchema}
              tableName="owned_rows"
              token="fixture"
            />
          </ProfileProvider>
        </MemoryRouter>,
      );
      await waitFor(() =>
        expect(
          owned.transport.mock.calls.some(([endpoint]) =>
            String(endpoint).endsWith("/field-meta"),
          ),
        ).toBe(true),
      );
      expect(
        owned.transport.mock.calls.filter(
          ([endpoint]) => endpoint === "/api/owned-list",
        ),
      ).toHaveLength(0);
      await act(async () => {
        releaseFields({ code: "0", data: [] });
      });
      await screen.findByText("Exact second-page record");
      await waitFor(() =>
        expect(screen.getByTestId("dynamic-list")).toHaveAttribute(
          "data-ready",
          "true",
        ),
      );
      const reads = owned.transport.mock.calls.filter(
        ([endpoint]) => endpoint === "/api/owned-list",
      );
      expect(reads).toHaveLength(1);
      expect(reads[0][1].params).toEqual(
        expect.objectContaining({ page: 1, size: 20, task: "owned" }),
      );
      expect(screen.getByTestId("hydration-url")).toHaveTextContent(
        "pageNum=2",
      );
    } finally {
      vi.mocked(useSearchParams).mockImplementation(prior[0]!);
      vi.mocked(useLocation).mockImplementation(prior[1]!);
      vi.mocked(useNavigate).mockImplementation(prior[2]!);
    }
  });
});
