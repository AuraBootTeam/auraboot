import { request } from '../../services/reportDesignerService';
import { locked, matchesInput, ordered, invalidRule, required } from './bindings';
import type { Parameter, ParameterPanel } from '../report';
import type { State, Values, Value } from './engine';
import type { Publication } from './OptionPicker';

export type Entry = { name: string; values: Values; pinned: boolean };
export type Plans = { version: number; items: Entry[] };
export function capture(params: Parameter[], state: State) {
  const values: Values = {};
  for (const p of params) {
    if (
      p.input !== 'user' ||
      locked(p, state.values) ||
      state.disabled[p.id] ||
      state.hidden[p.id] ||
      (p.visibleWhen && !matchesInput(p.visibleWhen, state.values))
    )
      continue;
    if (!state.overrides?.[p.id] && (p.defaultFrom || (p.kind === 'number' && p.defaultFormula)))
      continue;
    values[p.id] = state.values[p.id] ?? '';
  }
  return values;
}
const keys = (v?: Value) => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []);
type Choice = { label: string; value: string };
export async function checkSelections(
  report: Publication,
  panel: ParameterPanel,
  params: Parameter[],
  state: State,
  signal: AbortSignal,
) {
  if (state.error) throw Error('STALE');
  let budget = 128;
  for (const p of ordered(params, panel)) {
    const raw = state.values[p.id];
    if (
      invalidRule(p, state.values) ||
      (required(p, state.values) && (!raw || (Array.isArray(raw) && !raw.length)))
    )
      throw Error('STALE');
    const c = panel.controls.find((x) => x.parameter === p.id);
    const selected = keys(raw);
    if (!c || !selected.length) continue;
    if (c.widget === 'department' || c.widget === 'organization') {
      const { resolved } = await request<{ resolved: Choice[] }>('/api/org/departments/options', {
        method: 'POST',
        signal,
        body: JSON.stringify({
          selected,
          search: '',
          page: 0,
          includeRoots: c.widget === 'organization',
        }),
      });
      if (selected.some((v) => !resolved.some((x) => x.value === v))) throw Error('STALE');
    }
    if (c.widget !== 'lookup' || !c.lookup) continue;
    const parents = c.lookup.dependsOn ? keys(state.values[c.lookup.dependsOn]) : [];
    if (c.lookup.dependsOn && !parents.length) throw Error('STALE');
    // Resolve using the same authenticated option endpoint and cursor bounds as the picker.
    const remaining = new Set(selected);
    for (const value of remaining) {
      let after: Choice | undefined;
      for (let page = 0; remaining.has(value); page++) {
        if (--budget < 0) throw Error('BUDGET');
        const result: { rows: Choice[]; more: boolean } = await request(
          '/api/report-library/options',
          {
            method: 'POST',
            signal,
            body: JSON.stringify({
              report,
              query: { parameter: p.id, parents, search: value.slice(0, 100), page, after },
            }),
          },
        );
        for (const row of result.rows) remaining.delete(row.value);
        const last = result.rows.at(-1);
        if (!remaining.has(value)) break;
        if (!result.more || !last) throw Error('STALE');
        after = { value: last.value, label: last.label };
      }
    }
  }
}
