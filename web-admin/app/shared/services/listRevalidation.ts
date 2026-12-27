import type { ShouldRevalidateFunction } from 'react-router';

// These parameters belong to the client-side list controller. Its data
// request still goes through normal server authorization. Keep the router's
// decision for mutations, explicit refresh, navigation and all other keys.
export const revalidateListShell: ShouldRevalidateFunction = ({
  currentUrl, nextUrl, formMethod, actionResult, actionStatus, defaultShouldRevalidate,
}) => {
  if (!defaultShouldRevalidate || formMethod || actionResult !== undefined || actionStatus !== undefined ||
      currentUrl.origin !== nextUrl.origin || currentUrl.pathname !== nextUrl.pathname ||
      !/^\/p\/[a-zA-Z0-9_]+$/.test(nextUrl.pathname) ||
      currentUrl.search === nextUrl.search) return defaultShouldRevalidate;

  const current = new URLSearchParams(currentUrl.search);
  const next = new URLSearchParams(nextUrl.search);
  for (const name of ['keyword', 'pageNum', 'pageSize']) {
    current.delete(name);
    next.delete(name);
  }
  return current.toString() !== next.toString();
};
