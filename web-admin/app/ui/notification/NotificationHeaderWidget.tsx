import { useCallback, useEffect, useRef, useState } from 'react';
import { NotificationDropdown } from './NotificationDropdown';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';

/**
 * Header entry point for the notification centre.
 *
 * `NotificationDropdown` is a controlled component — it takes `unreadCount` and
 * `onMarkAllRead` — so it needs an owner holding that state. No owner existed, which
 * is why a fully-built dropdown had zero imports and the shell shipped without a bell.
 *
 * State is kept here rather than via `useNotificationList` on purpose: that hook pulls
 * the whole list and depends on ToastProvider, neither of which a badge needs. This
 * mirrors `InboxHeaderWidget`, which talks to its service directly.
 *
 * Header owns the single managed SSE connection and remounts this widget at every
 * tenant/actor boundary. A delayed initial count cannot overwrite a newer frame.
 */
export function NotificationHeaderWidget({
  expectInitialFrame = false,
  streamCount,
  pendingCount,
}: {
  expectInitialFrame?: boolean;
  streamCount?: number;
  pendingCount?: number;
}) {
  const [unreadCount, setUnreadCount] = useState(0);
  const revision = useRef(0);
  const active = useRef(true);
  useEffect(() => {
    // Invalidate requests from the previous effect lifetime before reactivation.
    revision.current++;
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    if (Number.isSafeInteger(streamCount) && streamCount! >= 0) {
      revision.current++;
      setUnreadCount(streamCount!);
    }
  }, [streamCount]);

  const refreshUnreadCount = useCallback(async () => {
    const requestRevision = ++revision.current;
    try {
      const result = await fetchResult<{ count: number }>('/api/notifications/unread-count', {
        method: 'get',
      });
      const count = result.data?.count;
      if (
        active.current &&
        requestRevision === revision.current &&
        ResultHelper.isSuccess(result) &&
        typeof count === 'number' &&
        Number.isSafeInteger(count) &&
        count >= 0
      ) {
        setUnreadCount(count);
      }
    } catch (error) {
      // A badge must never take the header down.
      console.warn('[NotificationHeaderWidget] previously-silent catch', error);
    }
  }, []);

  useEffect(() => {
    if (Number.isSafeInteger(streamCount) && streamCount! >= 0) return;
    if (!expectInitialFrame) {
      void refreshUnreadCount();
      return;
    }
    // The managed stream sends the same count on connect. Fall back if it stalls.
    const timer = setTimeout(() => void refreshUnreadCount(), 1500);
    return () => clearTimeout(timer);
  }, [expectInitialFrame, streamCount, refreshUnreadCount]);

  const handleMarkAllRead = useCallback(async () => {
    try {
      const result = await fetchResult('/api/notifications/read-all', { method: 'put' });
      if (!ResultHelper.isSuccess(result))
        throw new Error('Notification read state was not confirmed');
      revision.current++;
      if (active.current) setUnreadCount(0);
    } finally {
      await refreshUnreadCount();
    }
  }, [refreshUnreadCount]);

  return (
    <NotificationDropdown
      pendingCount={pendingCount}
      unreadCount={unreadCount}
      onMarkAllRead={handleMarkAllRead}
      onCountChange={setUnreadCount}
    />
  );
}
