import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ControlledFieldRendererProps } from '../../../ControlledFieldRenderer';
import { needsFormValues, useFormFields } from '../useFormFields';

const renders = vi.hoisted(() => vi.fn());
vi.mock('../../../ControlledFieldRenderer', () => ({
  ControlledFieldRenderer: ({ field, context, value, onChange, error }: ControlledFieldRendererProps) => {
    renders(field.field);
    return <input aria-label={field.field} value={value ?? ''} title={error || context.form?.name}
      onChange={e => onChange(e.target.value)} />;
  },
}));
vi.mock('../../form/useFormDraft', () => ({ useFormDraft: () => ({}) }));

it('keeps dynamic conditions, dependencies, extensions and custom validation live', () => {
  const field = { field: 'note', component: 'SmartInput' };
  expect(needsFormValues(field)).toBe(false);
  for (const extra of [
    { visibleWhen: 'form.enabled' }, { disabledWhen: 'record.locked' }, { enableWhen: 'form.ready' },
    { readOnlyWhen: 'form.sent' }, { dependsOn: ['name'] }, { dependOn: 'name' },
    { props: { expressions: { required: 'form.active' } } },
    { validation: [{ type: 'custom', validator: 'value === form.name' }] },
    { component: 'PluginField' }, { dictCode: 'status' }, { dataType: 'reference' },
  ]) expect(needsFormValues({ ...field, ...extra } as any)).toBe(true);
});

it('skips unrelated scalar controls while propagating values, errors and external updates', () => {
  const controls = [
    { field: 'name', component: 'SmartInput' },
    { field: 'amount', component: 'SmartNumberInput' },
    { field: 'note', component: 'SmartInput', disableWhen: 'form.name' },
  ];
  const stable = {
    staticFieldContext: {}, dirtyFieldsRef: { current: new Set() }, runtime: null,
    clearFieldError: vi.fn(), clearFormDraftRef: { current: null },
  };
  function Form({ error }: { error?: string }) {
    const [formData, setFormData] = useState({ name: '', amount: 2 });
    const { renderSmartField } = useFormFields({
      ...stable, formData, setFormData, fieldErrors: { amount: error }, pageContext: { form: formData },
    } as any);
    return <>{controls.map(renderSmartField)}
      <button onClick={() => setFormData(prev => ({ ...prev, amount: 9 }))}>Restore</button>
    </>;
  }
  const view = render(<Form />);
  renders.mockClear();
  fireEvent.change(screen.getByLabelText('name'), { target: { value: 'Ada' } });
  expect(renders).not.toHaveBeenCalledWith('amount');
  expect(screen.getByLabelText('note')).toHaveAttribute('title', 'Ada');
  expect(stable.dirtyFieldsRef.current.has('name')).toBe(true);
  view.rerender(<Form error="Invalid amount" />);
  expect(screen.getByLabelText('amount')).toHaveAttribute('title', 'Invalid amount');
  fireEvent.click(screen.getByText('Restore'));
  expect(screen.getByLabelText('amount')).toHaveValue('9');
});

it('keeps mounted controls stable and dispatches to the latest committed runtime', () => {
  const field = { field: 'name', component: 'SmartInput' };
  const stable = {
    staticFieldContext: {}, dirtyFieldsRef: { current: new Set() },
    clearFieldError: vi.fn(), clearFormDraftRef: { current: null },
  };
  const manager = { subscribe: vi.fn(), getContext: () => ({ form: {} }), updateField: vi.fn() };
  const makeRuntime = () => ({
    getStateManager: () => manager, getScopeId: () => 'create',
    getSchema: () => ({}), triggerFieldLinkage: vi.fn(),
  });
  function Form({ runtime }: { runtime: ReturnType<typeof makeRuntime> | null }) {
    const [formData, setFormData] = useState({});
    return useFormFields({
      ...stable, runtime, formData, setFormData, fieldErrors: {},
    } as any).renderSmartField(field);
  }
  const first = makeRuntime();
  const next = makeRuntime();
  const view = render(<Form runtime={null} />);
  renders.mockClear();
  view.rerender(<Form runtime={first} />);
  view.rerender(<Form runtime={next} />);
  expect(renders).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('name'), { target: { value: 'Ada' } });
  expect(first.triggerFieldLinkage).not.toHaveBeenCalled();
  expect(next.triggerFieldLinkage).toHaveBeenCalledWith('name', 'change');
  expect(manager.updateField).toHaveBeenCalledWith('create', 'name', 'Ada');
});

it.each([100, 300])('limits scalar renders for a %i-field form', count => {
  const fields = Array.from({ length: count }, (_, i) => ({
    field: 'f' + i, component: 'SmartInput',
  }));
  const stable = {
    staticFieldContext: {}, dirtyFieldsRef: { current: new Set() },
    clearFieldError: vi.fn(), clearFormDraftRef: { current: null },
  };
  const runtime = {
    getStateManager: () => ({ subscribe: vi.fn() }),
    getScopeId: () => 'new',
  };
  function Form({ ready }: { ready: boolean }) {
    const [formData, setFormData] = useState({});
    const { renderSmartField } = useFormFields({
      ...stable, runtime: ready ? runtime : null, formData, setFormData, fieldErrors: {},
    } as any);
    return <>{fields.map(renderSmartField)}</>;
  }
  renders.mockClear();
  const view = render(<Form ready={false} />);
  expect(renders).toHaveBeenCalledTimes(count);
  view.rerender(<Form ready />);
  expect(renders).toHaveBeenCalledTimes(count);
});
