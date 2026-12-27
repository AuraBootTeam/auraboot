import React, { createContext, useMemo } from 'react';
import type { InitialListPage } from '~/framework/meta/hooks/useSchemaLoader';
import { useUser } from '~/contexts/AuthContext';
import { useI18n } from '~/contexts/I18nContext';
import { internalRequest } from '~/shared/services/http-client/internal-api';
import { savedViewService } from '~/shared/services/savedViewService';
import { ResultHelper } from '~/utils/type';

async function read(model: string, token?: string | null) {
  const result = await internalRequest('get', '/api/dynamic/{pageKey}/list-metadata', {
    path: { pageKey: model },
    options: { token: token || undefined },
  });
  if (!ResultHelper.isSuccess(result) || !Array.isArray(result.data?.fields)) {
    throw new Error('List metadata unavailable');
  }
  return result.data;
}

/** Join consumers mounting in the same effect flush. Later view reloads always read fresh settings. */
export function listInitialization(
  model: string,
  token?: string | null,
  initial?: InitialListPage,
) {
  const seed = initial?.page?.modelCode === model ? initial : undefined;
  let rows = seed?.initialRows;
  let firstView = true;
  let pending: ReturnType<typeof read> | undefined;
  let combined: ReturnType<typeof savedViewService.initialList> | undefined;
  let started = false;
  return {
    model,
    takeFirst: (params: Record<string, unknown>) => {
      const first = rows;
      rows = undefined;
      if (first?.model !== model || !Array.isArray(first.result?.records)) return;
      if (params.countMode === 'exact' && first.result.total == null) return;
      if (Object.keys(params).filter(key => key !== 'countMode').length === 5 && params.pageNum === 1 && params.pageSize === 20 &&
          params.listFields === first.fields && params.sortField === first.sortField &&
          params.sortOrder === first.sortOrder) return first.result;
    },
    fields: Array.isArray(seed?.settings?.metadata?.fields) ? seed.settings.metadata.fields : undefined,
    dictionaries: seed?.dictionaries,
    load: () =>
      (pending ??= Promise.resolve()
        .then(async () => {
          started = true;
          if (seed?.settings?.metadata && Array.isArray(seed.settings.metadata.fields))
            return seed.settings.metadata;
          if (combined) {
            const result = await combined.catch(() => null);
            if (result) return result.metadata;
          }
          return read(model, token);
        })
        .catch((error) => {
          pending = undefined;
          throw error;
        })),
    initialViews: async (pageKey: string, includePins: boolean) => {
      const separate = () =>
        savedViewService.initialViews({ modelCode: model, pageKey }, includePins);
      if (seed?.settings && firstView && seed.page?.pageKey === pageKey) {
        firstView = false;
        const { settings } = savedViewService.projectInitial(seed.settings);
        return includePins ? settings : { ...settings, pins: [] };
      }
      if (started || combined || seed) return separate();
      combined = savedViewService.initialList(model, pageKey, includePins, token);
      const result = await combined.catch(() => null);
      return result ? result.settings : separate();
    },
  };
}

export const ListMetadataContext = createContext<ReturnType<typeof listInitialization> | null>(
  null,
);

/** Share only within this page instance. Retries never reuse a failed response. */
export function ListMetadataProvider({
  model,
  token,
  initial,
  children,
}: React.PropsWithChildren<{
  initial?: InitialListPage;
  model?: string;
  token?: string | null;
}>) {
  const { user } = useUser();
  const { locale } = useI18n();
  const value = useMemo(() => {
    if (!model) return null;
    return listInitialization(model, token, initial);
  }, [initial, model, token, user?.tenantId, user?.pid, locale]);
  return <ListMetadataContext.Provider value={value}>{children}</ListMetadataContext.Provider>;
}
