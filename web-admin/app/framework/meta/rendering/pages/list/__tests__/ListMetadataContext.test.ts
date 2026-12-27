import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listInitialization } from '../ListMetadataContext';

const mocks = vi.hoisted(() => ({ projectInitial: vi.fn(), initialList: vi.fn(), initialViews: vi.fn(), request: vi.fn() }));
vi.mock('~/shared/services/savedViewService', () => ({ savedViewService: mocks }));
vi.mock('~/shared/services/http-client/internal-api', () => ({ internalRequest: mocks.request }));
vi.mock('~/contexts/AuthContext', () => ({ useUser: vi.fn() }));
vi.mock('~/contexts/I18nContext', () => ({ useI18n: vi.fn() }));

describe('list initialization', () => {
  it('only consumes exact initial rows once, discarding mismatched seeds', () => {
    const result = { records: [{ pid: 'one' }] };
    const sort = { sortField: 'created_at', sortOrder: 'desc' };
    const seed = { page: { modelCode: 'orders' }, initialRows: { model: 'orders', fields: 'name', ...sort, result } };
    const query = { pageNum: 1, pageSize: 20, listFields: 'name', ...sort };
    expect(listInitialization('orders', null, seed).takeFirst({ ...query, countMode: 'exact' })).toBeUndefined();
    expect(listInitialization('orders', null, seed).takeFirst({ ...query, countMode: 'none' })).toBe(result);
    const scope = listInitialization('orders', null, seed);
    expect(scope.takeFirst(query)).toBe(result);
    expect(scope.takeFirst(query)).toBeUndefined();
    for (const change of [{ filters: 'x' }, { pageNum: 2 }, { listFields: 'id' }, { sortOrder: 'asc' }]) {
      const other = listInitialization('orders', null, seed);
      expect(other.takeFirst({ ...query, ...change })).toBeUndefined();
      expect(other.takeFirst(query)).toBeUndefined();
    }
    expect(listInitialization('products', null, seed).takeFirst(query)).toBeUndefined();
  });

  beforeEach(() => vi.resetAllMocks());
  it('shares form fields and recovery policy only within the resolved model', async () => {
    const metadata = { fields: [{ code: 'name' }], recoveryPolicy: 'DISABLED' };
    const seed = { page: { pageKey: 'custom_form', modelCode: 'orders' }, settings: { metadata } };
    const form = listInitialization('orders', 'actor', seed);
    expect(form.fields).toBe(metadata.fields);
    expect(await form.load()).toBe(metadata);
    expect(listInitialization('other', 'actor', seed).fields).toBeUndefined();
    expect(mocks.request).not.toHaveBeenCalled();
    await form.initialViews('custom_form', false);
    expect(mocks.projectInitial).not.toHaveBeenCalled();
    expect(mocks.initialViews).toHaveBeenCalledOnce();
  });

  it('seeds fields, view settings and dictionaries once for the same page only', async () => {
    const page = { pageKey: 'orders_list', modelCode: 'orders' };
    const metadata = { fields: [] };
    const dictionaries = [{ code: 'status', items: [] }];
    const seed = { page, settings: { metadata, views: {} }, dictionaries };
    const scope = listInitialization('orders', 'actor', seed);
    mocks.projectInitial.mockReturnValue({ settings: { pins: ['a'] } });
    expect(scope.fields).toBe(metadata.fields);
    expect(listInitialization('other', 'actor', seed).fields).toBeUndefined();
    expect(await scope.load()).toBe(metadata);
    expect(scope.dictionaries).toBe(dictionaries);
    expect((await scope.initialViews('orders_list', false)).pins).toEqual([]);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.initialList).not.toHaveBeenCalled();
    await scope.initialViews('orders_list', true);
    expect(mocks.initialViews).toHaveBeenCalledOnce();
    expect(listInitialization('other', 'actor', seed).dictionaries).toBeUndefined();
    const other = listInitialization('orders', 'actor', seed);
    await other.initialViews('other_page', true);
    expect(mocks.projectInitial).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    'joins same-turn readers in either order, metadata first %s',
    async (first) => {
      const metadata = { fields: [] };
      const settings = { pins: [] };
      mocks.initialList.mockResolvedValue({ metadata, settings });
      const scope = listInitialization('orders', 'actor');
      const early = first ? scope.load() : undefined;
      const views = scope.initialViews('orders_list', true);
      expect(await (early ?? scope.load())).toBe(metadata);
      expect(await views).toBe(settings);
      expect(await scope.load()).toBe(metadata);
      expect(mocks.request).not.toHaveBeenCalled();
      expect(mocks.initialList).toHaveBeenCalledExactlyOnceWith(
        'orders',
        'orders_list',
        true,
        'actor',
      );
      await scope.initialViews('orders_list', false);
      expect(mocks.initialViews).toHaveBeenCalledOnce();
    },
  );
  it('keeps metadata independent of view access and retries failed reads', async () => {
    const scope = listInitialization('orders');
    mocks.initialList.mockRejectedValue(new Error('denied'));
    mocks.initialViews.mockResolvedValue({ pins: [] });
    mocks.request
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ code: '0', data: { fields: [] } });
    const views = scope.initialViews('orders_list', false);
    await expect(scope.load()).rejects.toThrow('offline');
    expect(await views).toEqual({ pins: [] });
    expect(await scope.load()).toEqual({ fields: [] });
  });
  it('never asks for views when only fields are needed', async () => {
    mocks.request.mockResolvedValue({ code: '0', data: { fields: [] } });
    await listInitialization('orders').load();
    expect(mocks.initialList).not.toHaveBeenCalled();
  });
});
