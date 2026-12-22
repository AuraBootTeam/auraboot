import { trackPlayback, restorePlayback } from './playback';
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

const layer = (uid: string) => ({ ...item, uid, title: uid });
const layers = (...items: (typeof item)[]) => ({
  ...deck,
  slides: [{ uid: 'page', title: 'Summary', items }],
});
it('matches repeated references by instance through deletion, movement and insertion', () => {
  const a = layer('a'),
    b = layer('b'),
    c = layer('c');
  const merged = reconcile(
    layers(a, b, c),
    layers(c, a, layer('d')),
    layers({ ...a, x: 80 }, b, { ...c, y: 100 }, layer('e')),
  );
  expect(merged.conflicts).toEqual([]);
  expect(merged.deck?.slides[0].items.map((i) => [i.uid, i.x, i.y])).toEqual([
    ['c', 40, 100],
    ['a', 80, 40],
    ['d', 40, 40],
    ['e', 40, 40],
  ]);
});
it('keeps delete vs edit distinct from property conflicts', () => {
  const a = layer('a'),
    b = layer('b');
  const base = layers(a, b),
    left = layers({ ...a, x: 20, y: 10 }),
    right = layers({ ...a, x: 30, y: 60 }, { ...b, w: 300 });
  const { conflicts } = reconcile(base, left, right);
  const prefix = 'screen.slides.page.items.';
  expect(conflicts).toEqual([prefix + 'a.x', prefix + 'a.y', prefix + 'b']);
  const picked = reconcile(base, left, right, {
    [prefix + 'a.x']: 'mine',
    [prefix + 'a.y']: 'theirs',
    [prefix + 'b']: 'mine',
  });
  expect(picked.deck?.slides[0].items).toEqual([{ ...a, x: 20, y: 60 }]);
});
it('requires an order decision on incompatible moves but preserves changes on both sides', () => {
  const a = layer('a'),
    b = layer('b'),
    c = layer('c');
  const r = reconcile(
    layers(a, b, c),
    layers(b, { ...a, x: 55 }, c),
    layers(a, { ...c, w: 500 }, b),
    'mine',
  );
  expect(r.conflicts).toEqual(['screen.slides.page.items.order']);
  expect(r.deck?.slides[0].items).toEqual([b, { ...a, x: 55 }, { ...c, w: 500 }]);
});
it('assigns deterministic identities once and rejects duplicate ids', () => {
  const raw = { ...deck, slides: [{ title: 'First', items: [item, item] }] };
  expect(readDeck(raw)).toEqual(readDeck(readDeck(raw)));
  expect(readDeck(raw)?.slides[0].items.map((i) => i.uid)).toEqual(['t0', 't1']);
  expect(readDeck(layers(layer('a'), layer('a')))).toBeUndefined();
  expect(readDeck({ ...deck, slides: [deck.slides[0], deck.slides[0]] })).toBeUndefined();
});
it('rejects an oversized combined layout without clipping either branch', () => {
  const items = Array.from({ length: 59 }, (_, i) => layer('a' + i));
  expect(
    reconcile(layers(...items), layers(...items, layer('left')), layers(...items, layer('right')))
      .deck,
  ).toBeUndefined();
});

it('limits offline recovery to the same tab scope and dashboard, consuming it on resume', () => {
  const state = {
    scope: 'tenant/user/board',
    pid: 'one',
    slide: 's2',
    paused: true,
    values: { selection: 'South' },
  };
  const stop = trackPlayback(state);
  try {
    window.dispatchEvent(new Event('offline'));
    expect(restorePlayback('other', 'one')).toBeUndefined();
    expect(restorePlayback(state.scope, 'one')).toMatchObject({
      slide: 's2',
      paused: true,
      values: { selection: 'South' },
    });
    expect(restorePlayback(state.scope, 'other')).toBeUndefined();
    window.dispatchEvent(new Event('offline'));
    trackPlayback(state)();
    expect(restorePlayback(state.scope, 'one')).toBeUndefined();
  } finally {
    stop();
  }
});
