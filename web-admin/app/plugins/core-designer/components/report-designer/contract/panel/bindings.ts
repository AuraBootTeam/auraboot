import { parseDefault } from './defaultFormula';
import Decimal from 'decimal.js';
import type { InputCondition, Parameter, ParameterPanel } from '../report';
import type { Values } from './engine';
import { periodDefault } from './period';

export const predicates = [
  'visibleWhen',
  'requiredWhen',
  'readOnlyWhen',
  'disabledWhen',
  'clearWhen',
] as const;
export function inputSources(rule?: InputCondition): string[] {
  if (!rule) return [];
  return 'terms' in rule
    ? rule.terms.flatMap(inputSources)
    : rule.compareTo
      ? [rule.source, rule.compareTo]
      : [rule.source];
}
export function matchesInput(rule: InputCondition | undefined, values: Values): boolean {
  if (!rule) return false;
  if ('terms' in rule) {
    const test = (r: InputCondition) => matchesInput(r, values);
    return rule.match === 'all'
      ? rule.terms.every(test)
      : rule.match === 'none'
        ? !rule.terms.some(test)
        : rule.terms.some(test);
  }
  const value = values[rule.source];
  const empty = !value || (Array.isArray(value) && !value.length);
  const other = rule.compareTo ? values[rule.compareTo] : rule.value;
  if (rule.compareTo && (empty || !other || typeof other !== 'string')) return false;
  const rhs = typeof other === 'string' ? other : undefined;
  if (rule.op === 'empty') return empty;
  if (rule.op === 'present') return !empty;
  if (rule.op === 'contains') return Array.isArray(value) && !!rhs && value.includes(rhs);
  if (rule.op !== 'eq' && rule.op !== 'ne') {
    const decimal = /^-?[0-9]{1,38}(?:[.][0-9]{1,18})?$/;
    const date = rule.compareTo && typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value);
    if (
      typeof value !== 'string' ||
      !rhs ||
      (!date && (!decimal.test(value) || !decimal.test(rhs)))
    )
      return false;
    const cmp = date ? value.localeCompare(rhs) : new Decimal(value).cmp(rhs);
    return rule.op === 'gt'
      ? cmp > 0
      : rule.op === 'lt'
        ? cmp < 0
        : rule.op === 'ge'
          ? cmp >= 0
          : cmp <= 0;
  }
  const equal = (empty ? '' : value) === rhs;
  return rule.op === 'eq' ? equal : !equal;
}
export const locked = (p: Parameter, values: Values) =>
  !!p.readOnly ||
  matchesInput(p.disabledWhen, values) ||
  matchesInput(p.clearWhen, values) ||
  matchesInput(p.readOnlyWhen, values);
export const required = (p: Parameter, values: Values) =>
  !matchesInput(p.clearWhen, values) && (p.required || matchesInput(p.requiredWhen, values));

// Cache by immutable parameter identity, never by report id or user value.
const formulas = new WeakMap<
  Parameter,
  { text: string; parsed: ReturnType<typeof parseDefault> }
>();
function compile(p: Parameter, text: string) {
  const entry = formulas.get(p);
  if (entry?.text === text) return entry.parsed;
  const parsed = parseDefault(text);
  formulas.set(p, { text, parsed });
  return parsed;
}

export function initial(p: Parameter, values: Values) {
  if (matchesInput(p.clearWhen, values)) return '';
  if (p.kind === 'number' && p.defaultFormula !== undefined)
    return compile(p, p.defaultFormula).evaluate(values) ?? p.default;
  const from = p.defaultFrom ? values[p.defaultFrom] : undefined;
  if (p.kind === 'dateRange' && p.period) {
    return periodDefault(
      typeof from === 'string' && from ? { ...p.period, anchor: from } : p.period,
    );
  }
  return from || p.default;
}
export function formulaSources(p: Parameter) {
  if (p.kind !== 'number' || p.defaultFormula === undefined) return [];
  try {
    return compile(p, p.defaultFormula).refs;
  } catch {
    return [];
  }
}
export function invalidRule(p: Parameter, values: Values) {
  const v = values[p.id];
  return (
    !!p.validWhen &&
    !!v &&
    (!Array.isArray(v) || v.length > 0) &&
    !matchesInput(p.validWhen, values)
  );
}
export function dependencies(p: Parameter) {
  return [
    p.defaultFrom,
    ...formulaSources(p),
    ...predicates.flatMap((k) => inputSources(p[k])),
  ].filter((v): v is string => !!v);
}
export function ordered(params: Parameter[], panel?: ParameterPanel) {
  const parents = new Map(panel?.controls.map((c) => [c.parameter, c.lookup?.dependsOn] as const));

  const inputs = new Map(params.filter((p) => p.input === 'user').map((p) => [p.id, p]));
  const visiting = new Set<string>(),
    done = new Set<string>(),
    result: Parameter[] = [];
  function visit(p: Parameter) {
    if (done.has(p.id)) return;
    if (visiting.size >= 64 || visiting.has(p.id)) throw Error('CYCLE');
    visiting.add(p.id);
    if (p.kind === 'number' && p.defaultFormula !== undefined) {
      if (
        p.defaultFrom ||
        compile(p, p.defaultFormula).refs.some((k) => inputs.get(k)?.kind !== 'number')
      )
        throw Error('SOURCE');
    }
    if (inputSources(p.validWhen).some((key) => !inputs.has(key))) throw Error('SOURCE');
    for (const key of [...dependencies(p), parents.get(p.id)]) {
      if (key === undefined) continue;
      const source = inputs.get(key);
      if (!source) throw Error('SOURCE');
      visit(source);
    }
    visiting.delete(p.id);
    done.add(p.id);
    result.push(p);
  }
  inputs.forEach(visit);
  return result;
}
