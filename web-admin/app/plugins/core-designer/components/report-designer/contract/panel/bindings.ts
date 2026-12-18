import Decimal from 'decimal.js';
import type { InputCondition, Parameter } from '../report';
import type { Values } from './engine';
import { periodDefault } from './period';

export const predicates = ['visibleWhen', 'requiredWhen', 'readOnlyWhen'] as const;
export function inputSources(rule?: InputCondition): string[] {
  if (!rule) return [];
  return 'terms' in rule ? rule.terms.flatMap(inputSources) : [rule.source];
}
export function matchesInput(rule: InputCondition | undefined, values: Values): boolean {
  if (!rule) return false;
  if ('terms' in rule) {
    const test = (r: InputCondition) => matchesInput(r, values);
    return rule.match === 'all' ? rule.terms.every(test) : rule.terms.some(test);
  }
  const value = values[rule.source];
  const empty = !value || (Array.isArray(value) && !value.length);
  if (rule.op === 'empty') return empty;
  if (rule.op === 'present') return !empty;
  if (rule.op === 'contains')
    return Array.isArray(value) && !!rule.value && value.includes(rule.value);
  if (rule.op !== 'eq' && rule.op !== 'ne') {
    const decimal = /^-?[0-9]{1,38}(?:[.][0-9]{1,18})?$/;
    if (
      typeof value !== 'string' ||
      !decimal.test(value) ||
      !rule.value ||
      !decimal.test(rule.value)
    )
      return false;
    const cmp = new Decimal(value).cmp(rule.value);
    return rule.op === 'gt'
      ? cmp > 0
      : rule.op === 'lt'
        ? cmp < 0
        : rule.op === 'ge'
          ? cmp >= 0
          : cmp <= 0;
  }
  const equal = (empty ? '' : value) === rule.value;
  return rule.op === 'eq' ? equal : !equal;
}
export const locked = (p: Parameter, values: Values) =>
  !!p.readOnly || matchesInput(p.readOnlyWhen, values);
export const required = (p: Parameter, values: Values) =>
  p.required || matchesInput(p.requiredWhen, values);

export function initial(p: Parameter, values: Values) {
  const from = p.defaultFrom ? values[p.defaultFrom] : undefined;
  if (p.kind === 'dateRange' && p.period) {
    return periodDefault(
      typeof from === 'string' && from ? { ...p.period, anchor: from } : p.period,
    );
  }
  return from || p.default;
}
export function dependencies(p: Parameter) {
  return [p.defaultFrom, ...predicates.flatMap((k) => inputSources(p[k]))].filter(
    (v): v is string => !!v,
  );
}
export function ordered(params: Parameter[]) {
  const inputs = new Map(params.filter((p) => p.input === 'user').map((p) => [p.id, p]));
  const visiting = new Set<string>(),
    done = new Set<string>(),
    result: Parameter[] = [];
  function visit(p: Parameter) {
    if (done.has(p.id)) return;
    if (visiting.size >= 64 || visiting.has(p.id)) throw Error('CYCLE');
    visiting.add(p.id);
    for (const key of dependencies(p)) {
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
