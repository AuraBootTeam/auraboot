import { type Trust } from '~/plugins/core-designer/components/report-designer/contract/ReaderTools';
import type { components } from '~/generated/internal-api/schema';
import { userPreferenceService } from '~/shared/services/userPreferenceService';
import { dashboardService } from '../../services/dashboardService';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import type { Revision } from '~/plugins/core-designer/components/report-designer/contract/catalog';

type Schema = components['schemas'];
export type Access = { reports: boolean; boards: boolean; manage: boolean };
export type Asset = Trust & {
  matchedQuery?: string;
  monthQuery?: boolean;
  title: string;
  href: string;
  folder?: string;
  version?: number;
  favorite?: boolean;
  seen?: string;
  analysis?: boolean;
  exploration?: boolean;
  status?: string;
} & ({ kind: 'report' | 'design'; pid: string } | { kind: 'dashboard' | 'dataset'; code: string });

export function assetKey(asset: Asset) {
  return 'pid' in asset ? asset.pid : asset.code;
}
const portal = '/api/report-portal';
const dashboardFavorites = 'dashboard_favorites';

async function boards(signal: AbortSignal): Promise<Asset[]> {
  const favorites = await userPreferenceService.get<string[]>(dashboardFavorites, { strict: true });
  const rows = new Map<string, Asset>();
  for (let pageNum = 0; ; pageNum++) {
    signal.throwIfAborted();
    const page = await dashboardService.list({ pageNum, pageSize: 100 });
    const count = rows.size;
    for (const board of page) {
      if (!board.code || !board.title) continue;
      const code = board.code;
      rows.set(code, {
        kind: 'dashboard',
        code,
        title: board.title,
        status: board.status,
        analysis: !!board.extension?.analyticsOrigin,
        favorite: Array.isArray(favorites) && favorites.includes(code),
        href: '/dashboards/view/' + encodeURIComponent(code),
      });
    }
    if (page.length < 100) break;
    if (rows.size === count) throw Error('DASHBOARD_PAGE_REPEATED');
  }
  return [...rows.values()];
}

type LibraryFilter = {
  section: Section;
  query: string;
  period: boolean;
  currentOnly: boolean;
  limit: number;
  cursor?: string;
  folder?: string;
};

async function reports(
  signal: AbortSignal,
  filter: LibraryFilter,
  state: { personalFailed: boolean; reportMore: boolean; reportNext?: string },
): Promise<Asset[]> {
  const library: Schema['Reader'][] = [];
  const history = new Map<string, { favorite?: boolean; seen?: string }>();
  const cursors = new Set<string>();
  let cursor = filter.cursor ?? '';
  do {
    const params = new URLSearchParams({
      section: filter.section,
      ...(filter.folder ? { folder: filter.folder } : {}),
      query: filter.query.trim(),
      period: String(filter.period),
      currentOnly: String(filter.currentOnly),
      size: String(Math.min(50, filter.limit - library.length)),
      cursor,
    });
    const page: Schema['LibraryPage'] = await request('/api/report-library/page?' + params, {
      signal,
    });
    for (const item of page.items ?? []) {
      if (!item.report?.pid || history.has(item.report.pid)) throw Error('INVALID_LIBRARY_ITEM');
      if (typeof item.favorite !== 'boolean') state.personalFailed = true;
      library.push(item.report);
      history.set(item.report.pid, item);
    }
    cursor = page.next ?? '';
    if (cursor && (!page.items?.length || cursors.has(cursor)))
      throw Error('INVALID_LIBRARY_CURSOR');
    cursors.add(cursor);
  } while (filter.cursor === undefined && cursor && library.length < filter.limit);
  state.reportNext = cursor;
  state.reportMore = !!cursor;
  return library.flatMap(
    ({ pid, title, place, revision, analysis, sourceTrust, dataAsOf, publishedAt, monthQuery }) => {
      if (!pid || !title) return [];
      const entry = history.get(pid);
      return [
        {
          kind: 'report' as const,
          matchedQuery: filter.query.trim().toLowerCase(),
          pid,
          title,
          version: revision,
          monthQuery,
          sourceTrust,
          dataAsOf,
          publishedAt,
          exploration: analysis,
          folder: place?.folder,
          favorite: !!entry?.favorite,
          seen: entry?.seen,
          href: '/reports/view/' + encodeURIComponent(pid),
        },
      ];
    },
  );
}

export async function loadCatalog(
  access: Access,
  signal: AbortSignal,
  resources = false,
  filter: LibraryFilter = {
    section: 'all',
    query: '',
    period: false,
    currentOnly: false,
    limit: 24,
  },
  onReports?: (partial: {
    rows: Asset[];
    failed: Asset['kind'][];
    personalFailed: boolean;
    reportMore: boolean;
    reportNext: string | undefined;
  }) => void,
) {
  const sources: Partial<Record<Asset['kind'], Promise<Asset[]>>> = {};
  const state = {
    personalFailed: false,
    reportMore: false,
    reportNext: undefined as string | undefined,
  };
  if (access.reports)
    sources.report = reports(signal, filter, state).then((rows) => {
      signal.throwIfAborted();
      if (rows.length && access.boards) onReports?.({ ...state, rows, failed: [] });
      return rows;
    });
  if (access.boards) sources.dashboard = boards(signal);
  if (access.manage) {
    if (!resources)
      sources.design = request<Schema['ReportDefinitionSummary'][]>('/api/report-definitions', {
        signal,
      }).then((list) =>
        list.flatMap(({ pid, title, version }) =>
          pid && title
            ? [
                {
                  kind: 'design' as const,
                  pid,
                  title,
                  version,
                  href: '/report-designer/' + encodeURIComponent(pid),
                },
              ]
            : [],
        ),
      );
    if (resources)
      sources.dataset = request<Revision[]>('/api/report-datasets', { signal }).then((list) =>
        list.map(({ code, title, revision, action }) => ({
          kind: 'dataset' as const,
          code,
          title,
          version: revision,
          status: action,
          href: '/report-designer?workspace=datasets&dataset=' + encodeURIComponent(code),
        })),
      );
  }
  const keys = Object.keys(sources) as Asset['kind'][];
  const results = await Promise.allSettled(keys.map((k) => sources[k]!));
  signal.throwIfAborted();
  if (
    filter.cursor &&
    results.some(
      (r, i) => keys[i] === 'report' && r.status === 'rejected' && r.reason?.status === 409,
    )
  )
    throw Object.assign(Error('CATALOG_CHANGED'), { status: 409 });
  return {
    ...state,
    rows: results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
    failed: keys.filter((_, i) => results[i].status === 'rejected'),
  };
}
export async function toggleFavorite(row: Asset, signal: AbortSignal) {
  if (row.kind === 'report') {
    if (
      !(await request<boolean>(portal, {
        method: 'POST',
        signal,
        body: JSON.stringify({ pid: row.pid, action: 'FAVORITE', favorite: !row.favorite }),
      }))
    )
      throw Error('FAVORITE_FAILED');
  }
  if (row.kind === 'dashboard') {
    const ids = await userPreferenceService.get<string[]>(dashboardFavorites, { strict: true });
    signal.throwIfAborted();
    if (ids !== null && (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')))
      throw Error('INVALID_FAVORITES');
    const next = new Set(ids ?? []);
    if (row.favorite) next.delete(row.code);
    else next.add(row.code);
    await userPreferenceService.set(dashboardFavorites, [...next]);
  }
}
export type Section =
  | 'views'
  | 'all'
  | 'favorite'
  | 'recent'
  | 'dataset'
  | 'business'
  | 'quick'
  | 'explore'
  | 'tasks'
  | 'manage';
export function selectAssets(rows: Asset[], section: Section, kind: string, query: string) {
  const text = query.trim().toLowerCase();
  const matches = rows.filter(
    (r) =>
      (section === 'dataset' ? r.kind === 'dataset' : r.kind !== 'dataset') &&
      (section !== 'views' || r.exploration) &&
      (section !== 'favorite' || r.favorite) &&
      (section !== 'recent' || r.seen) &&
      (!kind || r.kind === kind) &&
      (r.matchedQuery === text || [r.title, r.folder].some((s) => s?.toLowerCase().includes(text))),
  );
  if (section === 'all' && !text && !kind) {
    const rank = (a: Asset) => (a.favorite ? 0 : a.seen ? 1 : a.kind === 'design' ? 3 : 2);
    return matches.sort(
      (a, b) =>
        rank(a) - rank(b) || (Date.parse(b.seen || '') || 0) - (Date.parse(a.seen || '') || 0),
    );
  }
  return section === 'recent'
    ? matches.sort((a, b) => Date.parse(b.seen!) - Date.parse(a.seen!))
    : matches;
}
