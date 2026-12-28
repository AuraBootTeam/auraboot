import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useSchemaLoader } from '../useSchemaLoader';

vi.mock('~/shared/services/http-client/internal-api', () => ({
  internalRequest: async (_method: string, _url: string, { path }: { path: { pageKey: string } }) => ({
    code: '0', success: true, data: { page: {
      pageKey: path.pageKey, kind: 'form', modelCode: path.pageKey.replace(/_form$/, ''),
      layout: { type: 'stack' }, blocks: [],
    } },
  }),
}));

it('does not publish a prepared schema from a previous route', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const prepare = vi.fn((schema: { modelCode?: string }) =>
    schema.modelCode === 'first' ? pending : Promise.resolve());
  const { result, rerender } = renderHook(
    (tableName: string) => useSchemaLoader({
      pageScope: 'session', tableName, type: 'form', prepareInitial: prepare,
    }),
    { initialProps: 'first' },
  );
  await waitFor(() => expect(prepare).toHaveBeenCalled());
  expect(result.current.loading).toBe(true);
  expect(result.current.schema).toBeNull();
  rerender('second');
  await waitFor(() => expect(result.current.schema?.modelCode).toBe('second'));
  await act(async () => { release(); await pending; });
  expect(result.current.initialPage?.page?.modelCode).toBe('second');
  expect(result.current.schema?.modelCode).toBe('second');
});
