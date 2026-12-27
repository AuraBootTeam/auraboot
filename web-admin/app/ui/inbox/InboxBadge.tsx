import { useI18n } from '~/contexts/I18nContext';
/**
 * InboxBadge — header icon showing unified inbox pending count.
 * Replaces ApprovalBadge with unified inbox data source.
 * Clicking opens InboxDropdown (managed by parent).
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { InboxIcon } from '@heroicons/react/24/outline';
import { getPendingCount } from '~/shared/services/inboxService';
import { useAuth } from '~/contexts/AuthContext';
import { useHydrated } from '~/hooks/useHydrated';

interface InboxBadgeProps {
  onClick?: () => void;
  isOpen?: boolean;
  pollInterval?: number;
  className?: string;
}

export function usePendingCount(
  pollInterval = 30000,
  initial?: number,
  owner?: { tenantId?: string | number; pid?: string },
) {
  const { user } = useAuth();
  const scope = `${user?.tenantId ?? ''}:${user?.pid ?? ''}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const seed = owner?.pid && owner.pid === user?.pid && owner.tenantId === user?.tenantId
    ? initial : undefined;
  const [count, setCount] = useState(seed ?? 0);

  const fetchCount = useCallback(async () => {
    try {
      const c = await getPendingCount();
      if (scopeRef.current === scope) setCount(c);
    } catch (error) {
      // Non-critical
      console.warn('[InboxBadge] previously-silent catch', error);
    }
  }, [scope]);

  useEffect(() => {
    setCount(seed ?? 0);
    if (seed === undefined) void fetchCount();
    const timer = setInterval(fetchCount, pollInterval);
    return () => clearInterval(timer);
  }, [fetchCount, pollInterval, seed]);

  // Listen for SSE inbox updates
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.type !== 'inbox') return;
      // Transport counts historically describe unread reminders, not pending business work.
      void fetchCount();
    };
    window.addEventListener('aura:inbox-update', handler);
    return () => window.removeEventListener('aura:inbox-update', handler);
  }, [fetchCount]);

  return count;
}

export function InboxBadge({ onClick, isOpen, pollInterval = 30_000, className }: InboxBadgeProps) {
  const { t } = useI18n();
  const hydrated = useHydrated();
  const count = usePendingCount(pollInterval);
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!hydrated}
      aria-busy={!hydrated}
      aria-expanded={isOpen ?? false}
      data-testid="inbox-badge"
      className={`relative rounded-xl p-2.5 transition-all duration-200 hover:scale-105 hover:shadow-md ${
        isOpen
          ? 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400'
          : 'text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-200'
      } ${className || ''}`}
      title={count > 0 ? t('inbox.pendingCount', { count }) : t('inbox.title')}
    >
      <InboxIcon className="h-5 w-5" />
      {count > 0 && (
        <span className="absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-500 px-1 text-xs font-medium text-white shadow-sm">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  );
}
