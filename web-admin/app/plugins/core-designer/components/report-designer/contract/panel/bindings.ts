import type { InputCondition, Parameter } from '../report';
import type { Values } from './engine';
import { periodDefault } from './period';

export const predicates = ['visibleWhen', 'requiredWhen', 'readOnlyWhen'] as const;
export function matchesInput(rule: InputCondition | undefined, values: Values) {
  if (!rule) return false;
  const value = values[rule.source];
  const empty = !value || (Array.isArray(value) && !value.length);
  if (rule.op === 'empty') return empty;
  if (rule.op === 'present') return !empty;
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
  return [p.defaultFrom, ...predicates.map((k) => p[k]?.source)].filter((v): v is string => !!v);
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
