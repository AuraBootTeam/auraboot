import { orderByFormRegion } from '~/shared/designer/formBlockGrid';
import { applyFormCommandBindings } from '../formPayload';
import { describe, it, expect } from 'vitest';
import { createFormFieldResolver } from '../formFieldMetadata';
import { resolveAuthoredButton } from '../formActions';
import { evaluateRuntimeVisibleWhen } from '~/shared/designer/formVisibility';

describe('published form inspector bindings', () => {
  const resolve = createFormFieldResolver({ name: { dataType: 'string' } }, 'customer', key => key, 'en-US');
  it.each(['name', 'standalone'])('clears the required marker and rule for read-only %s', field => {
    const result = resolve({ field, readOnly: true, required: true, validation: [{ type: 'required' }] });
    expect(result.required).toBe(false);
    expect(result.validation).toEqual([]);
  });
  it.each([
    ['textarea', { rows: 5 }, { rows: 5 }],
    ['number', { min: 2, max: 80, precision: 2 }, { min: 2, max: 80, precision: 2 }],
    ['upload', { maxFiles: 3, accept: '.pdf' }, { maxCount: 3, accept: '.pdf' }],
    ['radio', { options: [{ value: 'a', label: 'Alpha' }] }, { options: [{ value: 'a', label: 'Alpha' }] }],
  ])('passes authored controls to %s', (component, config, expected) => {
    const result = resolve({ field: 'name', component, ...config });
    expect(result.props).toMatchObject(expected);
    expect(result.props).not.toHaveProperty('field');
  });
  it('falls back to dictionary options when the last inline source setting is cleared', () => {
    const result = resolve({ field: 'name', component: 'select', dictCode: 'status', dataSource: {} });
    expect(result).not.toHaveProperty('dataSource');
    expect(result.dictCode).toBe('status');
  });
  it('uses the selected model when a picker still has pagination and dictionary metadata', () => {
    const field = resolve({ field: 'name', component: 'picker', pickerDataSource: 'model',
      pickerSource: 'customer', displayField: 'name', dictCode: 'old', dataSource: { pageSize: 11 } });
    expect(field.refTarget).toMatchObject({ targetModel: 'customer', displayField: 'name', pageSize: 11 });
    expect(field).not.toHaveProperty('dataSource');
    expect(field).not.toHaveProperty('dictCode');
  });
  it('binds named queries and dates to available components', () => {
    expect(resolve({ field: 'name', component: 'picker', pickerDataSource: 'named-query', pickerQueryCode: 'options', searchable: true, searchParameter: 'filterName' }))
      .toMatchObject({ component: 'SmartSelect', props: { querySearchParameter: 'filterName' },
        dataSource: { type: 'namedQuery', adaptor: 'raw', queryCode: 'options' } });
    expect(resolve({ field: 'name', component: 'date' }).component).toBe('SmartDatePicker');
  });
  it('evaluates the same compound rule on changing form values', () => {
    const rule = { all: [{ field: 'status', value: 'active' }, { field: 'count', operator: 'gt', value: 1 }] };
    expect(evaluateRuntimeVisibleWhen(rule, { status: 'active', count: 2 })).toBe(true);
    expect(evaluateRuntimeVisibleWhen(rule, { status: 'active', count: 1 })).toBe(false);
  });
  it('retains platform button semantics and resolves designer navigation', () => {
    const legacy = { actionType: 'command', commandCode: 'customer.create' };
    expect(resolveAuthoredButton(legacy)).toBe(legacy);
    expect(resolveAuthoredButton({ actionType: 'navigate', to: '/home' }).action)
      .toMatchObject({ type: 'navigate', to: '/home' });
  });
});

it('projects button parameters against the original form without replacing audit context', () => {
  const form = { name: 'old', count: 4 };
  const projected = applyFormCommandBindings(form, {
    name: 'Order {{form.values.count}}',
    nested: ['{{form.values.count}}', '{{form.values.name}}'],
    __auditContext: 'forged',
  });
  expect(projected).toEqual({ name: 'Order 4', count: 4, nested: [4, 'old'] });
  expect(form.name).toBe('old');
});

it.each(['drawer', 'modal'])('opens a create page in %s without submitting the current form', openMode => {
  const button = { actionType: 'create', openMode, pageKey: 'target_form' };
  expect(resolveAuthoredButton(button)).toEqual({ ...button, actionType: openMode });
  const command = { ...button, commandCode: 'create_item' };
  expect(resolveAuthoredButton(command)).toBe(command);
});

it('orders tab headers, normal content and footer reports without mutating the schema', () => {
  const blocks = [
    { blockType: 'report-embed', region: 'footer' },
    { blockType: 'form-section' },
    { blockType: 'tabs', region: 'header' },
    { blockType: 'tabs', region: 'footer' },
  ];
  expect(orderByFormRegion(blocks)).toEqual([blocks[2], blocks[1], blocks[3], blocks[0]]);
  expect(blocks[0].blockType).toBe('report-embed');
});
