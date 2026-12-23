import { expect, it } from 'vitest';
import { readerQuery } from './readerQuery';
import type { Parameter } from './report';

const p = { id: 'area', label: 'Area', input: 'user', required: true, kind: 'text' } as const;
it('distinguishes a missing route from editable criteria and valid defaults', () => {
  expect(readerQuery([], {})).toBe('ready');
  expect(readerQuery([p], { area: '  ' })).toBe('missing');
  expect(readerQuery([{ ...p, input: 'route' }], {}, false)).toBe('route');
  expect(readerQuery([{ ...p, default: 'West' }], {})).toBe('ready');
  expect(readerQuery([{ ...p, kind: 'number', default: '0' }], {})).toBe('ready');
});
it('leaves linked controls to the panel and rejects incomplete or reversed plain ranges', () => {
  const range: Parameter = { ...p, kind: 'dateRange' };
  expect(readerQuery([range], { area: { start: '2026-02-01', end: '' } })).toBe('missing');
  expect(readerQuery([range], { area: { start: '2026-02-01', end: '2026-01-01' } })).toBe(
    'missing',
  );
  expect(readerQuery([p], { area: 'West' }, true)).toBe('missing');
  expect(readerQuery([p], {}, false)).toBe('ready');
});
