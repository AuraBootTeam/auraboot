import { describe, it, expect } from 'vitest';
import {
  dispatch,
  initialize,
} from '~/plugins/core-designer/components/report-designer/contract/panel/engine';
import type { Dashboard, Widget } from '../types';
import {
  advance,
  binding,
  createTile,
  fit,
  flow,
  present,
  linked,
  move,
  readDeck,
  reorder,
  seed,
} from './deck';

const widget = { id: 'sales', x: 0, y: 0, config: { title: 'Sales' } } as Widget;
const board = { title: 'Operations', widgets: [widget] } as Dashboard;
const item = createTile('widget', 'sales', 'Sales');

describe('dashboard presentation', () => {
  it('derives pages while retaining the widget identity and a bounded last page', () => {
    const widgets = Array.from({ length: 7 }, (_, i) => ({ ...widget, id: 'w' + i, y: 6 - i }));
    const deck = seed({ ...board, widgets });
    expect(deck.slides.map((s) => s.items.length)).toEqual([6, 1]);
    expect(deck.slides[0].items[0].ref).toBe('w6');
    expect(deck.slides[1].items[0].ref).toBe('w0');
    expect(readDeck(deck)).toEqual(deck);
    expect(widgets[0].id).toBe('w0');
  });
  it('snaps movement and clamps geometry without moving the resize anchor', () => {
    expect(move(item, 14, -90, 675, false, 10)).toMatchObject({ x: 50, y: 0 });
    expect(move(item, 2000, 2000, 675, true, 10)).toMatchObject({ x: 40, y: 40, w: 1160, h: 635 });
    expect(move(item, -900, -900, 675, true, 1)).toMatchObject({ w: 100, h: 48 });
    expect(move({ ...item, locked: true }, 10, 0, 675, false, 1).x).toBe(40);
    expect(fit({ ...item, y: 600 }, 675).y).toBe(315);
  });
  it('separates stacking order from narrow reading order and wraps the playlist', () => {
    const layers = [item, { ...item, x: 10 }, { ...item, y: 1 }];
    expect(flow(layers, 1200).map((x) => x.i)).toEqual([0, 1, 2]);
    expect(flow(layers, 390).map((x) => x.i)).toEqual([2, 1, 0]);
    expect(reorder(layers, 1, 2)).toEqual([layers[0], layers[2], layers[1]]);
    expect(advance(0, 4, -1)).toBe(3);
    expect(advance(3, 4, 1)).toBe(0);
  });
  it('rejects invalid persisted geometry, empty playlists and runaway intervals', () => {
    const d = seed(board);
    for (const bad of [
      { slides: [] },
      { refresh: 1 },
      { rotate: -1 },
      { version: 2 },
      { slides: [{ title: 'x', items: [{ ...item, w: -1 }] }] },
    ])
      expect(readDeck({ ...d, ...bad })).toBeUndefined();
  });
  it('uses the report event transaction for a widget pick, a control edit and reset', () => {
    const { params, panel } = binding({
      ...seed(board),
      filter: 'Region',
      choices: 'East,West,East',
    });
    const state = initialize(panel!, params);
    const pick = dispatch(panel!, params, state, {
      event: 'pick',
      source: 'screen',
      value: 'East',
    });
    expect(pick.values.selection).toBe('East');
    expect(pick.steps?.[0]).toMatchObject({ event: 'pick', status: 'executed' });
    expect(
      dispatch(panel!, params, pick, { event: 'change', source: 'selection', value: 'West' }).values
        .selection,
    ).toBe('West');
    expect(
      dispatch(panel!, params, pick, { event: 'pick', source: 'screen', value: '' }).values
        .selection,
    ).toBeFalsy();
    expect(state.values.selection).toBeFalsy();
  });
  it('adapts linkage for each reference without altering the source', () => {
    expect(linked(widget, 'area').config.linkage?.emitField).toBe('area');
    expect(linked(widget, '').config.linkage).toBeUndefined();
  });
});
it('renders a view per instance and leaves the source unchanged', () => {
  const original = {
    ...widget,
    config: { ...widget.config, visualization: { exploration: { view: 'table', rows: ['city'] } } },
  };
  const instance = present(original, { ...item, field: 'city', view: 'bar' }, true);
  expect(instance.config.visualization?.exploration).toEqual({ view: 'bar', rows: ['city'] });
  expect(instance.config.linkage?.emitField).toBe('city');
  expect(original.config.visualization.exploration.view).toBe('table');
  expect(present(original, item, false)).toBe(original);
});
