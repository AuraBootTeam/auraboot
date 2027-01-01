import { it, expect } from 'vitest';
import { impacts } from '../src/commands/impact.js';
import { compare } from '../src/commands/delivery.js';
it('preserves deleted links, traverses cycles and distinguishes resource identities', () => {
  const before = {
    fields: [{ code: 'qty' }],
    commands: [
      {
        code: 'approve',
        computedFields: { amount: 'qty * cost' },
        permissions: ['buy'],
        bpmTrigger: { processKey: 'check' },
      },
    ],
    permissions: [{ code: 'buy' }],
    roles: [{ code: 'buyer', permissions: ['buy'] }],
    processes: [
      {
        key: 'check',
        designerJson: JSON.stringify({
          nodes: [{ data: { commandCodes: ['approve'], assigneeType: 'role', assigneeValue: 'buyer' } }],
        }),
      },
    ],
    pages: [
      { pageKey: 'list', blocks: [{ action: { command: 'approve' } }] },
      { pageKey: 'other', title: 'qty', modelCode: 'qty' },
    ],
    metadata: { integrations: [{ id: 'bank', commandCode: 'approve' }] },
  };
  const after = { ...before, fields: [], commands: [{ code: 'approve' }], permissions: [] };
  const result = impacts(before, after);
  expect(result).toHaveLength(3);
  for (const r of result) {
    const ids = r.affected.map((x) => x.target);
    expect(ids).toEqual(expect.arrayContaining(['page:list', 'process:check', 'integration:bank']));
    expect(ids).not.toContain('page:other');
    expect(ids).not.toContain(r.id);
    expect(new Set(ids).size).toBe(ids.length);
  }
  expect(result[0].affected.find((a) => a.target === 'page:list')?.via[0]).toMatchObject({
    source: 'before',
    path: '/commands/0/computedFields/amount',
  });
  expect(result[2].affected.map((a) => a.target)).toContain('role:buyer');
  expect(impacts(before, before)).toEqual([]);
  expect(() => impacts(before, { fields: [{ code: 'q' }, { code: 'q' }] })).toThrow('Ambiguous');
});
it.each(['processes', 'savedViews', 'i18nResources', 'notificationTemplates', 'automations'])(
  'blocks untracked %s before apply',
  (key) => expect(() => compare({ [key]: [{ code: 'x' }] }, {})).toThrow('Cannot verify'),
);

it('requires an exported translation baseline and reports changed and deleted labels', () => {
  const label = {key: 'model.demo._meta.label', 'zh-CN': '客户', 'fr-FR': 'Client'};
  const want = {i18nResources:[label]};
  expect(() => compare(want, {})).toThrow('Cannot verify i18nResources');
  expect(compare(want, {i18n:[label]})).toEqual([]);
  expect(compare(want, {i18n:[{...label,'fr-FR':'Société'}]})).toMatchObject([
    {type:'i18n', key:label.key, action:'update', fields:['fr-FR']},
  ]);
  expect(compare({}, {i18n:[label]})).toMatchObject([{type:'i18n',action:'delete'}]);
  expect(() => compare(want, {i18n:[label,label]})).toThrow('Ambiguous');
});

it('requires installed capability baselines and compares type, code and optionality', () => {
  const model = { type: 'model', code: 'sample' };
  const query = { type: 'query', code: 'sample' };
  const want = { requires: [model, query], provides: [model] };
  expect(() => compare(want, {})).toThrow(/capability export/);
  expect(() => compare(want, { requires: [] })).toThrow(/provides/);
  expect(compare(want, { requires: [query, { ...model, optional: false }], provides: [model] })).toEqual([]);
  const changes = compare(want, { requires: [query, { ...model, optional: true }], provides: [model] });
  expect(changes).toHaveLength(1);
  expect(changes[0].fields).toEqual(['optional']);
  expect(() => compare({ requires: [model, model] }, { requires: [] })).toThrow(/Ambiguous/);
});
