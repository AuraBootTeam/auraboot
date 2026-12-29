import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ListTable, type ListTableProps } from '../ListTable';

const columns = [
  { field: 'name', label: '页面名称', width: 220 },
  { field: 'kind', label: '页面类型', width: 110 },
];

function renderListTable(overrides: Partial<ListTableProps> = {}) {
  const props: ListTableProps = {
    columns,
    data: [{ pid: 'row-1', name: 'Mission Control', kind: '列表' }],
    loading: false,
    activeSorts: [],
    selectedIds: new Set(),
    modelCode: 'page_schema',
    columnOrder: [],
    onColumnReorder: vi.fn(),
    onColumnResize: vi.fn(),
    onToggleSort: vi.fn(),
    onSelectRow: vi.fn(),
    onSelectAll: vi.fn(),
    onRowClick: vi.fn(),
    onContextMenu: vi.fn(),
    renderCellContent: (record, column) => record[column.field],
    evaluateVisibleWhen: () => true,
    resolveButtonLabel: (button) => String(button.label ?? button.code),
    handleAction: vi.fn(),
    resolveColumnLabel: (column) => String(column.label ?? column.field),
    columnWidths: {},
    collapsedGroups: new Set(),
    onToggleGroupCollapse: vi.fn(),
    t: (key) => key,
    enableSelection: false,
    ...overrides,
  };

  return render(<ListTable {...props} />);
}

describe('ListTable keyboard row navigation', () => {
  it.each(['flat', 'tree'] as const)('activates the %s data row with Enter and Space', (mode) => {
    const onRowClick = vi.fn();
    renderListTable({
      onRowClick,
      ...(mode === 'tree' ? { treeConfig: { parentField: 'parent_id' } } : {}),
    });
    const row = screen.getByTestId('table-row-0');
    expect(row).toHaveAttribute('tabindex', '0');
    row.focus();
    expect(row).toHaveFocus();
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.keyDown(row, { key: ' ' });
    expect(onRowClick).toHaveBeenCalledTimes(2);
    expect(onRowClick).toHaveBeenNthCalledWith(1, { pid: 'row-1', name: 'Mission Control', kind: '列表' });
    expect(onRowClick).toHaveBeenNthCalledWith(2, { pid: 'row-1', name: 'Mission Control', kind: '列表' });
  });

  it('does not hijack nested inputs or buttons, modifier shortcuts, or held keys', () => {
    const onRowClick = vi.fn();
    renderListTable({
      onRowClick,
      renderCellContent: (_record, column) => column.field === 'name'
        ? <input aria-label="Inline name" defaultValue="Mission Control" />
        : <button type="button">Expand details</button>,
    });
    for (const control of [screen.getByRole('textbox'), screen.getByRole('button', { name: 'Expand details' })]) {
      fireEvent.keyDown(control, { key: 'Enter' });
      fireEvent.keyDown(control, { key: ' ' });
    }
    const row = screen.getByTestId('table-row-0');
    for (const properties of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { repeat: true }]) {
      fireEvent.keyDown(row, { key: 'Enter', ...properties });
    }
    fireEvent.keyDown(row, { key: 'ArrowDown' });
    expect(onRowClick).not.toHaveBeenCalled();
  });
});

describe('ListTable selection column layout', () => {
  it('fills spare viewport space without expanding personalized column widths', () => {
    const viewport = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    try {
      const mixed = renderListTable({ columnWidths: { name: 310 } });
      expect(screen.getByTestId('table-cell-0-name')).toHaveStyle({ width: '310px' });
      expect(mixed.container.querySelector('table')).toHaveStyle({ width: '1000px' });
      mixed.unmount();
      const fixed = renderListTable({ columnWidths: { name: 310, kind: 110 } });
      expect(screen.getByTestId('table-cell-0-name')).toHaveStyle({ width: '310px' });
      expect(fixed.container.querySelector('table')).toHaveStyle({ width: '420px' });
      fixed.unmount();
      const defaults = renderListTable();
      expect(defaults.container.querySelector('table')).toHaveStyle({ width: '1000px' });
      defaults.unmount();
    } finally {
      viewport.mockRestore();
    }
  });
  it('gives the business identity readable default space while preserving saved widths', () => {
    const identity = { field: 'name', label: 'Project', presentation: { kind: 'object' as const } };
    const { container, unmount } = renderListTable({ columns: [identity] });
    expect(container.querySelector('col')).toHaveStyle({ width: '280px' });
    unmount();
    const saved = renderListTable({ columns: [identity], columnWidths: { name: 210 } });
    expect(saved.container.querySelector('col')).toHaveStyle({ width: '210px' });
  });

  it('declares column scope on data and action headers for browser table semantics', () => {
    renderListTable({
      columns: [...columns, { field: 'actions', label: 'Actions', isActionColumn: true }],
    });
    for (const field of ['name', 'kind', 'actions']) {
      expect(screen.getByTestId(`table-header-${field}`)).toHaveAttribute('scope', 'col');
    }
  });

  it('does not render body selection cells when selection is disabled', () => {
    renderListTable();

    expect(screen.queryByTestId('select-all-checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('row-checkbox-0')).not.toBeInTheDocument();
    expect(screen.getByTestId('table-row-0').children).toHaveLength(columns.length);
  });

  it('applies configured column widths to the table body and truncates long cell content', () => {
    const longName = 'DecisionOps policy name that should not expand the whole table layout';
    const { container } = renderListTable({
      columnWidths: { name: 180 },
      data: [{ pid: 'row-1', name: longName, kind: '列表' }],
    });

    const table = container.querySelector('table');
    expect(table).toHaveClass('table-fixed');
    expect(table).toHaveStyle({ width: '290px', minWidth: '290px' });

    const cols = container.querySelectorAll('col');
    expect(cols).toHaveLength(2);
    expect(cols[0]).toHaveStyle({ width: '180px' });
    expect(cols[1]).toHaveStyle({ width: '110px' });

    const nameCell = screen.getByTestId('table-cell-0-name');
    expect(nameCell).toHaveStyle({ width: '180px', maxWidth: '180px' });
    const truncationWrapper = nameCell.querySelector('div.truncate');
    expect(truncationWrapper).toBeInTheDocument();
    expect(truncationWrapper).toHaveAttribute('title', longName);
  });

  it('honors explicit non-ellipsis columns without changing the exact displayed value', () => {
    const quantity = '12345678901234567890.000001';
    renderListTable({
      columns: [{ field: 'quantity', label: 'Quantity', width: 140, ellipsis: false }],
      data: [{ pid: 'row-1', quantity }],
    });
    const cell = screen.getByTestId('table-cell-0-quantity');
    expect(cell).toHaveTextContent(quantity);
    expect(cell.querySelector('div.truncate')).toBeNull();
    expect(cell.querySelector('div.whitespace-normal')).toHaveAttribute('title', quantity);
  });

  it('widens the action column for long labels instead of wrapping them', () => {
    // Regression (page_schema): "统一设计器" + the "⋮" trigger needed ~130px but the
    // column was pinned at 112px, so the label wrapped and every row grew to ~65px.
    const { container } = renderListTable({
      enableSelection: true,
      columns: [
        ...columns,
        {
          field: '_actions',
          label: '操作',
          isActionColumn: true,
          buttons: [
            { code: 'edit_unified', label: '统一设计器' },
            { code: 'publish', label: '发布' },
            { code: 'delete', label: '删除' },
          ],
        } as any,
      ],
    });

    const actionCol = container.querySelectorAll('col')[3];
    const width = Number(String((actionCol as HTMLElement).style.width).replace('px', ''));
    expect(width).toBeGreaterThanOrEqual(130);

    const actionCell = screen.getByTestId('table-cell-0-actions');
    // The cell itself must not wrap either.
    expect(actionCell).toHaveClass('whitespace-nowrap');
  });

  it('keeps row actions in a stable fixed-width column', () => {
    const { container } = renderListTable({
      enableSelection: true,
      columns: [
        ...columns,
        {
          field: '_actions',
          label: '操作',
          isActionColumn: true,
          buttons: [
            { code: 'view', label: '查看' },
            { code: 'copy', label: '复制' },
          ],
        } as any,
      ],
    });

    const cols = container.querySelectorAll('col');
    expect(cols).toHaveLength(4);
    expect(cols[0]).toHaveStyle({ width: '40px' });
    expect(cols[3]).toHaveStyle({ width: '112px' });

    const actionCell = screen.getByTestId('table-cell-0-actions');
    expect(actionCell).toHaveStyle({ width: '112px', maxWidth: '112px' });
    expect(actionCell).not.toHaveClass('w-px');
  });

  it('moves pinned fields to table edges and gives every sticky field a non-overlapping offset', () => {
    renderListTable({
      enableSelection: true,
      columns: [
        { field: 'name', label: '商机名称', width: 200 },
        { field: 'amount', label: '预期金额', width: 140, fixed: 'left' },
        { field: 'competitor', label: '竞争对手', width: 180, fixed: 'right' },
        { field: 'stage', label: '商机阶段', width: 120 },
        { field: 'probability', label: '成功概率', width: 100, fixed: 'right' },
        {
          field: '_actions',
          label: '操作',
          isActionColumn: true,
          width: 112,
          buttons: [{ code: 'view', label: '查看' }],
        } as any,
      ],
      data: [
        {
          pid: 'opp-1',
          name: '华东智造云',
          amount: 320000,
          competitor: 'CordysCRM',
          stage: '方案提报',
          probability: 60,
        },
      ],
    });

    const headers = screen
      .getAllByRole('columnheader')
      .map((header: HTMLElement) => header.textContent?.trim())
      .filter(Boolean);
    expect(headers).toEqual([
      '预期金额',
      '商机名称',
      '商机阶段',
      '竞争对手',
      '成功概率',
      'table.actions',
    ]);
    expect(screen.getByTestId('table-header-amount')).toHaveStyle({ left: '40px' });
    expect(screen.getByTestId('table-header-probability')).toHaveStyle({ right: '112px' });
    expect(screen.getByTestId('table-header-competitor')).toHaveStyle({ right: '212px' });
    expect(screen.getByTestId('table-cell-0-competitor')).toHaveStyle({ right: '212px' });
  });

  it('does not render the summary footer when no column declares an aggregate', () => {
    renderListTable();
    expect(screen.queryByTestId('list-summary-row')).not.toBeInTheDocument();
  });

  it('auto-renders the summary footer when a column declares an aggregate', () => {
    renderListTable({
      columns: [
        { field: 'name', label: 'Name', width: 200 },
        { field: 'amount', label: 'Amount', width: 140, aggregate: 'sum', align: 'right' } as any,
      ],
      data: [
        { pid: 'r1', name: 'A', amount: 100 },
        { pid: 'r2', name: 'B', amount: 250 },
      ],
    });
    const footer = screen.getByTestId('list-summary-row');
    expect(footer).toBeInTheDocument();
    // 100 + 250 = 350
    expect(screen.getByTestId('summary-cell-amount')).toHaveTextContent('350');
  });

  it('suppresses the summary footer when showSummaryRow is false even if aggregates exist', () => {
    renderListTable({
      showSummaryRow: false,
      columns: [
        { field: 'name', label: 'Name', width: 200 },
        { field: 'amount', label: 'Amount', width: 140, aggregate: 'sum', align: 'right' } as any,
      ],
      data: [{ pid: 'r1', name: 'A', amount: 100 }],
    });
    expect(screen.queryByTestId('list-summary-row')).not.toBeInTheDocument();
  });

  it('force-renders the summary footer when showSummaryRow is true', () => {
    renderListTable({
      showSummaryRow: true,
      columns: [
        { field: 'name', label: 'Name', width: 200, aggregate: 'count' } as any,
        { field: 'kind', label: 'Kind', width: 110 },
      ],
      data: [
        { pid: 'r1', name: 'A', kind: 'x' },
        { pid: 'r2', name: 'B', kind: 'y' },
      ],
    });
    expect(screen.getByTestId('list-summary-row')).toBeInTheDocument();
    expect(screen.getByTestId('summary-cell-name')).toHaveTextContent('2');
  });

  it('fills spare container width with flexible data columns', async () => {
    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientWidth',
    );
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 1000,
    });

    try {
      const { container } = renderListTable({
        columns: [
          { field: 'code', label: '报价单编号', width: 180 },
          { field: 'customer', label: '客户信息', width: 180 },
          {
            field: 'status',
            label: '状态',
            width: 120,
            renderType: 'tag',
            dictCode: 'quote_status',
          },
          {
            field: 'actions',
            label: '操作',
            isActionColumn: true,
            width: 128,
            buttons: [{ code: 'view', label: '查看' }],
          } as any,
        ],
        data: [{ pid: 'row-1', code: 'QO-1', customer: '客户 A', status: 'draft' }],
      });

      await waitFor(() => {
        expect(container.querySelector('table')).toHaveStyle({
          width: '1000px',
          minWidth: '1000px',
        });
      });

      const cols = container.querySelectorAll('col');
      expect(cols).toHaveLength(4);
      expect(cols[0]).toHaveStyle({ width: '376px' });
      expect(cols[1]).toHaveStyle({ width: '376px' });
      expect(cols[2]).toHaveStyle({ width: '120px' });
      expect(cols[3]).toHaveStyle({ width: '128px' });
    } finally {
      if (clientWidthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDescriptor);
      } else {
        delete (HTMLElement.prototype as any).clientWidth;
      }
    }
  });

  it('keeps empty-state content inside the scroll viewport for a wide table', async () => {
    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientWidth',
    );
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 900,
    });

    try {
      renderListTable({
        columns: Array.from({ length: 10 }, (_, index) => ({
          field: `field_${index}`,
          label: `Field ${index}`,
          width: 240,
        })),
        data: [],
      });

      const content = await screen.findByTestId('empty-state-content');
      expect(content).toHaveClass('sticky', 'left-0');
      await waitFor(() => expect(content).toHaveStyle({ width: '900px' }));
      expect(content).toHaveTextContent('table.noData');
    } finally {
      if (clientWidthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDescriptor);
      } else {
        delete (HTMLElement.prototype as any).clientWidth;
      }
    }
  });

  it('renders the page business empty state instead of the generic fallback', async () => {
    renderListTable({
      data: [],
      emptyTitle: '暂无生产退料申请',
      emptyDescription: '点击“新建退料申请”，从一张已确认的生产发料单开始。',
    });

    expect(await screen.findByTestId('empty-state-title')).toHaveTextContent('暂无生产退料申请');
    expect(screen.getByTestId('empty-state-description')).toHaveTextContent(
      '点击“新建退料申请”，从一张已确认的生产发料单开始。',
    );
    expect(screen.queryByText('table.noData')).not.toBeInTheDocument();
  });
});

describe('ListTable expandable tree rows (T10)', () => {
  const treeColumns = [{ field: 'name', label: 'Name', width: 220 }];
  const treeData = [
    { pid: 'root', name: 'Root', parent_id: null },
    { pid: 'child1', name: 'Child One', parent_id: 'root' },
    { pid: 'child2', name: 'Child Two', parent_id: 'root' },
    { pid: 'grandchild', name: 'Grandchild', parent_id: 'child1' },
    { pid: 'root2', name: 'Root Two', parent_id: null },
  ];

  it('does not render any tree affordance when treeConfig is unset (flat mode)', () => {
    renderListTable({ columns: treeColumns, data: treeData });
    // Flat mode shows ALL rows (no expand state) and no chevron toggles.
    expect(screen.getByText('Grandchild')).toBeInTheDocument();
    expect(screen.queryByTestId('tree-toggle-root')).not.toBeInTheDocument();
    // 5 rows rendered flat.
    expect(screen.getByTestId('table-row-4')).toBeInTheDocument();
  });

  it('renders chevrons only on parent rows and indents by depth when expanded', () => {
    renderListTable({
      columns: treeColumns,
      data: treeData,
      treeConfig: { parentField: 'parent_id' },
    });
    // defaultExpanded → everything visible. Parents have toggles, leaves do not.
    expect(screen.getByTestId('tree-toggle-root')).toBeInTheDocument();
    expect(screen.getByTestId('tree-toggle-child1')).toBeInTheDocument();
    expect(screen.queryByTestId('tree-toggle-child2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tree-toggle-grandchild')).not.toBeInTheDocument();

    // Indent encoded via data-tree-depth on the row.
    const rows = screen.getAllByTestId(/^table-row-/);
    const depthByName = (name: string) =>
      Number(screen.getByText(name).closest('tr')?.getAttribute('data-tree-depth') ?? 'NaN');
    expect(depthByName('Root')).toBe(0);
    expect(depthByName('Child One')).toBe(1);
    expect(depthByName('Grandchild')).toBe(2);
    expect(depthByName('Root Two')).toBe(0);
    // 5 rows when fully expanded.
    expect(rows).toHaveLength(5);
  });

  it('collapsing a parent hides its subtree; expanding restores it', () => {
    renderListTable({
      columns: treeColumns,
      data: treeData,
      treeConfig: { parentField: 'parent_id' },
    });
    expect(screen.getByText('Grandchild')).toBeInTheDocument();

    // Collapse child1 → grandchild hidden, child2 (sibling) still visible.
    fireEvent.click(screen.getByTestId('tree-toggle-child1'));
    expect(screen.queryByText('Grandchild')).not.toBeInTheDocument();
    expect(screen.getByText('Child Two')).toBeInTheDocument();

    // Collapse root → both children gone, root2 stays.
    fireEvent.click(screen.getByTestId('tree-toggle-root'));
    expect(screen.queryByText('Child One')).not.toBeInTheDocument();
    expect(screen.queryByText('Child Two')).not.toBeInTheDocument();
    expect(screen.getByText('Root Two')).toBeInTheDocument();

    // Re-expand root → direct children return (grandchild stays hidden because
    // child1 is still collapsed).
    fireEvent.click(screen.getByTestId('tree-toggle-root'));
    expect(screen.getByText('Child One')).toBeInTheDocument();
    expect(screen.queryByText('Grandchild')).not.toBeInTheDocument();
  });

  it('starts collapsed (only roots) when defaultExpanded is false', () => {
    renderListTable({
      columns: treeColumns,
      data: treeData,
      treeConfig: { parentField: 'parent_id', defaultExpanded: false },
    });
    expect(screen.getByText('Root')).toBeInTheDocument();
    expect(screen.getByText('Root Two')).toBeInTheDocument();
    expect(screen.queryByText('Child One')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tree-toggle-root'));
    expect(screen.getByText('Child One')).toBeInTheDocument();
  });

  it('toggle click does not trigger row navigation (stopPropagation)', () => {
    const onRowClick = vi.fn();
    renderListTable({
      columns: treeColumns,
      data: treeData,
      treeConfig: { parentField: 'parent_id' },
      onRowClick,
    });
    fireEvent.click(screen.getByTestId('tree-toggle-root'));
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('exposes an aria-expanded + aria-label on the chevron toggle', () => {
    renderListTable({
      columns: treeColumns,
      data: treeData,
      treeConfig: { parentField: 'parent_id' },
    });
    const toggle = screen.getByTestId('tree-toggle-root');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAttribute('aria-label', 'Collapse row');
    fireEvent.click(toggle);
    // After collapse the SAME root toggle still exists (root is still a visible
    // parent) and flips its aria state.
    const toggleAfter = screen.getByTestId('tree-toggle-root');
    expect(toggleAfter).toHaveAttribute('aria-expanded', 'false');
    expect(toggleAfter).toHaveAttribute('aria-label', 'Expand row');
  });
});

it('uses the same compact widths and spacing for headers, rows and aggregates', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 480,
  });
  try {
    const { container } = renderListTable({
      columns: [
        { field: 'name', label: 'Project', presentation: { kind: 'object' } },
        { field: 'amount', label: 'Budget', valueType: 'currency', aggregate: 'sum' },
        { field: 'status', label: 'Status', valueType: 'tag' },
      ],
      data: [{ pid: 'one', name: 'Delivery', amount: 680000, status: 'Active' }],
    });
    await waitFor(() =>
      expect(Number.parseFloat(container.querySelector('table')!.style.width)).toBeLessThanOrEqual(
        480,
      ),
    );
    const widths = Array.from(container.querySelectorAll('col')).map((col) =>
      Number.parseFloat((col as HTMLTableColElement).style.width),
    );
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeLessThanOrEqual(480);
    for (const field of ['name', 'amount', 'status']) {
      expect(screen.getByTestId(`table-header-${field}`)).toHaveClass('px-3');
      expect(screen.getByTestId(`table-cell-0-${field}`)).toHaveClass('px-3');
      expect(screen.getByTestId(`summary-cell-${field}`)).toHaveClass('px-3');
    }
  } finally {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, 'clientWidth', descriptor);
    else delete (HTMLElement.prototype as any).clientWidth;
  }
});

describe('list header label overflow contract', () => {
  it('wraps a full label when the authored column explicitly disables ellipsis', () => {
    renderListTable({
      columns: [
        {
          field: 'submitted',
          label: 'Cumulative submitted shipment quantity',
          width: 130,
          ellipsis: false,
        },
      ],
    });
    expect(screen.getByText('Cumulative submitted shipment quantity')).toHaveClass(
      'whitespace-normal',
    );
    expect(screen.getByText('Cumulative submitted shipment quantity')).not.toHaveClass('truncate');
  });

  it('retains default compact labels for columns without an overflow override', () => {
    renderListTable({ columns: [{ field: 'submitted', label: 'Submitted quantity', width: 130 }] });
    expect(screen.getByText('Submitted quantity')).toHaveClass('truncate');
  });
});

it('keeps narrow authored headers, business values and summaries on compact padding', () => {
  renderListTable({
    columns: [
      { field: 'status', label: 'Status', width: 110 },
      { field: 'quantity', label: 'Quantity', width: 80, aggregate: 'sum' },
      { field: 'released', label: 'Released at', width: 180 },
    ],
    data: [
      { pid: 'released-hold', status: 'Released', quantity: 2, released: '2026-11-23 00:00:00' },
    ],
  });
  for (const field of ['status', 'quantity', 'released']) {
    expect(screen.getByTestId(`table-header-${field}`)).toHaveClass('px-3');
    expect(screen.getByTestId(`table-cell-0-${field}`)).toHaveClass('px-3');
    expect(screen.getByTestId(`summary-cell-${field}`)).toHaveClass('px-3');
  }
});

describe('opt-in mobile list cards', () => {
  it('keeps labels, original cell values and keyboard activation in narrow read-only lists', () => {
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(360);
    try {
      const onRowClick = vi.fn();
      renderListTable({ mobileLayout: 'cards', onRowClick });
      const row = screen.getByTestId('table-row-0');
      expect(row).toHaveAttribute('data-mobile-card', 'true');
      expect(row).toHaveTextContent('页面名称');
      expect(row).toHaveTextContent('Mission Control');
      fireEvent.keyDown(row, { key: 'Enter' });
      expect(onRowClick).toHaveBeenCalledTimes(1);
    } finally {
      width.mockRestore();
    }
  });

  it.each([
    [360, undefined, false],
    [641, 'cards', false],
    [360, 'cards', true],
  ] as const)(
    'retains the table at %i with layout %s and selection %s',
    (size, mobileLayout, enableSelection) => {
      const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(size);
      try {
        renderListTable({ mobileLayout, enableSelection });
        expect(screen.getByTestId('table-row-0')).not.toHaveAttribute('data-mobile-card');
      } finally {
        width.mockRestore();
      }
    },
  );
});

it.each([50, 100])('reads row identity independently of the %i visible columns', count => {
  const read = vi.fn(() => 'row-1');
  const fields = Array.from({ length: count }, (_, i) => ({ field: 'field_' + i, label: 'Column ' + i }));
  renderListTable({
    columns: fields,
    data: [{ get pid() { return read(); } }],
    renderCellContent: (_, column) => column.field,
  });
  expect(screen.getByTestId('table-row-0')).toHaveTextContent('field_' + (count - 1));
  expect(read.mock.calls.length).toBeLessThan(count);
});

describe.each([50, 100])('wide table body window (%i columns)', (count) => {
  const wide = Array.from({ length: count }, (_, i) => ({
    field: 'field' + i,
    width: 150,
    fixed: i === 0 ? ('left' as const) : i === count - 1 ? ('right' as const) : undefined,
    editable: i === 23,
    ellipsis: i !== 24,
  }));

  it('keeps the logical grid, pinned cells and active controls across horizontal jumps', () => {
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900);
    try {
      const renderCellContent = vi.fn(() => 'value');
      const onInlineSave = vi.fn().mockResolvedValue(undefined);
      renderListTable({ columns: wide, enableSelection: true, renderCellContent, onInlineSave });
      const row = screen.getByTestId('table-row-0');
      const scroll = row.closest('table')!.parentElement!;
      const cell = (i: number) => screen.queryByTestId('table-cell-0-field' + i);
      const checkGrid = () => {
        expect(row.querySelectorAll('td').length).toBeLessThan(22);
        expect([...row.querySelectorAll('td')].reduce((n, c) => n + c.colSpan, 0)).toBe(count + 1);
        for (const i of [0, 23, 24, count - 1]) expect(cell(i)).toBeInTheDocument();
      };
      checkGrid();
      expect(cell(1)).toBeInTheDocument();
      expect(cell(count - 2)).toBeNull();
      const persistent = cell(23);
      renderCellContent.mockClear();
      fireEvent.scroll(scroll, { target: { scrollTop: 100, scrollLeft: 20 } });
      expect(renderCellContent).not.toHaveBeenCalled();
      const shared = cell(4);
      fireEvent.scroll(scroll, { target: { scrollLeft: 480 } });
      expect(cell(4)).toBe(shared);
      expect(renderCellContent).toHaveBeenCalled();
      expect(renderCellContent.mock.calls.length).toBeLessThan(5);
      fireEvent.scroll(scroll, { target: { scrollLeft: 3450 } });
      checkGrid();
      expect(cell(23)).toBe(persistent);
      expect(cell(25)).toBeInTheDocument();
      fireEvent.doubleClick(screen.getByTestId('inline-edit-cell-field23'));
      const input = screen.getByTestId('inline-edit-text-field23');
      fireEvent.change(input, { target: { value: 'draft' } });
      fireEvent.scroll(scroll, { target: { scrollLeft: count * 150 + 40 - 900 } });
      checkGrid();
      expect(input).toHaveFocus();
      expect(input).toHaveValue('draft');
      expect(onInlineSave).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(cell(1)).toBeNull();
      expect(cell(count - 2)).toBeInTheDocument();
      fireEvent(window, new Event('beforeprint'));
      expect(row.querySelectorAll('td')).toHaveLength(count + 1);
      fireEvent(window, new Event('afterprint'));
      checkGrid();
      fireEvent.scroll(scroll, { target: { scrollLeft: 0 } });
      expect(cell(1)).toBeInTheDocument();
    } finally {
      width.mockRestore();
    }
  });
});

it('keeps selection and a table escape hatch for automatic narrow cards', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
  try {
    const onSelectRow = vi.fn();
    const onSelectAll = vi.fn();
    const { container } = renderListTable({ mobileLayout: 'auto', enableSelection: true, onSelectRow, onSelectAll });
    fireEvent.click(screen.getByLabelText('Select page'));
    expect(onSelectAll).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByTestId('row-checkbox-0'));
    expect(onSelectRow).toHaveBeenCalledWith('row-1', true);
    fireEvent.click(screen.getByText('Show table'));
    expect(container.querySelector('.record-select')).toBeNull();
    fireEvent.click(screen.getByText('Show cards'));
    expect(container.querySelector('.record-select')).toBeTruthy();
  } finally {
    width.mockRestore();
  }
});

it('compacts long multi-column lists without changing explicit density or workspaces', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ pid: String(i + 1) }));
  const wide = Array.from({ length: 6 }, (_, i) => ({ field: 'f' + i, label: 'Field ' + i }));
  for (const [options, compact] of [
    [{}, true], [{ rowHeight: 'medium' }, false], [{ workspace: true }, false],
    [{ data: rows.slice(0, 4) }, false], [{ columns }, false],
  ] as const) {
    const view = renderListTable({ data: rows, columns: wide, ...options });
    expect(!!view.container.querySelector('table[data-density="compact"]')).toBe(compact);
    view.unmount();
  }
});
