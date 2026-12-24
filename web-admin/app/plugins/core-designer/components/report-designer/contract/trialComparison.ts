import type { ReportDocument } from './report';
import { request } from '../services/reportDesignerService';
import { type Evidence, gridEvidence } from './guidance';

export function trial(dsl: ReportDocument, code: string, params?: string) {
  return request<Evidence>('/api/report-definitions/trial', {
    method: 'POST',
    body: JSON.stringify({ dsl, code, parameters: JSON.parse(params || '{}') }),
  });
}

export function compareResults(a: Evidence, b: Evidence, instances = true) {
  function values(e: Evidence) {
    const out = new Map<string, string>();
    function add(key: unknown[], value: unknown) {
      const id = JSON.stringify(key);
      if (out.has(id)) throw Error('DUPLICATE');
      out.set(id, value === null ? '∅' : String(value));
    }
    for (const [k, v] of Object.entries(e.totals)) add(['Σ', k], v);
    for (const group of e.groups)
      for (const [k, v] of Object.entries(group.values)) add([group.key, k], v);
    if (instances) for (const c of e.instances ?? []) add([c.id, c.row, c.column ?? []], c.value);
    return out;
  }
  const left = values(a),
    right = values(b);
  return [...new Set([...left.keys(), ...right.keys()])].map((key) => ({
    key,
    before: left.get(key),
    after: right.get(key),
  }));
}
export async function reconcile(block: ReportDocument, grid: ReportDocument) {
  const code = 'trial_' + crypto.randomUUID().replaceAll('-', '');
  const [a, b] = await Promise.all([trial(block, code), trial(grid, code)]);
  if (!a.groups.length || !a.totals.entries || a.totals.indicator == null) throw Error('NO_DATA');
  for (const measure of ['indicator', 'entries']) {
    const g = gridEvidence(b, { doc: grid, measure });
    const diff = compareResults(a, g, false);
    if (diff.some((d) => JSON.parse(d.key)[1] === measure && d.before !== d.after))
      throw Error('MISMATCH');
  }
  return { rows: a.totals.entries, total: a.totals.indicator, groups: a.groups.length };
}
