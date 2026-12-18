import { describe, expect, it } from 'vitest';
import { dispatch, initialize, submitValues } from './engine';
import type { ParameterPanel, PanelRule, Parameter } from '../report';
const common = { label: '输入', required: false, input: 'user' } as const;
const parameters: Parameter[] = [
  { ...common, id: 'area', kind: 'text', default: 'East' },
  { ...common, id: 'price', kind: 'number' },
  { ...common, id: 'period', kind: 'dateRange' },
  { ...common, id: 'first', kind: 'date' },
  { ...common, id: 'choice', kind: 'select', options: [{ value: 'A', label: '一' }] },
  { ...common, id: 'fixed', kind: 'text', input: 'route', default: 'private' },
];
function config(...rules: PanelRule[]): ParameterPanel {
  return {
    columns: 2,
    controls: [{ parameter: 'price', widget: 'slider', span: 1, hidden: true }],
    rules,
  };
}
describe('report parameter transactions', () => {
  it('evaluates conditions in order, cascades changes and coalesces refresh', () => {
    const panel = config(
      {
        event: 'pick',
        source: 'sales',
        conditions: [
          { left: { fromKind: 'event' }, op: 'gt', right: { fromKind: 'literal', text: '0.09' } },
        ],
        actions: [
          {
            kind: 'set',
            parameter: 'price',
            value: { fromKind: 'event', transform: 'multiply', operand: '3' },
          },
          { kind: 'refresh' },
        ],
      },
      {
        event: 'change',
        source: 'price',
        conditions: [],
        actions: [
          { kind: 'show', parameter: 'price' },
          { kind: 'disable', parameter: 'area' },
          { kind: 'refresh' },
        ],
      },
    );
    const start = initialize(panel, parameters);
    const state = dispatch(panel, parameters, start, {
      event: 'pick',
      source: 'sales',
      value: '0.1',
    });
    expect(state).toMatchObject({
      refresh: 1,
      trace: [1, 2],
      hidden: { price: false },
      disabled: { area: true },
      values: { price: '0.3' },
    });
    expect(start.hidden.price).toBe(true);
    expect(
      dispatch(panel, parameters, start, { event: 'pick', source: 'sales', value: '0.09' }),
    ).toEqual(start);
  });
  it('stops oscillations and rolls back every preceding action', () => {
    const panel = config(
      ...['East', 'West'].map(
        (v, i): PanelRule => ({
          event: 'change',
          source: 'area',
          conditions: [
            { left: { fromKind: 'event' }, op: 'eq', right: { fromKind: 'literal', text: v } },
          ],
          actions: [
            { kind: 'show', parameter: 'price' },
            { kind: 'refresh' },
            {
              kind: 'set',
              parameter: 'area',
              value: { fromKind: 'literal', text: i ? 'East' : 'West' },
            },
          ],
        }),
      ),
    );
    const start = initialize(panel, parameters);
    expect(
      dispatch(panel, parameters, start, { event: 'change', source: 'area', value: 'West' }),
    ).toEqual({ ...start, error: 'CYCLE' });
  });
  it('bounds growing cascades without a repeated state', () => {
    const panel = config({
      event: 'change',
      source: 'price',
      conditions: [],
      actions: [
        {
          kind: 'set',
          parameter: 'price',
          value: { fromKind: 'event', transform: 'add', operand: '1' },
        },
      ],
    });
    expect(
      dispatch(panel, parameters, initialize(panel, parameters), {
        event: 'change',
        source: 'price',
        value: '1',
      }).error,
    ).toBe('CYCLE');
  });
  it('maps dashboard events, ignores repeated values and clears optional defaults explicitly', () => {
    const panel = config(
      { event: 'change', source: 'area', conditions: [], actions: [{ kind: 'refresh' }] },
      {
        event: 'click',
        label: '清空',
        conditions: [],
        actions: [{ kind: 'clear', parameter: 'area' }],
      },
    );
    panel.dashboard = { group: 'sales', field: 'name', pid: 'demo', parameter: 'area' };
    const next = dispatch(panel, parameters, initialize(panel, parameters), {
      event: 'dashboard',
      value: 'West',
    });
    expect(next.values).toEqual({ area: 'West' });
    expect(dispatch(panel, parameters, next, { event: 'dashboard', value: 'West' }).refresh).toBe(
      1,
    );
    expect(
      submitValues(dispatch(panel, parameters, next, { event: 'click', index: 1 }).values, panel),
    ).toEqual({ area: null });
  });
  it('extracts range boundaries and rejects invalid dates', () => {
    const panel = config({
      event: 'change',
      source: 'period',
      conditions: [],
      actions: [
        {
          kind: 'set',
          parameter: 'first',
          value: { fromKind: 'parameter', parameter: 'period', transform: 'start' },
        },
      ],
    });
    const start = initialize(panel, parameters);
    const run = (end: string) =>
      dispatch(panel, parameters, start, {
        event: 'change',
        source: 'period',
        value: { start: '2024-02-01', end },
      });
    expect(run('2024-02-29').values.first).toBe('2024-02-01');
    expect(run('2024-02-30').error).toBe('TYPE');
    expect(run('2024-01-30').error).toBe('TYPE');
  });
  it('evaluates load, any and reset, keeps route inputs outside the context', () => {
    const panel = config(
      {
        event: 'load',
        match: 'any',
        conditions: ['West', 'East'].map((text) => ({
          left: { fromKind: 'parameter', parameter: 'area' },
          op: 'eq',
          right: { fromKind: 'literal', text },
        })),
        actions: [{ kind: 'clear', parameter: 'area' }],
      },
      {
        event: 'click',
        label: '重置',
        conditions: [],
        actions: [{ kind: 'reset', parameter: 'area' }],
      },
    );
    const start = initialize(panel, parameters);
    expect(start.values).toEqual({ area: '' });
    expect(dispatch(panel, parameters, start, { event: 'click', index: 1 }).values).toEqual({
      area: 'East',
    });
    for (const source of ['choice', 'fixed', 'price', 'missing'])
      expect(
        dispatch(panel, parameters, start, { event: 'change', source, value: 'B' }).error,
      ).toBe('TYPE');
  });
});
