import { getRuntimeComponentEntry } from '../runtime-component-loaders';
import { describe, expect, it } from 'vitest';
import { sanitizeRuntimeComponentProps } from '../ComponentLoader';

describe('sanitizeRuntimeComponentProps', () => {
  it('removes model/design metadata before invoking runtime field components', () => {
    const props = sanitizeRuntimeComponentProps({
      name: 'crawler_status',
      value: 'RUNNING',
      uiSchema: { component: 'select' },
      'data-testid': 'crawler-status',
    });

    expect(props).toEqual({
      name: 'crawler_status',
      value: 'RUNNING',
      'data-testid': 'crawler-status',
    });
  });
});

describe('ComponentLoader core component resolution', () => {
  it.each([
    ['TimezoneSelect', 'timezone_select', 'timezone'],
    ['SmartJsonEditor', 'json-editor', 'json_editor'],
    ['SmartInput', 'Input', 'input'],
    ['SmartNumberInput', 'numberinput', 'number'],
    ['SmartDatePicker', 'DatePicker', 'datepicker'],
    ['SmartTextarea', 'Textarea', 'textarea'],
    ['SmartSwitch', 'Switch', 'switch'],
    ['SmartSelect', 'Select', 'select'],
  ])('resolves %s aliases to a loadable component', async (name, alias, key) => {
    const entry = getRuntimeComponentEntry(name)!;
    expect(entry).toBeDefined();
    expect(getRuntimeComponentEntry(alias)).toBe(entry);
    expect(getRuntimeComponentEntry(key)).toBe(entry);
    expect((await entry.loader())[entry.exportName]).toBeDefined();
  });
});
