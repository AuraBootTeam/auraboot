import { useEffect } from 'react';
import { useAuth } from '~/contexts/AuthContext';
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
  const { pathname, search } = useLocation();
  const { hasPermission } = useAuth();
  const actor = hasPermission('inv.warehouse.manage') ? pdaActorIdentity(user) : null;
  useEffect(() => {
    if (!actor || !isPdaShellPath(pathname, search)) return;
    startPdaOfflineShell(actor);
    if (navigator.onLine) void replayNow('route-entry');
    return suspendPdaOfflineShell;
  }, [actor, pathname, search]);
  return null;
}
