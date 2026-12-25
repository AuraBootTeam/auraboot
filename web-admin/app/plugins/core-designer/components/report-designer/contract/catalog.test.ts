import { gridEvidence, explain, propose, matchFields } from './guidance';
import { upgradeCandidate } from './UpgradeBinding';
import { controlTotal, missingBindings, industries, template } from './industry';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020';
import { it, expect, describe } from 'vitest';
import {
  joinOptions,
  arrange,
  connect,
  allowed,
  compatible,
  shared,
  attach,
  current,
  ready,
  reportFrom,
  type Inspection,
  type Revision,
} from './catalog';
import type { Dataset, Measure } from './report';
const validate = new Ajv({ strict: true }).compile(
  JSON.parse(readFileSync('../platform/src/main/resources/report/v2.1/report.schema.json', 'utf8')),
);
const master: Dataset = {
  id: 'customers',
  source: { kind: 'model', modelCode: 'crm_customer' },
  grain: ['code'],
  fields: [{ id: 'code', label: 'Customer', type: 'string', nullable: false }],
  filters: [],
  orderBy: [],
};
const detail: Dataset = {
  id: 'orders',
  source: { kind: 'model', modelCode: 'order' },
  grain: ['owner', 'line'],
  fields: [
    { id: 'owner', label: 'Customer', type: 'string', nullable: false },
    { id: 'line', label: 'Line', type: 'integer', nullable: false },
    { id: 'value', label: 'Amount', type: 'decimal', nullable: true },
  ],
  filters: [],
  orderBy: [],
};
const sum: Measure = {
  id: 'sales',
  kind: 'aggregate',
  dataset: 'orders',
  field: 'value',
  op: 'sum',
  format: { kind: 'number' },
  label: 'Sales',
};
const base = attach(undefined, master, [], 'Reconciliation');
const release: Revision = {
  title: 'Monthly',
  code: 'month',
  revision: 4,
  action: 'PUBLISH',
  author: 1,
  created: '2026-12-17',
};
const output: Inspection = {
  count: 1,
  fields: [...master.fields, { id: 'sales', label: 'Sales', type: 'decimal', nullable: true }],
  grain: master.grain,
  quality: [],
  issues: [],
  sample: [{ code: 'A', sales: 40 }],
};
describe('Shared report datasets', () => {
  it('requires compatible explicit keys and a detail metric', () => {
    const recipe = attach(base, detail, [sum], 'Reconciliation');
    expect(base.document.datasets).toHaveLength(1);
    expect(ready(recipe)).toBe(false);
    recipe.joins[0].keys[0].detail = 'line';
    expect(ready(recipe)).toBe(false);
    recipe.joins[0].keys[0].detail = 'owner';
    expect(ready(recipe)).toBe(true);
    recipe.document.measures = [];
    expect(ready(recipe)).toBe(false);
  });
  it('rejects reused keys even when types match', () => {
    const recipe = attach(base, detail, [sum], 'Reconciliation');
    recipe.joins[0].keys = Array.from({ length: 2 }, () => ({ master: 'code', detail: 'owner' }));
    expect(ready(recipe)).toBe(false);
  });
  it('keeps drafts separate and stops at withdrawal', () => {
    const draft = { ...release, revision: 5, action: 'DRAFT' as const };
    expect(current([draft, release])).toEqual(release);
    expect(current([draft, { ...release, action: 'WITHDRAW' }, release])).toBeUndefined();
    const restored = { ...release, revision: 7, action: 'ROLLBACK' as const, restoredFrom: 4 };
    expect(current([restored, release])).toBe(restored);
  });
  for (const grid of [true, false])
    it('generates a pinned ' + (grid ? 'grid' : 'block') + ' without preview data', () => {
      const doc = reportFrom(release, output, grid);
      expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
      expect(doc.datasets[0].source).toEqual({ kind: 'shared', code: 'month', version: 4 });
      expect(doc.layout.kind).toBe(grid ? 'cellGrid' : 'block');
      if (doc.layout.kind === 'block') {
        const table = doc.layout.blocks.find((b) => b.kind === 'table');
        expect(table?.columns.find((c) => c.field === 'sales')?.format).toEqual({
          kind: 'number',
          scale: 2,
        });
      }
      expect(JSON.stringify(doc)).not.toContain('"sales":40');
      expect(
        validate({
          ...doc,
          datasets: [{ ...doc.datasets[0], source: { kind: 'shared', code: 'month', version: 0 } }],
        }),
      ).toBe(false);
    });
});

it('upgrades by identity and blocks incompatible grain, type and quality', () => {
  const ds = shared(release, output);
  expect(
    compatible(ds, { ...output, fields: output.fields.map((f) => ({ ...f, label: 'Renamed' })) }),
  ).toBe(true);
  expect(compatible(ds, { ...output, grain: ['other'] })).toBe(false);
  expect(compatible(ds, { ...output, fields: output.fields.slice(0, 1) })).toBe(false);
  expect(compatible(ds, { ...output, issues: ['MASTER_DUPLICATE'] })).toBe(false);
});

describe('Graph mapping', () => {
  const orders = attach(base, detail, [sum], 'R');
  const linked = connect(orders, 'customers', 'orders', 'code', 'owner')!;
  const lines = attach(
    linked,
    { ...detail, id: 'lines' },
    [{ ...sum, id: 'paid', dataset: 'lines' }],
    'R',
  );
  const nested = connect(lines, 'orders', 'lines', 'line', 'line')!;
  it('scopes allocation weights to a numeric field on the current parent', () => {
    const weighted = structuredClone(nested);
    const edge = weighted.joins[1];
    edge.weightField = 'owner';
    expect(ready(weighted)).toBe(false);
    edge.weightField = 'value';
    expect(ready(weighted)).toBe(true);
    edge.splitEqually = true;
    expect(ready(weighted)).toBe(false);
    edge.splitEqually = false;
    edge.unique = true;
    expect(ready(weighted)).toBe(false);
    edge.unique = false;
    expect(connect(weighted, 'orders', 'lines', 'line', 'line')!.joins[1].weightField).toBe(
      'value',
    );
    expect(
      connect(weighted, 'customers', 'lines', 'code', 'owner')!.joins[1].weightField,
    ).toBeUndefined();
    expect(edge.weightField).toBe('value');
  });
  it('matches the parent field, even when the root has no such column', () => {
    expect(ready(nested)).toBe(true);
    expect(nested.joins[1].parent).toBe('orders');
    expect(arrange(nested).lines.x).toBeGreaterThan(arrange(nested).orders.x);
    expect(lines.joins[1].parent).toBe('customers');
  });
  it('rejects cycles, nullable fields, type mismatches and root inputs', () => {
    expect(allowed(nested, 'lines', 'orders')).toBe(false);
    expect(connect(nested, 'orders', 'lines', 'value', 'value')).toBeUndefined();
    expect(connect(nested, 'orders', 'lines', 'owner', 'line')).toBeUndefined();
    expect(connect(nested, 'orders', 'customers', 'owner', 'code')).toBeUndefined();
  });
  it('extends and replaces compound keys without duplicating pairs', () => {
    const twice = connect(nested, 'orders', 'lines', 'owner', 'owner')!;
    expect(twice.joins[1].keys).toHaveLength(2);
    expect(connect(twice, 'orders', 'lines', 'owner', 'owner')!.joins[1].keys).toHaveLength(2);
    expect(connect(twice, 'customers', 'lines', 'code', 'owner')!.joins[1].keys).toHaveLength(1);
  });
});

describe('industry bindings', () => {
  for (const industry of industries)
    it(industry[0] + ' binds only to published fields without storing samples', () => {
      const doc = template(
        release,
        output,
        industry,
        { dimension: output.grain[0], metric: 'sales' },
        true,
      );
      expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
      expect(doc.measures[0]).toMatchObject({ op: industry[5], field: 'sales' });
      expect(doc.datasets[0].source).toEqual({ kind: 'shared', code: 'month', version: 4 });
      expect(JSON.stringify(doc)).not.toContain('"sales":40');
      expect(() =>
        template(release, output, industry, { dimension: 'missing', metric: 'sales' }, false),
      ).toThrow();
      expect(() =>
        template(
          { ...release, action: 'WITHDRAW' },
          output,
          industry,
          { dimension: output.grain[0], metric: 'sales' },
          true,
        ),
      ).toThrow();
    });
});
describe('grounded advice', () => {
  it('checks grain and derived formulas before compiling', () => {
    for (const prompt of [
      '按 code 每笔均值 sales 表格',
      'by code per row sales chart',
      'by code avg sales grid',
    ]) {
      const { doc } = propose(prompt, release, output);
      expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
    }
    for (const p of ['by sales avg code chart', 'by unknown sum sales grid', 'delete everything'])
      expect(() => propose(p, release, output)).toThrow();
    expect(() => matchFields(['code', 'sales', 'sales'], output)).toThrow();
  });
  it('requires enough evidence and preserves ties', () => {
    const e = {
      sources: [{ id: 'main', rows: 5 }],
      digest: 'source',
      totals: { sales: 122 },
      groups: [1, 1, 2, 3, 115].map((sales, i) => ({ key: [i], values: { sales } })),
    };
    expect(explain(e, 'sales', '异常')?.rows).toEqual([{ label: '4', value: 115 }]);
    expect(explain(e, 'sales', 'min')?.rows).toHaveLength(2);
    expect(explain(e, 'sales', 'total')?.rows[0].value).toBe(122);
    expect(explain(e, 'notHere', 'max')).toBeUndefined();
    expect(explain({ ...e, groups: e.groups.slice(0, 4) }, 'sales', '异常')).toBeUndefined();
  });
});

it('only recommends compatible non-null detail grain keys', () => {
  const recipe = attach(base, detail, [sum], 'Proposal');
  expect(joinOptions(recipe)).toMatchObject([{ master: 'code', detail: 'owner' }]);
  expect(
    joinOptions({
      ...recipe,
      document: { ...recipe.document, datasets: [master, { ...detail, grain: ['line'] }] },
    }),
  ).toHaveLength(0);
});

describe('paired comparison', () => {
  const r = {
    ...output,
    fields: [...output.fields, { ...output.fields[1], id: 'budget', label: 'Budget' }],
  };
  it('validates both layouts and rejects invalid pairings', () => {
    for (const prompt of [
      'by code compare sales and budget chart',
      '按 code 对比 sales 与 budget 表格',
    ]) {
      const { doc } = propose(prompt, release, r);
      expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
      expect(doc.measures.map((m) => m.id)).toEqual(['indicator', 'comparison', 'entries']);
    }
    for (const bad of ['sales', 'code', 'missing'])
      expect(() => propose('by code compare sales and ' + bad + ' chart', release, r)).toThrow();
  });
  it('aligns shuffled instances by key, preserves decimal ties and rejects partial evidence', () => {
    const p = propose('by code compare sales and budget grid', release, r);
    const l = p.doc.layout;
    if (l.kind !== 'cellGrid') throw Error();
    const [a, b] = l.cells.filter((c) => c.row === l.rows[1].id && c.content.kind === 'measure');
    const e = {
      digest: 'abc',
      totals: {},
      sources: [{ id: 'main', rows: 2 }],
      groups: [],
      instances: [
        { id: a.id, row: ['A'], value: '0.3' },
        { id: a.id, row: ['B'], value: '0.1' },
        { id: b.id, row: ['B'], value: '0.2' },
        { id: b.id, row: ['A'], value: '0.2' },
      ],
    };
    const gap = () => explain(gridEvidence(e, p), 'indicator', 'gap');
    expect(gap()?.rows.map((row) => row.value)).toEqual(['0.1', '-0.1']);
    e.instances.pop();
    expect(gap()).toBeUndefined();
    e.instances.push(e.instances[0]);
    expect(gap).toThrow('DUPLICATE_GROUP');
  });
});

describe('Industry verification and upgrade', () => {
  const mapping = { dimension: 'code', metric: 'sales' };
  const check = {
    ...output,
    count: 4,
    sample: [
      { code: 'A', sales: 12.25 },
      { code: 'A', sales: -3.25 },
      { code: 'B', sales: 21 },
      { code: 'B', sales: null },
    ],
  };
  it.each(industries.map((x) => [x[0], x[5]] as const))('recomputes %s from detail', (_, op) => {
    expect(controlTotal(check, mapping, op)).toEqual({
      negative: 1,
      missing: 1,
      groups: 2,
      expected: { sum: '30.00', avg: '10.00', min: '-3.25', max: '21.00' }[op],
    });
  });
  it('never validates a partial sample or an empty metric as a full result', () => {
    expect(controlTotal({ ...check, count: 40 }, mapping, 'avg')).toBeUndefined();
    expect(() =>
      controlTotal({ ...output, sample: [{ code: 'A', sales: null }] }, mapping, 'avg'),
    ).toThrow();
  });
  it('locates stale keys and values', () => {
    expect(missingBindings(output, { dimension: 'x', metric: 'code' })).toEqual(['x', 'code']);
  });
  for (const grid of [true, false])
    it('preserves the original until confirmation ' + grid, () => {
      const doc = reportFrom(release, output, grid);
      const target = upgradeCandidate(doc, release.code, 5, output);
      expect(target.issues).toEqual([]);
      expect(target.after.datasets[0].source).toMatchObject({ version: 5 });
      const broken = upgradeCandidate(doc, release.code, 5, { ...output, fields: master.fields });
      expect(broken.issues.join()).toContain('sales');
      expect(doc.datasets[0].source).toMatchObject({ version: 4 });
    });
});
