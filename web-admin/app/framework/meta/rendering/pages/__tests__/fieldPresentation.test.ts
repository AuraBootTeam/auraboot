import { expect, it } from 'vitest';
import { defaultColumn, fieldPresentation } from '../fieldPresentation';

it('aligns numeric fields without altering the DSL or formatting their values', () => {
  const source = Object.freeze({ field: 'hours', valueType: 'number' });
  expect(defaultColumn(source)).toEqual({ ...source, align: 'right' });
  for (const c of [{ ...source, align: 'left' }, { ...source, dictCode: 'priority' },
    { ...source, renderType: 'progress' }, { field: 'amount', component: 'PluginInput' }]) {
    expect(defaultColumn(c)).toBe(c);
  }
});
it.each([
  [{ field: 'created_at' }, 'audit'], [{ component: 'SmartDatePicker' }, 'date'],
  [{ component: 'SmartRichText' }, 'wide'], [{ dataType: 'decimal' }, 'numeric'],
  [{ valueType: 'reference' }, 'relation'], [{ field: 'price' }, 'default'],
])('classifies only declared metadata %j', (field, kind) => {
  expect(fieldPresentation(field)).toBe(kind);
});

it.each([
  [{ component: 'SmartSelect', refTarget: { targetModel: 'contact' } }, 'relation'],
  [{ component: 'SmartSelect' }, 'choice'],
  [{ component: 'SmartNumberInput' }, 'numeric'],
  [{ component: 'SmartMoneyInput' }, 'numeric'],
  [{ dataType: 'text' }, 'wide'],
  [{ component: 'SmartJsonEditor' }, 'wide'],
  [{ field: 'owner', component: 'ThirdParty' }, 'default'],
])('supports generated controls %j without guessing by name', (field, kind) => {
  expect(fieldPresentation(field)).toBe(kind);
});
