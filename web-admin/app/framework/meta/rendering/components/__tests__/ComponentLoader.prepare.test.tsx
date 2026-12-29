import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { UnifiedSchema } from '../../../schemas/types';
import { ComponentLoader, prepareFormControls } from '../ComponentLoader';

const { loader, names } = vi.hoisted(() => ({ loader: vi.fn(), names: vi.fn() }));
vi.mock('../runtime-component-loaders', () => ({
  getRuntimeComponentEntry: () => ({ loader, exportName: 'Control' }),
  initialFormControls: names,
}));

const schema: UnifiedSchema = {
  id: 'orders_form', title: 'Orders', layout: { type: 'stack' }, kind: 'form', version: '1', modelCode: 'orders',
  blocks: [{ blockType: 'form-section', id: 'main', fields: Array.from({ length: 100 }, (_, n) => ({ field: 'f' + n })) }],
};
const initial = { page: { modelCode: 'orders' }, settings: { metadata: { fields: [{ code: 'f0' }] } } };
const moduleValue = { Control: () => <input aria-label="prepared" /> };

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('prepares the first mount once, sharing module work across concurrent loads', async () => {
  names.mockReturnValue(new Set(['Prepared']));
  loader.mockResolvedValue(moduleValue);
  await Promise.all([prepareFormControls(schema, initial), prepareFormControls(schema, initial)]);
  render(<ComponentLoader componentName="Prepared" />);
  expect(screen.getByLabelText('prepared')).toBeVisible();
  expect(loader).toHaveBeenCalledTimes(1);
});

it('keeps demand loading retryable when speculative loading fails', async () => {
  names.mockReturnValue(new Set(['Retry']));
  loader.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(moduleValue);
  await prepareFormControls(schema, initial);
  render(<ComponentLoader componentName="Retry" />);
  await screen.findByLabelText('prepared');
  expect(loader).toHaveBeenCalledTimes(2);
});

it('skips unverified metadata, other profiles and cancelled routes', async () => {
  await prepareFormControls(schema, { ...initial, page: { modelCode: 'other' } });
  await prepareFormControls({ ...schema, profile: 'portal' }, initial);
  await prepareFormControls(schema, initial, AbortSignal.abort());
  expect(names).not.toHaveBeenCalled();
});
