import { expect, it } from 'vitest';
import { ruleTarget } from './inspection';
import type { ReportDocument } from './report';

const doc = { panel: { rules: [{}, {}] } } as unknown as ReportDocument;
const locate = (path: string) => ruleTarget('/panel/rules/1/' + path, doc, (_, en) => en);
it('locates an action target independently of its value and of condition references', () => {
  expect(locate('actions/2/parameter')).toEqual({
    label: 'Event rule 2 · Action 3',
    target: { kind: 'panel-rule', index: 1, field: 'actions/2' },
  });
  expect(locate('actions/2/value/parameter')?.target).toMatchObject({ field: 'actions/2/value' });
  expect(locate('conditions/1/right/operand')).toEqual({
    label: 'Event rule 2 · Condition 2',
    target: { kind: 'panel-rule', index: 1, field: 'conditions/1/right' },
  });
  expect(locate('conditions/1/left/parameter')?.target).toMatchObject({
    field: 'conditions/1/left',
  });
  expect(locate("actions/0/invalid']")?.target).toEqual({ kind: 'panel-rule', index: 1 });
});
