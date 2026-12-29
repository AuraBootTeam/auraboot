import { createContext } from 'react-router';

export type PathDecision = { pagePath: string; allowed: boolean };
export type HomeData = {
  dashboard: import('~/plugins/core-dashboard/types').Dashboard;
  widgets: import('./engagementService').InitialWorkbench;
};
export const initialHome = createContext<Promise<HomeData | null> | null>(null);
export type PageInitialization = {
  home?: HomeData;
  bootstrapStatus?: import('~/services/bootstrapStatus').BootstrapStatus;
  accessPolicy?: import('~/services/accessPolicy').AccessPolicy;
  spaces?: unknown[];
  messages?: Record<string, string>;
  pendingCount?: number;
  access?: PathDecision;
};

// RouterContextProvider is scoped to a single HTTP request, including parallel loaders.
export const initialPathDecision = createContext<Promise<PathDecision | null> | null>(null);

export function requestLocale(request: Request) {
  return request.headers.get('cookie')?.match(/(?:^|;\s*)locale=([^;]+)/)?.[1] || 'zh-CN';
}

// A create page inherits the list menu path. Never infer it for custom,
// detail or edit paths, which may have their own access semantics.
export function parentListPath(pathname: string) {
  return /^(\/p\/[a-zA-Z0-9_-]{1,255})(?:\/new)?\/?$/.exec(pathname)?.[1];
}

export function initializationParams(request: Request) {
  const pathname = new URL(request.url).pathname;
  const locale = requestLocale(request);
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(locale)) return null;
  if (pathname === '/home') return { locale };
  const pagePath = parentListPath(pathname);
  return pagePath ? { locale, pagePath } : null;
}
