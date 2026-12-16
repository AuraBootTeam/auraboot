import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExpressionEvaluator } from '../../../runtime/expression/evaluator';
import { businessFunctions } from '../../../runtime/expression/business-functions';
import { ScopedStateManager } from '../../../runtime/state/scoped-state';
import { CardGridBlockRenderer } from '../CardGridBlockRenderer';

const { handleAction, hasPermission } = vi.hoisted(() => ({ handleAction: vi.fn(), hasPermission: vi.fn<(code: string) => boolean>(() => true) }));
vi.mock('~/framework/meta/hooks/useActionHandler', () => ({ useActionHandler: () => ({ handleAction }) }));
vi.mock('~/contexts/AuthContext', () => ({ useAuth: () => ({ token: 'local', hasPermission }), usePermission: () => true }));
vi.mock('~/contexts/ToastContext', () => ({ useToastContext: () => ({
  showSuccessToast: vi.fn(), showErrorToast: vi.fn(), showWarningToast: vi.fn(), showInfoToast: vi.fn(),
}) }));
vi.mock('~/framework/meta/rendering/pages/hooks/useDictCache', () => ({
  useDictCache: () => ({ loaded: true, getDictLabel: () => undefined }),
}));
// Keep actual field/card renderers and form state; substitute only the leaf widget.
vi.mock('../../components/ComponentLoader', () => ({ ComponentLoader: ({ props }: any) => (
  <label>{props.label}<input aria-label={props['aria-label'] || props.label} value={props.value ?? ''}
    readOnly={props.readOnly} onChange={(event) => props.onChange(event.target.value)} /></label>
) }));

function setup(bind = true, grouped = false, computed = false, grid = false, reconcile = false, actions?: any[], conditionalCapacity = false, table = false) {
  const state = new ScopedStateManager({} as any);
  state.createScope('review');
  let rows: any[] = [
    { pid: 'quote-a', supplierName: 'Supplier A', availableQty: '60', proposedQty: '60', score: '100', sourcePid: 'source-a', sourceLabel: 'Same material' },
    { pid: 'quote-b', supplierName: 'Supplier B', availableQty: '70', proposedQty: '40', score: '90', sourcePid: 'source-b', sourceLabel: 'Same material' },
  ];
  if (grouped) rows.push({ pid: 'quote-c', supplierName: 'Supplier C', availableQty: '50',
    proposedQty: '0', score: '80', sourcePid: 'source-a', sourceLabel: 'Same material' });
  const listeners = new Set<() => void>();
  const data = {
    getData: () => rows, getState: () => ({ data: rows }),
    subscribe: (_key: string, listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const runtime = {
    getContext: () => ({ fn: businessFunctions, locale: 'en', t: (key: string) => key, ...state.getScope('review') }),
    getEvaluator: () => new ExpressionEvaluator(), getStateManager: () => state, getScopeId: () => 'review', getSchema: () => ({ id: 'review' }),
    getDataSourceManager: () => data, triggerFieldLinkage: vi.fn(),
  } as any;
  render(<CardGridBlockRenderer runtime={runtime} block={{ id: 'offers', blockType: 'card-grid',
    dataSource: 'offers', titleField: 'supplierName', ...(bind ? { field: 'choices' } : {}),
    ...(reconcile ? { draftRows: { identityFields: ['pid'], preserveFields: ['proposedQty'], preserveWhen: 'record.eligible !== false' } } : {}),
    ...(grid ? { fieldsLayout: { type: 'grid', cols: 12, rowGap: 12, colGap: 12 } } : {}),
    ...(grouped ? { groupByField: 'sourcePid', groupTitleField: 'sourceLabel' } : {}),
    ...(table ? {itemPresentation: 'table', rowSelection: {identityField:'pid', selectedField:'selected', positiveField:'availableQty', defaultSelected:true, label:'Include'}, table: {columns:[{field:'supplierName',label:'Supplier'},{field:'availableQty',label:'Available capacity'},{field:'proposedQty',label:'Proposed quantity'}]}} : {}),
    fields: [
      { field: 'availableQty', label: 'Available capacity', component: 'SmartInput', readOnly: true,
        ...(conditionalCapacity ? { visibleWhen: '${row.sourcePid === "source-a"}' } : {}) },
      { field: 'proposedQty', label: 'Proposed quantity', component: 'SmartInput' },
      { field: 'score', label: 'Score', component: 'SmartInput', readOnly: true, ...(grid ? { layout: { colSpan: 12 } } : {}) },
      ...(computed ? [{ field: 'groupTotal', label: 'Group total', component: 'SmartInput', valueWhen: '${fn.DECIMAL_SUM_BY(form.choices, "proposedQty", "sourcePid", row.sourcePid)}' }] : []),
    ],
    cardActions: table ? [] : actions || [{ code: 'preview', label: 'Preview', action: { type: 'command', command: 'test:preview' } }],
  } as any} />);
  return { state, refresh: (replacement?: any[]) => {
    rows = replacement || rows.map(row => ({ ...row, proposedQty: '999' }));
    listeners.forEach(listener => listener());
  } };
}

describe('Card-grid draft form fields', () => {
  beforeEach(() => {handleAction.mockReset(); hasPermission.mockReset().mockReturnValue(true);});

  it('edits flat table drafts independently and refreshes authoritative availability without replacing quantities', () => {
    const {state,refresh} = setup(true,false,false,false,false,undefined,false,true);
    const quantity = () => screen.getByRole('textbox',{name:'Supplier A · Proposed quantity'});
    fireEvent.change(quantity(),{target:{value:'12.000001'}});
    fireEvent.click(screen.getByRole('checkbox',{name:'Include · Supplier B'}));
    expect(state.getFieldValue('review','choices')).toMatchObject([
      {pid:'quote-a',proposedQty:'12.000001',selected:true},
      {pid:'quote-b',proposedQty:'40',selected:false},
    ]);
    act(() => refresh([
      {pid:'quote-a',supplierName:'Supplier A',availableQty:'0',proposedQty:'999'},
      {pid:'quote-b',supplierName:'Supplier B',availableQty:'25',proposedQty:'999'},
    ]));
    expect(quantity()).toHaveValue('12.000001');
    expect(quantity()).toHaveProperty('readOnly',true);
    expect(screen.getByRole('checkbox',{name:'Include · Supplier A'})).toBeDisabled();
    const tableRows = screen.getAllByTestId('card-grid-row');
    expect(within(tableRows[0]).getByRole('cell',{name:'0',exact:true})).toBeInTheDocument();
    expect(within(tableRows[1]).getByRole('cell',{name:'25',exact:true})).toBeInTheDocument();
    expect(screen.getByRole('textbox',{name:'Supplier B · Proposed quantity'})).toHaveValue('40');
    expect(handleAction).not.toHaveBeenCalled();
  });

  it('removes invisible fields before placing each card in its own grid', () => {
    setup(true, false, false, true, false, undefined, true);
    const cards: HTMLElement[] = screen.getAllByTestId('card-grid-card');
    expect(cards[0].querySelector('[data-testid="grid-item-availableQty"]')).not.toBeNull();
    expect((cards[0].querySelector('[data-testid="grid-item-proposedQty"]') as HTMLElement).style.gridColumn).toBe('7 / span 6');
    expect(cards[1].querySelector('[data-testid="grid-item-availableQty"]')).toBeNull();
    expect((cards[1].querySelector('[data-testid="grid-item-proposedQty"]') as HTMLElement).style.gridColumn).toBe('1 / span 6');
    expect(within(cards[1]).getByRole('textbox', { name: 'Proposed quantity' })).toHaveValue('40');
  });

  it('gates actions by current row and permissions and prevents concurrent duplicate actions', async () => {
    hasPermission.mockImplementation(code => code !== 'denied');
    let complete!: () => void;
    handleAction.mockImplementation(() => new Promise<void>(resolve => {complete = resolve;}));
    setup(true, false, false, false, false, [
      {code: 'return', label: 'Return', permissionCode: 'allowed', visibleWhen: 'record.sourcePid === "source-a"', action: {type: 'command', command: 'test:return'}},
      {code: 'denied', label: 'Denied action', permissionCode: 'denied', action: {type: 'command', command: 'test:denied'}},
      {code: 'eligible', label: 'Eligible action', enableWhen: 'record.availableQty > 65', action: {type: 'command', command: 'test:eligible'}},
    ]);
    expect(screen.getAllByRole('button', {name: 'Return'})).toHaveLength(1);
    expect(screen.queryByRole('button', {name: 'Denied action'})).toBeNull();
    const available = screen.getAllByRole('button', {name: 'Eligible action'});
    expect(available[0]).toBeDisabled(); expect(available[1]).toBeEnabled();
    fireEvent.click(available[1]); fireEvent.click(available[1]);
    expect(handleAction).toHaveBeenCalledTimes(1);
    expect(handleAction.mock.calls[0][1]).toMatchObject({pid: 'quote-b', availableQty: '70'});
    expect(screen.getByRole('button', {name: 'Return'})).toBeDisabled();
    await act(async () => complete());
    expect(screen.getByRole('button', {name: 'Return'})).toBeEnabled();
  });

  it('refreshes authoritative row facts while retaining only declared eligible draft inputs', () => {
    const {state, refresh} = setup(true, false, false, false, true);
    const first = () => within(screen.getByRole('group', {name: 'Supplier A'}));
    fireEvent.change(first().getByRole('textbox', {name: 'Proposed quantity'}), {target: {value: '59.000001'}});
    act(() => refresh([{pid: 'quote-a', supplierName: 'Supplier A', availableQty: '90', proposedQty: '70', score: '80', eligible: true, rowVersion: 7}]));
    expect(first().getByRole('textbox', {name: 'Available capacity'})).toHaveValue('90');
    expect(first().getByRole('textbox', {name: 'Proposed quantity'})).toHaveValue('59.000001');
    expect(state.getFieldValue('review', 'choices')[0]).toMatchObject({rowVersion: 7, eligible: true});
    expect(screen.queryByRole('group', {name: 'Supplier B'})).toBeNull();
    act(() => refresh([{pid: 'quote-a', supplierName: 'Supplier A', availableQty: '90', proposedQty: '0', score: '80', eligible: false, rowVersion: 8}]));
    expect(first().getByRole('textbox', {name: 'Proposed quantity'})).toHaveValue('0');
    expect(state.getFieldValue('review', 'choices')[0]).toMatchObject({rowVersion: 8, eligible: false});
  });

  it('uses opt-in field grid without changing read-only capacity or independent draft edits', () => {
    const { state } = setup(true, false, false, true);
    const cards = screen.getAllByTestId('card-grid-card') as HTMLElement[];
    const first = within(cards[0]);
    const fieldColumn = (name: string) => cards[0].querySelector<HTMLElement>(`[data-testid="grid-item-${name}"]`)?.style.gridColumn;
    expect(fieldColumn('availableQty')).toBe('1 / span 6');
    expect(fieldColumn('proposedQty')).toBe('7 / span 6');
    expect(fieldColumn('score')).toBe('1 / span 12');
    expect(first.getByRole('textbox', { name: 'Available capacity' })).toHaveProperty('readOnly', true);
    fireEvent.change(first.getByRole('textbox', { name: 'Proposed quantity' }), { target: { value: '40.000001' } });
    expect(state.getFieldValue('review', 'choices')[0].proposedQty).toBe('40.000001');
    expect(within(cards[1]).getByRole('textbox', { name: 'Proposed quantity' })).toHaveValue('40');
  });

  it('keeps existing cards stacked when no inner grid is declared', () => {
    setup();
    expect(screen.queryByTestId('grid-layout')).not.toBeInTheDocument();
  });


  it('updates computed source totals without persisting derived values', () => {
    const { state } = setup(true, true, true);
    const card = within(screen.getByRole('group', { name: 'Supplier C' }));
    expect(card.getByRole('textbox', { name: 'Group total' })).toHaveValue('60');
    expect(card.getByRole('textbox', { name: 'Group total' })).toHaveAttribute('readonly');
    fireEvent.change(card.getByRole('textbox', { name: 'Proposed quantity' }), { target: { value: '0.000001' } });
    expect(card.getByRole('textbox', { name: 'Group total' })).toHaveValue('60.000001');
    expect(within(screen.getByRole('group', { name: 'Supplier B' })).getByRole('textbox', { name: 'Group total' })).toHaveValue('40');
    expect(state.getFieldValue('review', 'choices')[2]).not.toHaveProperty('groupTotal');
  });

  it('keeps offered capacity read-only and submits edited draft rows only on an explicit action', () => {
    const { state } = setup();
    expect(state.getFieldValue('review', 'choices')).toHaveLength(2);
    expect(state.getFieldValue('review', 'choices')[1].proposedQty).toBe('40');
    const card = within(screen.getByRole('group', { name: 'Supplier B' }));
    expect(card.getByRole('textbox', { name: 'Available capacity' })).toHaveAttribute('readonly');
    expect(card.getByRole('textbox', { name: 'Score' })).toHaveAttribute('readonly');
    fireEvent.change(card.getByRole('textbox', { name: 'Proposed quantity' }), { target: { value: '40.000001' } });
    expect(state.getFieldValue('review', 'choices')[1]).toMatchObject({
      pid: 'quote-b', availableQty: '70', proposedQty: '40.000001', score: '90',
    });
    expect(handleAction).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getAllByTestId('card-grid-card')[1]).getByRole('button', { name: 'Preview' }));
    expect(handleAction.mock.calls[0][1]).toMatchObject({ proposedQty: '40.000001', availableQty: '70' });
  });

  it('preserves manual quantities on data refresh and accepts an explicit form replacement', () => {
    const { state, refresh } = setup();
    fireEvent.change(within(screen.getByRole('group', { name: 'Supplier A' })).getByRole('textbox', { name: 'Proposed quantity' }),
      { target: { value: '59' } });
    act(refresh);
    expect(within(screen.getByRole('group', { name: 'Supplier A' })).getByRole('textbox', { name: 'Proposed quantity' })).toHaveValue('59');
    act(() => state.updateField('review', 'choices', [{ pid: 'quote-c', supplierName: 'Supplier C',
      availableQty: '50', proposedQty: '0', score: '80' }]));
    expect(screen.queryByRole('group', { name: 'Supplier A' })).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Supplier C' })).getByRole('textbox', { name: 'Proposed quantity' })).toHaveValue('0');
  });

  it('renders all declared fields as read-only without a parent form binding', () => {
    const { state } = setup(false);
    expect(screen.getAllByRole('textbox', { name: 'Proposed quantity' }).every((input: HTMLElement) => input.hasAttribute('readonly'))).toBe(true);
    expect(state.getFieldValue('review', 'choices')).toBeUndefined();
  });

  it('groups by source identity and edits the original row after display reordering', () => {
    const { state, refresh } = setup(true, true);
    const groups: HTMLElement[] = screen.getAllByRole('region', { name: 'Same material' });
    expect(groups).toHaveLength(2);
    expect(groups[0].querySelectorAll('[data-testid="card-grid-card"]')).toHaveLength(2);
    expect(groups[1].querySelectorAll('[data-testid="card-grid-card"]')).toHaveLength(1);
    const card = within(within(groups[0]).getByRole('group', { name: 'Supplier C' }));
    fireEvent.change(card.getByRole('textbox', { name: 'Proposed quantity' }),
      { target: { value: '0.000001' } });
    expect(state.getFieldValue('review', 'choices').map((row: any) => row.proposedQty))
      .toEqual(['60', '40', '0.000001']);
    act(refresh);
    expect(card.getByRole('textbox', { name: 'Proposed quantity' })).toHaveValue('0.000001');
    fireEvent.click(groups[0].querySelectorAll('[data-testid="card-grid-action-preview"]')[1]);
    expect(handleAction.mock.calls[0][1]).toMatchObject({ pid: 'quote-c', sourcePid: 'source-a', proposedQty: '0.000001' });
  });

  it('keeps missing identities separate and reacts to explicit draft replacement', () => {
    const { state } = setup(true, true);
    act(() => state.updateField('review', 'choices', [
      { pid: 'unknown-a', supplierName: 'Unknown A', sourceLabel: 'Unknown source', proposedQty: '1' },
      { pid: 'unknown-b', supplierName: 'Unknown B', sourceLabel: 'Unknown source', proposedQty: '2' },
    ]));
    const groups: HTMLElement[] = screen.getAllByRole('region', { name: 'Unknown source' });
    expect(groups).toHaveLength(2);
    expect(groups.every(group => group.querySelectorAll('[data-testid="card-grid-card"]').length === 1)).toBe(true);
    expect(screen.queryByRole('group', { name: 'Supplier C' })).toBeNull();
  });
});

function setupJoinedGroups(duplicate = false, pendingParents = false, compact = false, formOnly = false, details = false, nested = false, paired = false, firstOnly = false, large = false) {
  let parentsReady = !pendingParents;
  const state = new ScopedStateManager({} as any);state.createScope('joined', { form: pendingParents ? { demands: [] } : {} });
  const parents = [
    { sourcePid: 's-a', sourceLabel: 'Same material', remainingQty: '100', quantity: '100' },
    { sourcePid: duplicate ? 's-a' : 's-b', sourceLabel: 'Same material', remainingQty: '80', quantity: '80' },
    { sourcePid: 's-new', sourceLabel: 'New material', remainingQty: '50', quantity: '50' },
  ];
  let offers = [
    { pid: 'offer-a', sourcePid: 's-a', supplierName: 'Alpha', proposedQty: '60' },
    { pid: 'offer-b', sourcePid: 's-a', supplierName: 'Beta', proposedQty: '40' },
    { pid: 'offer-c', sourcePid: 's-b', supplierName: 'Alpha', proposedQty: '80' },
  ];
  if (large) {
    for (let i = 0; i < 40; i++) {
      const sourcePid = 'extra-' + i;
      parents.push({ ...parents[0], sourcePid });
      for (let j = 0; j < 5; j++) offers.push({ ...offers[0], sourcePid, pid: sourcePid + '-' + j });
    }
  }
  if(nested) for(const parent of parents)(parent as any).children=offers.filter(row=>row.sourcePid===parent.sourcePid);
  const listeners = new Set<() => void>();
  const reads: string[] = [];
  if (formOnly) state.updateField('joined', 'demands', parents);
  const pairedSource = () => ({ targets: parents, offers });
  let pairedData = pairedSource();
  const manager = {
    getData: (id: string) => { reads.push(id); return id === 'paired' ? pairedData : id === 'parents' ? (parentsReady ? parents : null) : offers; },
    getState: (id: string) => ({ data: id === 'paired' ? pairedData : id === 'parents' ? (parentsReady ? parents : null) : offers, loading: id === 'parents' && !parentsReady }),
    subscribe: (_id: string, listener: () => void) => {listeners.add(listener);return () => listeners.delete(listener);},
  };
  const runtime = {
    getContext: () => ({ fn: businessFunctions, locale: 'en', t: (key: string) => key, ...state.getScope('joined') }),
    getEvaluator: () => new ExpressionEvaluator(),getStateManager: () => state,getScopeId: () => 'joined',
    getSchema: () => ({ id: 'joined' }),getDataSourceManager: () => manager,triggerFieldLinkage: vi.fn(),
  } as any;
  render(<CardGridBlockRenderer runtime={runtime} block={{
    id: 'joined',blockType: 'card-grid',dataSource: paired ? 'paired' : nested ? 'parents' : 'offers',
    ...(nested ? {childrenField:'children'} : {field:'allocations'}),
    ...(paired ? {sourceRowsPath:'offers',draftRows:{identityFields:['pid'],preserveFields:['proposedQty']}} : {}),titleField: 'supplierName',
    groupByField: 'sourcePid',groupTitleField: 'sourceLabel',collapsibleGroups: true,groupsDefaultOpen: firstOnly ? 'first' : true,compact,groupDescriptionField: 'remainingQty',
    searchFields: ['supplierName'],searchPlaceholder: 'Search suppliers',
    groupRows: { ...(formOnly ? {} : {dataSource: paired ? 'paired' : 'parents'}),
      ...(paired ? {sourceRowsPath:'targets'} : {}),field: 'demands',identityField: 'sourcePid',titleField: 'sourceLabel',
      summaryFields: [{ field: 'remainingQty',label: 'Remaining',component: 'SmartInput',readOnly: true }],
      ...(details ? {detailsLabel: 'Quantity basis', detailsFields: [{field:'remainingQty',label:'Frozen basis',component:'SmartInput',readOnly:true}]} : {}),
      fields: [{ field: 'quantity',label: 'Purchase target',component: 'SmartInput', readOnly: pendingParents || formOnly }],emptyText: 'Not dispatched',
    },fields: [{field:'proposedQty',label:'Proposed quantity',component:'SmartInput'}],
  } as any} />);
  const refreshPair = () => {
    pairedData = {
      targets: [parents[0], {...parents[1], sourcePid:'s-added',sourceLabel:'Added material'}],
      offers: [offers[0], {...offers[2], pid:'offer-new',sourcePid:'s-added'}],
    };
    listeners.forEach(fn=>fn());
  };
  return { state, reads, refreshPair, loadParents: () => { parentsReady = true; listeners.forEach(fn => fn()); }, refresh: () => { offers = offers.map(row => ({...row,proposedQty:'999'}));listeners.forEach(fn => fn()); } };
}

describe('Joined card groups keep source and offer drafts independent', () => {
  it('retains material titles while deferring distant secondary summaries', () => {
    const callbacks = new Map<Element, () => void>();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private notify: (entries: unknown[]) => void) {}
      observe(element: Element) {
        callbacks.set(element, () => this.notify([{ isIntersecting: true, boundingClientRect: { height: 300 } }]));
      }
      disconnect() {}
    });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    try {
      setupJoinedGroups(false, false, true, false, false, false, true, true, true);
      expect(screen.getAllByTestId('card-group-title')).toHaveLength(43);
      expect(screen.getAllByTestId('card-group-summary')).toHaveLength(1);
      const last = screen.getAllByTestId('card-grid-group').at(-1)!;
      const slot = [...callbacks.keys()].find(el => last.querySelector('summary')?.contains(el))!;
      act(() => callbacks.get(slot)!());
      expect(screen.getAllByTestId('card-group-summary')).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('windows large open groups without slicing or discarding form drafts', () => {
    const observers = new Map<Element, (near: boolean) => void>();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private notify: (entries: unknown[]) => void) {}
      observe(element: Element) {
        observers.set(element, near => this.notify([{ isIntersecting: near, boundingClientRect: { height: 300 } }]));
      }
      disconnect() {}
    });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    try {
      const {state} = setupJoinedGroups(false, false, false, false, false, false, true, false, true);
      expect(screen.getAllByTestId('card-grid-group')).toHaveLength(43);
      const slots = Array.from(observers.values());
      expect(screen.getAllByTestId('card-grid-card')).toHaveLength(2);
      act(() => slots[0](false));
      const showLast = slots.at(-1)!;
      act(() => showLast(true));
      const inputs = screen.getAllByRole('textbox', {name: 'Proposed quantity'});
      expect(inputs).toHaveLength(5);
      fireEvent.change(inputs[4], {target: {value: '17'}});
      act(() => showLast(false));
      expect(screen.queryAllByTestId('card-grid-card')).toHaveLength(0);
      expect(state.getFieldValue('joined','allocations')).toHaveLength(203);
      act(() => showLast(true));
      expect(screen.getAllByRole('textbox', {name: 'Proposed quantity'})[4]).toHaveValue('17');
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('mounts only open groups and restores edited values at the original source index', () => {
    const {state} = setupJoinedGroups(false, false, false, false, false, false, true, true);
    const groups = screen.getAllByTestId('card-grid-group') as HTMLDetailsElement[];
    const second = groups[1];
    const toggle = (open: boolean) => {
      second.open = open;
      fireEvent(second, new Event('toggle'));
    };
    expect(screen.getAllByLabelText('Proposed quantity')).toHaveLength(2);
    toggle(true);
    fireEvent.change(within(second).getByRole('textbox', { name: 'Proposed quantity' }), {target: {value: '71'}});
    toggle(false);
    expect(second.querySelector('[data-testid="card-grid-tracks"]')).toBeNull();
    toggle(true);
    expect(within(second).getByRole('textbox', { name: 'Proposed quantity' })).toHaveValue('71');
    expect(state.getFieldValue('joined','allocations').map((r: any) => r.proposedQty)).toEqual(['60','40','71']);
  });
  it('replaces paired material and offer membership together while preserving a surviving draft', () => {
    const {refreshPair,state}=setupJoinedGroups(false,false,false,false,false,false,true);
    const input=screen.getAllByRole('textbox',{name:'Proposed quantity'})[0];
    fireEvent.change(input,{target:{value:'23'}});
    act(refreshPair);
    expect(screen.getByText('Added material')).toBeInTheDocument();
    expect(state.getFieldValue('joined','allocations').map((row: any)=>row.pid)).toEqual(['offer-a','offer-new']);
    expect(state.getFieldValue('joined','allocations')[0].proposedQty).toBe('23');
  });
  it('reads nested child cards and immutable parents from one response without joining unrelated groups', () => {
    setupJoinedGroups(false,false,true,false,true,true);
    const groups=screen.getAllByTestId('card-grid-group');
    expect(groups[0].querySelectorAll('[data-testid="card-grid-card"]')).toHaveLength(2);
    expect(groups[1].querySelectorAll('[data-testid="card-grid-card"]')).toHaveLength(1);
    expect(groups[2].querySelectorAll('[data-testid="card-grid-card"]')).toHaveLength(0);
    expect(within(groups[0].querySelector('[data-testid="card-grid-card"]') as HTMLElement).getByRole('textbox',{name:'Proposed quantity'})).toHaveAttribute('readonly');
  });
  it('keeps supplementary group facts collapsed and read-only without changing allocation drafts', () => {
    const {state}=setupJoinedGroups(false,false,true,true,true);
    const group=screen.getAllByTestId('card-grid-group')[0];
    const details=group.querySelector('[data-testid="card-group-details"]') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    fireEvent.click(details.querySelector('summary')!);
    expect(details.open).toBe(true);
    const basis=within(details).getByRole('textbox',{name:'Frozen basis'});
    expect(basis).toHaveValue('100');expect(basis).toHaveAttribute('readonly');
    fireEvent.change(basis,{target:{value:'999'}});
    expect(state.getFieldValue('joined','demands')[0].remainingQty).toBe('100');
    expect(state.getFieldValue('joined','allocations')[0].proposedQty).toBe('60');
  });
  it('groups an explicit form-only preview without fetching or overwriting its parent snapshot', () => {
    const {state,reads,refresh} = setupJoinedGroups(false,false,true,true);
    expect(reads).not.toContain('parents');
    expect(screen.queryByTestId('card-grid-loading')).not.toBeInTheDocument();
    const groups = screen.getAllByTestId('card-grid-group');
    expect(groups).toHaveLength(3);
    expect(groups[2]).toHaveTextContent('Not dispatched');
    expect(within(groups[0]).getByRole('textbox',{name:'Purchase target'})).toHaveProperty('readOnly',true);
    const original=state.getFieldValue('joined','demands');
    act(refresh);
    expect(state.getFieldValue('joined','demands')).toBe(original);
    expect(within(groups[0]).getByRole('textbox',{name:'Remaining'})).toHaveValue('100');
    expect(reads).not.toContain('parents');
  });

  it('separates compact material context from immutable summary without redirecting draft edits', () => {
    const {state} = setupJoinedGroups(false, false, true);
    const first: HTMLElement = screen.getAllByTestId('card-grid-group')[0];
    expect(first.querySelector<HTMLElement>('[data-testid="card-grid-tracks"]')!.style.alignItems).toBe('start');
    expect(first.querySelector('[data-testid="card-group-description"]')).toHaveClass('block');
    expect(first.querySelector<HTMLElement>('[data-testid="card-group-heading"]')!.style.gridTemplateColumns).toContain('24rem');
    expect(first.querySelector<HTMLElement>('[data-testid="card-group-summary"]')!.style.gridTemplateColumns).toContain('6rem');
    expect(within(first).getByRole('textbox', {name: 'Remaining'})).toHaveProperty('readOnly',true);
    const quantity = within(within(first).getByRole('group',{name:'Beta'})).getByRole('textbox',{name:'Proposed quantity'});
    fireEvent.change(quantity,{target:{value:'30.000001'}});
    fireEvent.click(first.querySelector('summary')!);fireEvent.click(first.querySelector('summary')!);
    expect(quantity).toHaveValue('30.000001');
    expect(state.getFieldValue('joined','allocations').map((row:any)=>row.proposedQty)).toEqual(['60','30.000001','80']);
  });

  it('waits for parent data when offers arrive first and then joins every source', () => {
    const { state, loadParents } = setupJoinedGroups(false, true);
    expect(screen.getByTestId('card-grid-loading')).toBeInTheDocument();
    expect(state.getFieldValue('joined', 'demands')).toEqual([]);
    act(loadParents);
    expect(screen.getAllByTestId('card-grid-group')).toHaveLength(3);
    expect(screen.getAllByTestId('card-grid-card')).toHaveLength(3);
  });

  it('retains empty parent groups and does not lose or redirect edited rows through search and collapse', () => {
    const { state,refresh } = setupJoinedGroups();
    const groups = screen.getAllByTestId('card-grid-group');expect(groups).toHaveLength(3);
    expect(groups[2]).toHaveTextContent('Not dispatched');
    const first=within(groups[0]);
    fireEvent.change(first.getByRole('textbox',{name:'Purchase target'}),{target:{value:'90.000001'}});
    fireEvent.change(within(first.getByRole('group',{name:'Beta'})).getByRole('textbox',{name:'Proposed quantity'}),{target:{value:'30.000001'}});
    fireEvent.change(first.getByRole('searchbox',{name:'Search suppliers'}),{target:{value:'Alpha'}});
    expect(Array.from(groups[0].querySelectorAll('fieldset')).some(el=>(el as Element).getAttribute('aria-label')==='Beta')).toBe(false);
    fireEvent.change(first.getByRole('searchbox', { name: 'Search suppliers' }), { target: { value: 'no-match' } });
    expect(first.getByRole('status')).toHaveTextContent('No matching results. Adjust your search.');
    expect(groups[1]).not.toHaveTextContent('No matching results.');
    expect(groups[2]).toHaveTextContent('Not dispatched');
    fireEvent.change(first.getByRole('searchbox',{name:'Search suppliers'}),{target:{value:''}});
    expect(groups[0]).not.toHaveTextContent('No matching results. Adjust your search.');
    expect(within(first.getByRole('group',{name:'Beta'})).getByRole('textbox',{name:'Proposed quantity'})).toHaveValue('30.000001');
    fireEvent.click(groups[0].querySelector('summary')!);fireEvent.click(groups[0].querySelector('summary')!);
    act(refresh);
    expect(state.getFieldValue('joined','demands')[0].quantity).toBe('90.000001');
    expect(state.getFieldValue('joined','demands')[1].quantity).toBe('80');
    expect(state.getFieldValue('joined','allocations').map((row:any)=>row.proposedQty)).toEqual(['60','30.000001','80']);
  });
  it('rejects duplicate parent identities instead of joining different material rows by label', () => {
    expect(() => setupJoinedGroups(true)).toThrow(/group identity/i);
  });
});
