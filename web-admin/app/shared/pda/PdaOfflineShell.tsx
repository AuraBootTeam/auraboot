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
  const warehouse = hasPermission('inv.warehouse.manage');
  const countOnly = !warehouse && pathname === '/inventory/pda-stockcheck' && hasPermission('inv.stock_count.record');
  const actor = warehouse || countOnly ? pdaActorIdentity(user) : null;
  useEffect(() => {
    if (!actor || !isPdaShellPath(pathname, search)) return;
    if (countOnly) startPdaOfflineShell(actor, 'count');
    else startPdaOfflineShell(actor);
    if (navigator.onLine) void replayNow('route-entry');
    return suspendPdaOfflineShell;
  }, [actor, countOnly, pathname, search]);
  return null;
}
