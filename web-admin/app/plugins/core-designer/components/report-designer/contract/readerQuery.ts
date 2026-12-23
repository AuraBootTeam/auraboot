import { invalidRule, required } from './panel/bindings';
import type { Values } from './panel/engine';
import type { Parameter } from './report';

export function readerQuery(parameters: Parameter[], input: Values, panelInvalid?: boolean) {
  const values: Values = {};
  for (const p of parameters) values[p.id] = input[p.id] ?? p.default ?? '';
  if (parameters.some((p) => p.input === 'route' && required(p, values) && !values[p.id]))
    return 'route';
  if (panelInvalid !== undefined) return panelInvalid ? 'missing' : 'ready';
  for (const p of parameters) {
    const v = values[p.id];
    if (invalidRule(p, values)) return 'missing';
    if (typeof v === 'object' && !Array.isArray(v)) {
      if (!v.start || !v.end || v.start > v.end) return 'missing';
    } else if (required(p, values) && !(typeof v === 'string' ? v.trim() : v).length)
      return 'missing';
  }
  return 'ready';
}
