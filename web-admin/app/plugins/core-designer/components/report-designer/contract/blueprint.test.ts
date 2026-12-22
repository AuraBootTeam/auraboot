import { expect, test } from 'vitest';
import { blueprint } from './blueprint';
test('business labels never become executable process content', () => {
  const code = 'rpa_0099acbd8201';
  const spec = blueprint(code, '<Review>', 'Project', 'Value');
  expect(spec.process.template).toBe('starter-review');
  expect(spec.process).not.toHaveProperty('bpmnContent');
  expect(spec.doc.datasets[0].source).toEqual({ kind: 'model', modelCode: code });
  expect(spec.doc.datasets[0].fields.map((f) => f.id)).toEqual(
    spec.model.fields.map((f) => f.code),
  );
  expect(() => blueprint('not an identifier', 'Review', 'Group', 'Total')).toThrow();
  expect(() => blueprint(code, 'Review', 'Key', 'Key')).toThrow();
});
