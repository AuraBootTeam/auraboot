import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { pdaActorIdentity } from './pdaOperationScope';
import {
  isPdaShellPath,
  replayNow,
  startPdaOfflineShell,
  suspendPdaOfflineShell,
} from './offlineReplay';

/** Schedule inventory replay only while an authenticated PDA route is active. */
export function PdaOfflineShell({ user }: { user: { pid?: unknown; tenantId?: unknown } | null }) {
  const { pathname } = useLocation();
  const actor = pdaActorIdentity(user);
  useEffect(() => {
    if (!actor || !isPdaShellPath(pathname)) return;
    startPdaOfflineShell(actor);
    if (navigator.onLine) void replayNow('route-entry');
    return suspendPdaOfflineShell;
  }, [actor, pathname]);
  return null;
}
