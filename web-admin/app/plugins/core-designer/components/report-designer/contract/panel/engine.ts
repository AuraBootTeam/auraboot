import { periodRange } from './period';
import { initial, locked, ordered, matchesInput, dependencies } from './bindings';
import Decimal from 'decimal.js';
import type { PanelValue, ParameterPanel, Parameter, PanelCondition, PanelRule } from '../report';
export type Value = string[] | string | { start: string; end: string };
export type Values = Record<string, Value>;
type Region = { group: string; keys: string[] };
export type Step = {
  event: Signal['event'];
  source?: string;
  rule: number;
  action?: number;
  kind?: PanelRule['actions'][number]['kind'];
  target?: string;
  before?: Value | boolean;
  after?: Value | boolean;
  status: 'skipped' | 'disabled' | 'executed' | 'failed' | 'stopped';
  checks?: boolean[];
};
export type State = {
  steps?: Step[];
  recalculated?: string[];
  region?: Region;
  external?: number;
  values: Values;
  overrides?: Record<string, boolean>;
  hidden: Record<string, boolean>;
  disabled: Record<string, boolean>;
  refresh: number;
  trace: number[];
  diagnostics?: { index: number; matched: boolean; actions: number }[];
  error?: string;
};
export type Signal = {
  event: PanelRule['event'];
  region?: Region;
  source?: string;
  value?: Value;
  index?: number;
};
const D = Decimal.clone({ precision: 38 });
function numeric(s: string) {
  if (!/^-?\d{1,38}(?:\.\d{1,18})?$/.test(s)) throw Error('NUMBER');
  return new D(s);
}
function expression(x: PanelValue, values: Values, event: Value): Value {
  const v =
    x.fromKind === 'event'
      ? event
      : x.fromKind === 'parameter'
        ? (values[x.parameter!] ?? '')
        : (x.text ?? '');
  if (Array.isArray(v)) {
    if (x.transform && x.transform !== 'identity') throw Error('TYPE');
    return v;
  }
  if (x.transform === 'start' || x.transform === 'end')
    return typeof v === 'object' ? v[x.transform] : '';
  if (x.transform === 'year') return (typeof v === 'object' ? v.start : v).slice(0, 4);
  if (!x.transform || x.transform === 'identity') return v;
  if (typeof v !== 'string') throw Error('TYPE');
  switch (x.transform) {
    case 'upper':
      return v.toUpperCase();
    case 'lower':
      return v.toLowerCase();
    case 'trim':
      return v.trim();
    case 'multiply':
      return numeric(v)
        .mul(numeric(x.operand ?? ''))
        .toFixed();
    case 'add':
      return numeric(v)
        .add(numeric(x.operand ?? ''))
        .toFixed();
  }
}
function matches(c: PanelCondition, values: Values, v: Value) {
  const a = expression(c.left, values, v);
  const empty = Array.isArray(a) ? a.length === 0 : typeof a === 'string' ? !a : !a.start || !a.end;
  if (c.op === 'empty' || c.op === 'filled') return c.op === 'empty' ? empty : !empty;
  const b = expression(c.right, values, v);
  if (c.op === 'eq' || c.op === 'ne') return same(a, b) === (c.op === 'eq');
  if (typeof a !== 'string' || typeof b !== 'string') throw Error('TYPE');
  if (c.op === 'contains') return a.includes(b);
  if (!a || !b) return false;
  const cmp =
    /^\d{4}-\d\d-\d\d$/.test(a) && /^\d{4}-\d\d-\d\d$/.test(b)
      ? a.localeCompare(b)
      : numeric(a).cmp(numeric(b));
  return c.op === 'gt' ? cmp > 0 : c.op === 'lt' ? cmp < 0 : c.op === 'ge' ? cmp >= 0 : cmp <= 0;
}
function same(a: Value | undefined, b: Value) {
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])
    );
  return typeof a === 'object' && typeof b === 'object'
    ? a.start === b.start && a.end === b.end
    : a === b;
}
function date(v: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(v);
}
function valid(p: Parameter, v: Value) {
  if (v === '') return true;
  if (p.kind === 'text' && p.multiple)
    return (
      Array.isArray(v) &&
      v.length <= 100 &&
      v.every((s) => typeof s === 'string' && s.trim() && s.length <= 512)
    );
  if (Array.isArray(v)) return false;
  if (p.kind === 'dateRange')
    return (
      typeof v === 'object' &&
      (!v.start || date(v.start)) &&
      (!v.end || date(v.end)) &&
      (!v.start || !v.end || v.start <= v.end)
    );
  if (typeof v !== 'string' || v.length > 2000) return false;
  if (p.kind === 'number') return /^-?\d{1,38}(?:\.\d{1,18})?$/.test(v);
  if (p.kind === 'date') return date(v);
  return p.kind !== 'select' || p.options.some((o) => o.value === v);
}
// One external signal = one transaction. Cascades share a budget and commit atomically.
export function dispatch(
  panel: ParameterPanel,
  params: Parameter[],
  old: State,
  signal: Signal,
): State {
  const next: State = {
    values: { ...old.values },
    overrides: { ...old.overrides },
    hidden: { ...old.hidden },
    disabled: { ...old.disabled },
    refresh: old.refresh,
    external: signal.event === 'dashboard' ? (old.external ?? 0) + 1 : old.external,
    region: signal.region,
    trace: [],
    diagnostics: [],
  };
  const input = new Map(params.filter((p) => p.input === 'user').map((p) => [p.id, p]));
  const queue: Signal[] = [];
  let budget = 256,
    refresh = false;
  let order: Parameter[] = [];
  next.recalculated = [];
  const steps: Step[] = [];
  const parents = new Map(panel.controls.map((c) => [c.parameter, c.lookup?.dependsOn]));
  function write(key: string, value: Value, derived = false) {
    const changed = new Set<string>();
    const before = { ...next.values };
    function assign(key: string, value: Value, derived = false) {
      const p = input.get(key);
      if (!p || !valid(p, value)) throw Error('TYPE');
      if (same(next.values[key], value)) return;
      if (!derived && locked(p, next.values)) throw Error('READ_ONLY');
      if (!derived && (p.defaultFrom || p.clearWhen || (p.kind === 'number' && p.defaultFormula)))
        next.overrides![key] = true;
      if (p.kind === 'dateRange' && p.period && value !== '') {
        if (typeof value !== 'object' || Array.isArray(value) || !value.start)
          throw Error('PERIOD');
        const interval = periodRange(value.start, p.period.unit, p.period.firstMonth);
        if (interval.start !== value.start || interval.end !== value.end) throw Error('PERIOD');
      }
      next.values[key] = value;
      changed.add(key);
      // Downstream listeners observe the committed value for each source.
      const pending = queue.find((e) => e.event === 'change' && e.source === key);
      if (pending) pending.value = value;
      else queue.push({ event: 'change', source: key, value });
    }
    assign(key, value, derived);
    const invalidated = new Set<string>();
    for (const child of order) {
      const parent = parents.get(child.id);
      if (parent && (changed.has(parent) || invalidated.has(parent))) {
        invalidated.add(child.id);
        delete next.overrides![child.id];
        if (next.values[child.id] !== undefined) assign(child.id, '', true);
        continue;
      }
      if (!dependencies(child).some((id) => changed.has(id))) continue;
      next.recalculated!.push(child.id);
      const fixed = locked(child, next.values);
      if (fixed) delete next.overrides![child.id];
      if (
        fixed ||
        (!next.overrides![child.id] &&
          (child.defaultFrom ||
            matchesInput(child.clearWhen, before) ||
            (child.kind === 'number' && child.defaultFormula)))
      ) {
        const v = initial(child, next.values) ?? '';
        if (next.values[child.id] !== undefined || v !== '') assign(child.id, v, true);
      }
    }
  }
  try {
    order = ordered(params, panel);
    if (signal.event === 'change') write(signal.source!, signal.value ?? '');
    else {
      queue.push(signal);
      if (signal.event === 'dashboard' && panel.dashboard) {
        const { parameter, group } = panel.dashboard;
        const p = input.get(parameter);
        if (!signal.region) write(parameter, signal.value ?? '');
        else if (signal.region.group === group && p) {
          // A brush carries its size as the event value. Only bind actual keys.
          const keys = signal.region.keys;
          const selected =
            p.kind === 'text' && p.multiple
              ? keys
              : keys.length === 1 && valid(p, keys[0])
                ? keys[0]
                : '';
          write(parameter, selected);
        }
      }
    }
    const seen = new Set<string>();
    while (queue.length) {
      const event = queue.shift()!,
        v = event.value ?? '';
      const key = JSON.stringify([event.event, event.source, v, next.values]);
      if (seen.has(key) || --budget < 0) throw Error('CYCLE');
      seen.add(key);
      let stopped = false;
      panel.rules.forEach((rule, index) => {
        if (
          rule.event !== event.event ||
          (['change', 'pick', 'brush', 'drill'].includes(rule.event) &&
            rule.source !== event.source) ||
          (rule.event === 'click' && event.index !== index)
        )
          return;
        const frame = { event: event.event, source: event.source, rule: index + 1 };
        if (rule.enabled === false || stopped) {
          steps.push({ ...frame, status: stopped ? 'stopped' : 'disabled' });
          return;
        }
        const checks: boolean[] = [];
        const pass = (c: PanelCondition) => {
          try {
            const ok = matches(c, next.values, v);
            checks.push(ok);
            return ok;
          } catch (e) {
            steps.push({ ...frame, checks, status: 'failed' });
            throw e;
          }
        };
        if (
          rule.conditions.length &&
          !(rule.match === 'any' ? rule.conditions.some(pass) : rule.conditions.every(pass))
        ) {
          steps.push({ ...frame, checks, status: 'skipped' });
          next.diagnostics!.push({ index: index + 1, matched: false, actions: 0 });
          return;
        }
        next.diagnostics!.push({ index: index + 1, matched: true, actions: rule.actions.length });
        next.trace.push(index + 1);
        stopped = !!rule.stopOnMatch;
        for (const [position, action] of rule.actions.entries()) {
          const snapshot = () =>
            action.kind === 'refresh'
              ? refresh
              : action.kind === 'hide' || action.kind === 'show'
                ? !!next.hidden[action.parameter!]
                : action.kind === 'disable' || action.kind === 'enable'
                  ? !!next.disabled[action.parameter!]
                  : next.values[action.parameter!];
          const step: Step = {
            ...frame,
            action: position + 1,
            checks,
            kind: action.kind,
            target: action.parameter,
            before: snapshot(),
            status: 'failed',
          };
          steps.push(step);
          if (--budget < 0) throw Error('CYCLE');
          const id = action.parameter!;
          if (action.kind !== 'refresh' && !input.has(id)) throw Error('TARGET');
          switch (action.kind) {
            case 'set':
              write(id, expression(action.value!, next.values, v));
              break;
            case 'clear':
              write(id, '');
              break;
            case 'reset':
              delete next.overrides![id];
              write(id, initial(input.get(id)!, next.values) ?? '', true);
              break;
            case 'hide':
            case 'show':
              next.hidden[id] = action.kind === 'hide';
              break;
            case 'enable':
            case 'disable':
              next.disabled[id] = action.kind === 'disable';
              break;
            case 'refresh':
              refresh = true;
              break;
          }
          step.after = snapshot();
          step.status = 'executed';
        }
      });
    }
    next.steps = steps;
    if (refresh) next.refresh++;
    return next;
  } catch (e) {
    return {
      ...old,
      error: e instanceof Error ? e.message : 'TYPE',
      trace: [],
      diagnostics: next.diagnostics,
      steps,
    };
  }
}
export function initialize(panel: ParameterPanel, params: Parameter[]): State {
  const values: Values = {},
    hidden: Record<string, boolean> = {},
    disabled: Record<string, boolean> = {};
  try {
    for (const p of ordered(params, panel)) {
      const v = initial(p, values);
      if (v !== undefined) {
        if (!valid(p, v)) throw Error('TYPE');
        values[p.id] = v;
      }
    }
  } catch (e) {
    return {
      values: {},
      hidden,
      disabled,
      trace: [],
      refresh: 0,
      error: e instanceof Error ? e.message : 'TYPE',
    };
  }
  for (const c of panel.controls) {
    hidden[c.parameter] = !!c.hidden;
    disabled[c.parameter] = !!c.disabled;
  }
  return dispatch(
    panel,
    params,
    { values, hidden, disabled, trace: [], refresh: 0 },
    { event: 'load' },
  );
}
export function submitValues(values: Values, panel?: ParameterPanel) {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, v]) => panel || v !== '')
      .map(([k, v]) => [k, v === '' ? null : v]),
  );
}

export function restoreQuery(
  panel: ParameterPanel,
  params: Parameter[],
  old: State,
  saved: Values,
): State {
  let draft = initialize(panel, params);
  const diagnostics: NonNullable<State['diagnostics']> = [];
  const trace: number[] = [];
  const steps: Step[] = [];
  if (draft.error) return draft;
  for (const p of ordered(params, panel)) {
    if (
      locked(p, draft.values) ||
      (p.visibleWhen && !matchesInput(p.visibleWhen, draft.values)) ||
      draft.disabled[p.id] ||
      draft.hidden[p.id] ||
      !Object.hasOwn(saved, p.id)
    )
      continue;
    const value = saved[p.id];
    if (
      typeof value !== 'string' &&
      !Array.isArray(value) &&
      (!value || typeof value.start !== 'string' || typeof value.end !== 'string')
    )
      return { ...old, error: 'TYPE' };
    draft = dispatch(panel, params, draft, { event: 'change', source: p.id, value });
    if (draft.error) return { ...old, error: draft.error };
    diagnostics.push(...(draft.diagnostics ?? []));
    trace.push(...draft.trace);
    steps.push(...(draft.steps ?? []));
  }
  return {
    ...draft,
    trace,
    steps,
    diagnostics,
    external: (old.external ?? 0) + 1,
    refresh: old.refresh + 1,
  };
}
