import type { ReportDocument } from './report';
import { request } from '../services/reportDesignerService';
import { type Evidence, gridEvidence } from './guidance';

export function pairedTrial(
  before: ReportDocument,
  after: ReportDocument,
  code: string,
  params?: string,
) {
  const trial = (dsl: ReportDocument) => ({ dsl, code, parameters: JSON.parse(params || '{}') });
  return request<[Evidence, Evidence]>('/api/report-definitions/paired-trial', {
    method: 'POST',
    body: JSON.stringify({ before: trial(before), after: trial(after) }),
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
export async function reconcile(block: ReportDocument, grid: ReportDocument, dimension: string) {
  const code = 'trial_' + crypto.randomUUID().replaceAll('-', '');
  const trial = (dsl: ReportDocument) => ({ dsl, code, parameters: {} });
  const {
    results: [a, b],
    control,
  } = await request<{
    results: [Evidence, Evidence];
    control: {
      groups: number;
      expected: string;
      negative: number;
      missing: number;
      method: string;
    };
  }>('/api/report-definitions/template-proof', {
    method: 'POST',
    body: JSON.stringify({ trials: { before: trial(block), after: trial(grid) }, dimension }),
  });
  if (!a.groups.length || !a.totals.entries || a.totals.indicator == null) throw Error('NO_DATA');
  for (const measure of ['indicator', 'entries']) {
    const g = gridEvidence(b, { doc: grid, measure });
    const diff = compareResults(a, g, false);
    if (diff.some((d) => JSON.parse(d.key)[1] === measure && d.before !== d.after))
      throw Error('MISMATCH');
  }
  return { control, rows: a.totals.entries, total: a.totals.indicator, groups: a.groups.length };
}
