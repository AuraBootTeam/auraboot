import type { ShouldRevalidateFunction } from 'react-router';

const listParameters = new Set(['keyword', 'pageNum', 'pageSize']);

// Only the root can persist across this transition. The new child loader still
// verifies the session and parent menu, and the form reads its own permissions.
export const revalidateRootShell: ShouldRevalidateFunction = (args) => {
  const { currentUrl, nextUrl, formMethod, actionResult, actionStatus } = args;
  if (!formMethod && actionResult === undefined && actionStatus === undefined &&
      currentUrl.origin === nextUrl.origin && /^\/p\/[a-zA-Z0-9_]+$/.test(currentUrl.pathname) &&
      nextUrl.pathname === currentUrl.pathname + '/new' && !nextUrl.search &&
      Array.from(currentUrl.searchParams.keys()).every(key => listParameters.has(key))) {
    return false;
  }
  return revalidateListShell(args);
};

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
  for (const name of listParameters) {
    current.delete(name);
    next.delete(name);
  }
  return current.toString() !== next.toString();
};
