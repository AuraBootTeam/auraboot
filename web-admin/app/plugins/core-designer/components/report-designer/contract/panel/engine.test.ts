import { describe, expect, it } from 'vitest';
import { restoreQuery, dispatch, initialize, submitValues } from './engine';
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
    ).toEqual({
      ...start,
      steps: [{ event: 'pick', source: 'sales', rule: 1, status: 'skipped', checks: [false] }],
      diagnostics: [{ index: 1, matched: false, actions: 0 }],
    });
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
    ).toEqual({
      ...start,
      error: 'CYCLE',
      steps: expect.arrayContaining([expect.objectContaining({ rule: 2, status: 'executed' })]),
      diagnostics: [
        { index: 1, matched: false, actions: 0 },
        { index: 2, matched: true, actions: 3 },
        { index: 1, matched: true, actions: 3 },
        { index: 2, matched: false, actions: 0 },
      ],
    });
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

describe('calendar and fiscal presets', () => {
  it('computes inclusive periods across leap day and fiscal years', async () => {
    const { periodRange, periodName } = await import('./period');
    expect(periodRange('2024-02-20', 'month')).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(periodRange('2024-01-01', 'fiscalQuarter', 11)).toEqual({
      start: '2023-11-01',
      end: '2024-01-31',
    });
    expect(periodRange('2025-03-01', 'fiscalYear', 4, -1)).toEqual({
      start: '2023-04-01',
      end: '2024-03-31',
    });
    expect(periodName({ unit: 'fiscalQuarter', firstMonth: 11 }, '2023-11-01')).toBe('FY2023 Q1');
    expect(() => periodRange('2023-02-29', 'year')).toThrow();
  });
  it('keeps read-only periods fixed through events', () => {
    const p: Parameter = {
      ...common,
      id: 'f',
      kind: 'dateRange',
      readOnly: true,
      period: { unit: 'quarter', anchor: '2026-01-05', firstMonth: 1, offset: -1 },
    };
    const state = initialize(config(), [p]);
    expect(state.values.f).toEqual({ start: '2025-10-01', end: '2025-12-31' });
    expect(dispatch(config(), [p], state, { event: 'change', source: 'f', value: '' }).error).toBe(
      'READ_ONLY',
    );
  });
});

it('restores only writable inputs and rolls back invalid personal values', () => {
  const panel = config(),
    state = initialize(panel, parameters);
  const applied = restoreQuery(panel, parameters, state, {
    area: 'West',
    fixed: 'ignored',
    price: '10',
  });
  expect(applied.values).toEqual({ area: 'West' });
  expect(applied.refresh).toBe(1);
  const rejected = restoreQuery(panel, parameters, applied, {
    area: 'East',
    choice: 'not-a-choice',
  });
  expect(rejected.values).toEqual(applied.values);
  expect(rejected.error).toBe('TYPE');
});
it('clears the dependent chain when a multiselect parent changes and preserves explicit empty sets', () => {
  const params: Parameter[] = Array.from({ length: 5 }, (_, i) => ({
    ...common,
    kind: 'text',
    id: 'p' + i,
    multiple: i === 0,
  }));
  const panel = config();
  panel.controls = params.map((p, i) => ({
    parameter: p.id,
    widget: 'lookup',
    span: 1,
    lookup: {
      dataset: 'main',
      labelField: 'name',
      valueField: 'id',
      ...(i ? { dependsOn: 'p' + (i - 1), filterField: 'parent' } : {}),
    },
  }));
  const loaded = restoreQuery(panel, params, initialize(panel, params), {
    p0: ['a', 'b'],
    p1: 'c',
    p2: 'd',
    p3: 'e',
    p4: 'f',
  });
  expect(loaded.values.p4).toBe('f');
  const refresh = dispatch(panel, params, loaded, { event: 'change', source: 'p0', value: [] });
  expect(submitValues(refresh.values, panel)).toEqual({
    p0: [],
    p1: null,
    p2: null,
    p3: null,
    p4: null,
  });
});

describe('period formula defaults', () => {
  it('computes nested defaults before rounding and applying the offset', async () => {
    const { periodDefault } = await import('./period');
    const base = { unit: 'day' as const, firstMonth: 3, anchor: '2024-03-31' };
    for (const [formula, expected] of Object.entries({
      'EDATE(ANCHOR,-1)': '2024-02-29',
      'EOMONTH(ANCHOR, -13)': '2023-02-28',
      'FYEND( ADDDAYS(ANCHOR,-31) )': '2024-02-29',
      'FYSTART(ANCHOR)': '2024-03-01',
      'ADDDAYS(EOMONTH(ANCHOR,-1), 1)': '2024-03-01',
    }))
      expect(periodDefault({ ...base, formula })).toEqual({ start: expected, end: expected });
    expect(
      periodDefault({
        ...base,
        unit: 'fiscalQuarter',
        firstMonth: 11,
        formula: 'EOMONTH(ANCHOR,-1)',
        offset: -1,
      }),
    ).toEqual({ start: '2023-11-01', end: '2024-01-31' });
  });
  it('rejects malformed expressions and out-of-calendar intermediates', async () => {
    const { periodDefault } = await import('./period');
    for (const formula of [
      'ANCHOR+1',
      'ANCHOR\n',
      'EDATE(ANCHOR,10000)',
      'TODAY()',
      'FYEND(ANCHOR,0)',
      'FYSTART('.repeat(9) + 'ANCHOR' + ')'.repeat(9),
      ' '.repeat(257) + 'ANCHOR',
      'ADDDAYS(ANCHOR,1.5)',
      'ADDDAYS(ANCHOR,-1)',
    ])
      expect(
        periodDefault({ unit: 'day', firstMonth: 3, anchor: '0001-01-01', formula }),
      ).toBeUndefined();
  });
});

it('aligns fiscal boundaries for all start months across a leap day', async () => {
  const { periodDefault } = await import('./period');
  for (let firstMonth = 1; firstMonth <= 12; firstMonth++) {
    const year = firstMonth <= 2 ? 2024 : 2023;
    const start = new Date(Date.UTC(year, firstMonth - 1, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(year + 1, firstMonth - 1, 0)).toISOString().slice(0, 10);
    const base = { firstMonth, anchor: '2024-03-31', unit: 'day' as const };
    expect(periodDefault({ ...base, formula: 'FYSTART(EDATE(ANCHOR, -1))' })).toEqual({
      start,
      end: start,
    });
    expect(periodDefault({ ...base, formula: 'FYEND(EDATE(ANCHOR, -1))' })).toEqual({
      start: end,
      end,
    });
    expect(periodDefault({ ...base, unit: 'fiscalYear', formula: 'EDATE(ANCHOR, -1)' })).toEqual({
      start,
      end,
    });
  }
});

describe('dependent parameter defaults', () => {
  const input: Parameter[] = [
    {
      ...common,
      id: 'period',
      kind: 'dateRange',
      period: {
        unit: 'fiscalYear',
        firstMonth: 3,
        anchor: '2025-03-31',
        formula: 'EDATE(ANCHOR,-1)',
      },
      defaultFrom: 'basis',
      readOnlyWhen: { source: 'basis', op: 'present' },
    },
    {
      ...common,
      id: 'note',
      kind: 'text',
      defaultFrom: 'name',
      readOnlyWhen: { source: 'name', op: 'eq', value: 'lock' },
    },
    { ...common, id: 'name', kind: 'text', default: 'draft' },
    { ...common, id: 'basis', kind: 'date' },
  ];
  const panel: ParameterPanel = { columns: 2, controls: [], rules: [] };
  const change = (state: ReturnType<typeof initialize>, source: string, value: string) =>
    dispatch(panel, input, state, { event: 'change', source, value });
  it('resolves forward references, retains manual overrides and replaces them when locked', () => {
    const start = initialize(panel, input);
    expect(start.values.note).toBe('draft');
    const manual = change(start, 'note', 'manual');
    const edited = change(manual, 'name', 'review');
    expect(edited.values.note).toBe('manual');
    const frozen = change(edited, 'name', 'lock');
    expect(frozen.values.note).toBe('lock');
    expect(change(frozen, 'note', 'forged').error).toBe('READ_ONLY');
    expect(change(frozen, 'name', 'draft').values.note).toBe('draft');
  });
  it('restores source values before dependent controls and ignores a saved override under lock', () => {
    const start = initialize(panel, input);
    const restored = restoreQuery(panel, input, start, {
      name: 'lock',
      note: 'forged',
      basis: '2024-03-31',
    });
    expect(restored.values.note).toBe('lock');
    expect(restored.values.period).toEqual({ start: '2023-03-01', end: '2024-02-29' });
    expect(change(restored, 'basis', '').values.period).toEqual({
      start: '2024-03-01',
      end: '2025-02-28',
    });
  });
  it('rejects mixed property and value cycles', () => {
    expect(
      initialize(panel, [
        { ...common, id: 'x', kind: 'text', defaultFrom: 'y' },
        { ...common, id: 'y', kind: 'text', visibleWhen: { source: 'x', op: 'empty' } },
      ]).error,
    ).toBe('CYCLE');
  });
});

describe('compound property conditions', () => {
  it('evaluates precise numeric boundaries and exact set membership', async () => {
    const { matchesInput, inputSources } = await import('./bindings');
    const rule: import('../report').InputCondition = {
      match: 'all',
      terms: [
        { source: 'amount', op: 'gt', value: '9007199254740992.01' },
        {
          match: 'any',
          terms: [
            { source: 'areas', op: 'contains', value: 'East' },
            { source: 'flag', op: 'eq', value: 'urgent' },
          ],
        },
      ],
    };
    expect(inputSources(rule)).toEqual(['amount', 'areas', 'flag']);
    expect(matchesInput(rule, { amount: '9007199254740992.010', areas: ['East'] })).toBe(false);
    expect(matchesInput(rule, { amount: '9007199254740992.011', areas: ['NorthEast'] })).toBe(
      false,
    );
    expect(
      matchesInput(rule, { amount: '9007199254740992.011', areas: ['NorthEast', 'East'] }),
    ).toBe(true);
    expect(matchesInput(rule, { amount: '9007199254740992.011', flag: 'urgent' })).toBe(true);
    expect(matchesInput(rule, { flag: 'urgent' })).toBe(false);
  });
  it('recomputes locks when a nested source changes and rejects cross-property cycles', () => {
    const params: Parameter[] = [
      {
        ...common,
        id: 'result',
        kind: 'text',
        default: 'auto',
        readOnlyWhen: {
          match: 'any',
          terms: [
            {
              match: 'all',
              terms: [
                { source: 'x', op: 'present' },
                { source: 'y', op: 'present' },
              ],
            },
          ],
        },
      },
      { ...common, id: 'x', kind: 'text', default: 'one' },
      { ...common, id: 'y', kind: 'text' },
    ];
    const panel: ParameterPanel = { columns: 2, controls: [], rules: [] };
    const edited = dispatch(panel, params, initialize(panel, params), {
      event: 'change',
      source: 'result',
      value: 'override',
    });
    expect(edited.values.result).toBe('override');
    const locked = dispatch(panel, params, edited, { event: 'change', source: 'y', value: 'two' });
    expect(locked.values.result).toBe('auto');
    params[2].visibleWhen = { source: 'result', op: 'present' };
    expect(initialize(panel, params).error).toBe('CYCLE');
  });
});

describe('advanced parameter transactions', () => {
  const n = { ...common, kind: 'number' } as const;
  const params: Parameter[] = [
    {
      ...n,
      id: 'total',
      defaultFormula: 'ADD($tax,$net)',
      validWhen: { source: 'total', op: 'le', compareTo: 'cap' },
    },
    { ...n, id: 'tax', defaultFormula: 'ROUND(MUL($net,0.13),2)' },
    { ...n, id: 'net', defaultFormula: 'COALESCE($input,0)' },
    { ...n, id: 'input' },
    { ...n, id: 'cap', default: '100' },
    { ...n, id: 'independent', defaultFormula: 'ADD($cap,1)' },
  ];
  const panel = config();
  it('evaluates a diamond once, ignores unrelated branches and validates the final values', async () => {
    const { invalidRule } = await import('./bindings');
    const current = dispatch(panel, params, initialize(panel, params), {
      event: 'change',
      source: 'input',
      value: '100.5',
    });
    expect(current.recalculated).toEqual(['net', 'tax', 'total']);
    expect(current.values.total).toBe('113.57');
    expect(invalidRule(params[0], current.values)).toBe(true);
    const next = dispatch(panel, params, current, { event: 'change', source: 'cap', value: '125' });
    expect(next.recalculated).toEqual(['independent']);
    expect(invalidRule(params[0], next.values)).toBe(false);
  });
  it('checks all formula references, short circuits and rolls back arithmetic failures', () => {
    const inputs: Parameter[] = [
      { ...n, id: 'base', default: '2' },
      { ...n, id: 'rate', defaultFormula: 'IFGT($base,0,DIV(1,$base),DIV(1,0))' },
    ];
    const old = initialize(panel, inputs);
    expect(old.values.rate).toBe('0.5');
    const next = dispatch(panel, inputs, old, { event: 'change', source: 'base', value: '0' });
    expect(next.error).toBe('PARAMETER_FORMULA');
    expect(next.values).toEqual(old.values);
    expect(initialize(panel, [{ ...n, id: 'x', defaultFormula: 'IFGT(2,1,0,$x)' }]).error).toBe(
      'CYCLE',
    );
    expect(initialize(panel, [{ ...n, id: 'x', defaultFormula: 'ADD(1,2) trailing' }]).error).toBe(
      'PARAMETER_FORMULA',
    );
  });
  it('applies nested negation and clears manual overrides', () => {
    const inputs: Parameter[] = [
      { ...n, id: 'x', default: '2' },
      {
        ...n,
        id: 'y',
        defaultFormula: 'ADD($x,2)',
        clearWhen: {
          match: 'none',
          terms: [
            {
              match: 'any',
              terms: [{ match: 'all', terms: [{ source: 'x', op: 'gt', value: '0' }] }],
            },
          ],
        },
      },
    ];
    const old = initialize(panel, inputs);
    const edited = dispatch(panel, inputs, old, { event: 'change', source: 'y', value: '9' });
    const next = dispatch(panel, inputs, edited, { event: 'change', source: 'x', value: '0' });
    expect(next.values.y).toBe('');
    expect(next.overrides?.y).toBeUndefined();
    expect(dispatch(panel, inputs, next, { event: 'change', source: 'y', value: '33' }).error).toBe(
      'READ_ONLY',
    );
    expect(
      dispatch(panel, inputs, next, { event: 'change', source: 'x', value: '5' }).values.y,
    ).toBe('7');
  });
  it('absorbs the extra retail week into P12 and crosses fiscal years', async () => {
    const { periodRange, periodName } = await import('./period');
    const spec = { unit: 'fiscal445', firstMonth: 1 } as const;
    expect(periodRange('2023-12-31', spec.unit)).toEqual({
      start: '2023-11-20',
      end: '2023-12-31',
    });
    expect(periodRange('2024-01-05', spec.unit, 1, -1)).toEqual({
      start: '2023-11-20',
      end: '2023-12-31',
    });
    expect(periodName(spec, '2023-11-20')).toBe('FY2023 P12');
  });
});
it('stops only the matched signal and publishes the final queued value once', () => {
  const rule: PanelRule = {
    event: 'pick',
    source: 'sales',
    conditions: [],
    actions: [{ kind: 'refresh' }],
  };
  const panel = config(
    { ...rule, enabled: false },
    {
      ...rule,
      stopOnMatch: true,
      actions: [
        { kind: 'set', parameter: 'price', value: { fromKind: 'literal', text: '10' } },
        { kind: 'set', parameter: 'price', value: { fromKind: 'literal', text: '20' } },
        { kind: 'refresh' },
      ],
    },
    rule,
    {
      event: 'change',
      source: 'price',
      conditions: [],
      actions: [
        { kind: 'set', parameter: 'area', value: { fromKind: 'event' } },
        { kind: 'refresh' },
      ],
    },
  );
  const next = dispatch(panel, parameters, initialize(panel, parameters), {
    event: 'pick',
    source: 'sales',
    value: 'a',
  });
  expect(next).toMatchObject({ refresh: 1, trace: [2, 4], values: { area: '20', price: '20' } });
  expect(next.steps?.map((s) => s.status)).toEqual([
    'disabled',
    'executed',
    'executed',
    'executed',
    'stopped',
    'executed',
    'executed',
  ]);
});
it('detects feedback through lookup edges, skips disabled writes and rejects mixed default cycles', async () => {
  const { feedbackRules } = await import('./EventFlow');
  const panel = config({
    event: 'change',
    source: 'child',
    conditions: [],
    actions: [{ kind: 'clear', parameter: 'area' }],
  });
  const child: Parameter = { ...common, kind: 'text', id: 'child' };
  const list = [child, parameters[0]];
  panel.controls = [
    {
      parameter: 'child',
      widget: 'lookup',
      span: 1,
      lookup: {
        dataset: 'main',
        labelField: 'name',
        valueField: 'id',
        dependsOn: 'area',
        filterField: 'region',
      },
    },
  ];
  expect(feedbackRules(panel, list)).toEqual(new Set([0]));
  panel.rules[0].enabled = false;
  expect(feedbackRules(panel, list).size).toBe(0);
  expect(
    restoreQuery(panel, list, initialize(panel, list), { child: 'city', area: 'West' }).values
      .child,
  ).toBe('city');
  expect(
    initialize(panel, [child, { ...common, id: 'area', kind: 'text', defaultFrom: 'child' }]).error,
  ).toBe('CYCLE');
});

it('projects dashboard keys into global parameters without using the brush count', () => {
  const panel = config();
  panel.dashboard = { group: 'sales', field: 'name', pid: 'board', parameter: 'area' };
  const signal = (...keys: string[]) => ({
    event: 'dashboard' as const,
    value: String(keys.length),
    region: { group: 'sales', keys },
  });
  const both = dispatch(panel, parameters, initialize(panel, parameters), signal('East', 'West'));
  expect(both.values.area).toBe('');
  expect(both.region?.keys).toEqual(['East', 'West']);
  const one = dispatch(panel, parameters, both, signal('West'));
  expect(one.values.area).toBe('West');
  const reverse = dispatch(panel, parameters, one, {
    event: 'change',
    source: 'area',
    value: 'East',
  });
  expect(reverse.region).toBeUndefined();
  expect(reverse.values.area).toBe('East');
  expect(dispatch(panel, parameters, one, signal()).values.area).toBe('');
  const many: Parameter[] = [{ ...common, id: 'area', kind: 'text', multiple: true }];
  expect(
    dispatch(panel, many, initialize(panel, many), signal('East', 'West')).values.area,
  ).toEqual(['East', 'West']);
});
