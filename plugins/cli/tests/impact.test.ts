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
