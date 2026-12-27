import { expect, it, vi } from 'vitest';
import { createFormFieldResolver } from '../formFieldMetadata';

it.each([100, 300])('resolves %i distinct field descriptors once per metadata and locale binding', count => {
  const fields = Array.from({ length: count }, (_, i) => ({ field: 'col_' + i }));
  const reads = vi.fn();
  const metadata = Object.fromEntries(fields.map(({ field }) => [field, {
    dataType: 'string', required: true,
    displayName: field,
  }]));
  const resolve = createFormFieldResolver(new Proxy(metadata, {
    get(target, key: string) { reads(); return target[key]; },
  }), 'order', key => key, 'en');
  const initial = fields.map(resolve);
  for (let i = 0; i < 10; i++) fields.forEach((field, index) => {
    expect(resolve(field)).toBe(initial[index]);
  });
  expect(reads).toHaveBeenCalledTimes(count);
  const readonly = resolve({ ...fields[0], readOnly: true });
  expect(readonly.required).toBe(false);
  expect(initial[0].required).toBe(true);
  const updated = createFormFieldResolver({ col_0: { dataType: 'string', displayName: '名称' } }, 'order', key => key, 'zh-CN');
  expect(updated(fields[0]).label).toBe('名称');
  expect(updated(fields[0])).not.toBe(initial[0]);
});
