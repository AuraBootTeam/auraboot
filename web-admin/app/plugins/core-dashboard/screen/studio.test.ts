import { it, expect } from 'vitest';
import { binding, seed, createTile, readDeck } from './deck';
import {
  dispatch,
  initialize,
} from '~/plugins/core-designer/components/report-designer/contract/panel/engine';
import type { Dashboard, Widget } from '../types';
import {
  capture,
  applyLayout,
  stack,
  arrange,
  mapped,
  publish,
  resolve,
  reconcile,
} from './studio';
const widget = { id: 'sales', x: 0, y: 0, config: { title: 'Sales' } } as Widget;
const board = {
  title: 'Operations',
  widgets: [widget],
  pid: 'board',
  status: 'published',
} as Dashboard;
const deck = seed(board);
const item = createTile('widget', 'sales', 'Sales');
it('combines parameter change actions with explicit per-tile mappings', () => {
  const { params, panel } = binding({
    ...deck,
    filter: 'Area',
    dimensions: [{ id: 'd1', label: 'State', choices: 'draft,paid' }],
    rules: [
      {
        source: 'selection',
        condition: 'eq',
        test: 'South',
        target: 'd1',
        action: 'set',
        value: 'draft',
      },
    ],
  });
  const state = dispatch(panel!, params, initialize(panel!, params), {
    source: 'screen',
    event: 'pick',
    value: 'South',
  });
  expect(state.values.d1).toBe('draft');
  expect(mapped({ ...item, fields: { d1: 'order_status' } }, { d1: 'draft' })).toEqual({
    order_status: 'draft',
  });
  expect(readDeck({ ...deck, dimensions: [{ id: 'd1', label: '', choices: '' }] })).toBeUndefined();
});
it('keeps mobile visibility and order independent of desktop', () => {
  const items = [
    item,
    { ...item, mobile: { order: 0, height: 350, hidden: false } },
    { ...item, mobile: { order: 2, height: 310, hidden: true } },
  ];
  expect(stack(items).map((x) => x.i)).toEqual([1, 0]);
  expect(items[0]).toBe(item);
});
it('pins a released snapshot and checks the publishing board and retirement', () => {
  const v1 = publish(deck, widget, 'Sales'),
    v2 = publish(v1, { ...widget, config: { ...widget.config, title: 'New' } }, 'Sales');
  const source = { ...board, layoutConfig: { ...board.layoutConfig, screen: v2 } };
  const tile = { ...item, shared: { pid: 'board', version: 1 } };
  expect(resolve(source, tile)?.config.title).toBe('Sales');
  expect(resolve({ ...source, status: 'draft' }, tile)).toBeUndefined();
  v2.assets![0].retired = true;
  expect(resolve(source, tile)).toBeUndefined();
  expect(resolve(source, { ...tile, shared: { pid: 'board', version: 2 } })?.config.title).toBe(
    'New',
  );
});
it('preserves component identity and locked positions when applying layouts', () => {
  const input = { ...deck, slides: [{ title: 'Page', items: [item, { ...item, locked: true }] }] };
  for (const style of ['grid', 'focus', 'brief'] as const) {
    const result = arrange(input, 0, style);
    expect(result.slides[0].items[1]).toEqual(input.slides[0].items[1]);
    expect(result.slides[0].items[0].ref).toBe(item.ref);
    expect(readDeck(result)).toBeDefined();
  }
});
it('merges independent edits and resolves overlapping paths explicitly against the new revision', () => {
  const theirs = { ...deck, rotate: 30, revision: 'new' };
  expect(reconcile(deck, { ...deck, refresh: 60 }, theirs).deck).toMatchObject({
    refresh: 60,
    rotate: 30,
    revision: 'new',
  });
  const mine = { ...deck, rotate: 10 };
  expect(reconcile(deck, mine, theirs).conflicts).toEqual(['screen.rotate']);
  expect(reconcile(deck, mine, theirs, 'mine').deck?.rotate).toBe(10);
  expect(reconcile(deck, mine, theirs, 'theirs').deck?.rotate).toBe(30);
});

it('shares only geometry, preserving the recipients own references and field names', () => {
  const template = capture(deck, 0);
  expect(template.slots[0]).not.toHaveProperty('ref');
  const target = {
    ...deck,
    slides: [{ title: 'Revenue', items: [{ ...item, ref: 'orders', field: 'state' }] }],
  };
  expect(applyLayout(target, 0, template).slides[0].items[0]).toMatchObject({
    ref: 'orders',
    field: 'state',
    w: template.slots[0].w,
  });
});
