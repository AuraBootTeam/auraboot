import { pdaNotificationTarget, resolveWarehouseTarget } from '~/shared/pda/notificationTarget';
import { InboxHeaderWidget } from '~/ui/inbox/InboxDropdown';
/**
 * NotificationDropdown — Bell icon dropdown in header that shows
 * the latest 5 unread notifications with quick actions.
 *
 * Features:
 * - Latest 5 unread notifications with title, relative time, category icon
 * - Click notification → navigate to source page (if sourceType/sourceId available)
 * - Mark all as read button
 * - View all link → navigates to /notifications
 * - Empty state when no notifications
 * - Click outside or Escape to close
 * - All text is i18n-aware via useI18n()
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  BellIcon,
  CogIcon,
  ClipboardDocumentCheckIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline';
import { useI18n } from '~/contexts/I18nContext';
import { useHydrated } from '~/hooks/useHydrated';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import type { Notification } from '~/hooks/useNotificationList';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import FEEDBACK from './NotificationFeedback.i18n.json';

interface NotificationDropdownProps {
  pendingCount?: number;
  unreadCount: number;
  onMarkAllRead: () => void | Promise<void>;
  onCountChange?: (count: number) => void;
}

/**
 * Format a date string into locale-aware relative time using i18n.
 */
function formatRelativeTime(
  dateString: string,
  t: (key: string, params?: Record<string, string>) => string,
): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSecs = Math.floor(diffMs / 1000);
  const diffMins = Math.floor(diffSecs / 60);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSecs < 60) return t('notification.time.just_now');
  if (diffMins < 60) return t('notification.time.minutes_ago', { count: String(diffMins) });
  if (diffHours < 24) return t('notification.time.hours_ago', { count: String(diffHours) });
  if (diffDays === 1) return t('notification.time.yesterday');
  if (diffDays < 7) return t('notification.time.days_ago', { count: String(diffDays) });
  return date.toLocaleDateString();
}

/**
 * Get category icon for a notification.
 */
function getCategoryIcon(category: string) {
  switch (category) {
    case 'system':
      return <CogIcon className="h-4 w-4 text-gray-500" />;
    case 'approval':
      return <ClipboardDocumentCheckIcon className="h-4 w-4 text-blue-500" />;
    case 'alert':
      return <ExclamationTriangleIcon className="h-4 w-4 text-yellow-500" />;
    case 'business':
      return <InformationCircleIcon className="h-4 w-4 text-green-500" />;
    default:
      return <BellIcon className="h-4 w-4 text-gray-400" />;
  }
}

/**
 * Get priority dot color.
 */
function getPriorityDotClass(priority: string): string {
  switch (priority) {
    case 'high':
      return 'bg-red-500';
    case 'normal':
      return 'bg-blue-500';
    case 'low':
      return 'bg-gray-400';
    default:
      return 'bg-gray-400';
  }
}

export function NotificationDropdown({
  unreadCount,
  onMarkAllRead,
  pendingCount,
}: NotificationDropdownProps) {
  const hydrated = useHydrated();
  const [inbox, setInbox] = useState(false);
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<'loadFailed' | 'markAllFailed' | null>(null);
  const [marking, setMarking] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const active = useRef(true);
  const navigate = useNavigate();
  const { t, locale } = useI18n();
  useEffect(() => {
    // Invalidate requests from the previous effect lifetime before reactivation.
    generation.current++;
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  // Fetch latest 5 unread notifications when dropdown opens
  const fetchLatest = useCallback(async () => {
    const requestGeneration = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchResult('/api/notifications', {
        method: 'get',
        params: {
          pageNum: '1',
          pageSize: '5',
          isRead: 'false',
        },
      });
      if (!active.current || requestGeneration !== generation.current) return;
      if (ResultHelper.isSuccess(result) && result.data) {
        const data = result.data as { records: Notification[]; total: number } | Notification[];
        if (Array.isArray(data)) {
          setNotifications(data.slice(0, 5));
        } else if (Array.isArray(data.records)) setNotifications(data.records.slice(0, 5));
        else throw new Error('Notification list is unavailable');
      } else throw new Error('Notification list is unavailable');
    } catch (error) {
      console.error('Failed to fetch latest notifications:', error);
      if (active.current && requestGeneration === generation.current) setError('loadFailed');
    } finally {
      if (active.current && requestGeneration === generation.current) setLoading(false);
    }
  }, []);

  // Toggle dropdown and fetch when opening
  const toggleDropdown = useCallback(() => {
    setInbox(false);
    setOpen((prev) => !prev);
  }, []);
  useEffect(() => {
    if (open) {
      void fetchLatest();
      const refresh = () => void fetchLatest();
      window.addEventListener('aura:sse-connected', refresh);
      return () => window.removeEventListener('aura:sse-connected', refresh);
    } else {
      generation.current++;
      setLoading(false);
    }
    // Delivery can commit after the reconnect snapshot but before the next count frame.
  }, [open, fetchLatest, unreadCount]);

  // Close on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    if (open) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleEscape);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  // Handle notification click — navigate to source or notification center
  const handleNotificationClick = useCallback(
    async (notification: Notification) => {
      setOpen(false);
      const queue = pdaNotificationTarget(notification.sourceType);
      if (queue) {
        const origin = window.location.href;
        const pda = await resolveWarehouseTarget(notification.sourceType, notification.id, queue);
        if (window.location.href !== origin) return;
        const refreshQueue =
          window.location.pathname === pda && notification.sourceType?.startsWith('wms_handoff_');
        const read = notification.isRead
          ? Promise.resolve()
          : fetchResult(`/api/notifications/${notification.id}/read`, { method: 'put' }).catch(() =>
              console.warn('Notification read state could not be saved'),
            );
        if (refreshQueue) {
          // The route is already mounted. Re-read ownership after the read receipt has settled.
          void read.then(() => {
            if (window.location.pathname === pda) window.location.assign(pda);
          });
        } else {
          navigate(pda);
        }
        return;
      }
      if (notification.sourceType && notification.sourceId) {
        // Navigate to the source entity
        const sourceTypeLower = notification.sourceType.toLowerCase();
        navigate(
          `/p/${sourceTypeLower === 'announcement' ? 'announcement_reader' : sourceTypeLower}/view/${notification.sourceId}`,
        );
      } else {
        navigate('/notifications');
      }
    },
    [navigate],
  );

  // Handle mark all read from dropdown
  const handleMarkAllRead = useCallback(async () => {
    if (marking) return;
    setMarking(true);
    setError(null);
    try {
      await onMarkAllRead();
      if (active.current)
        setNotifications((prev) =>
          prev.map((n) => ({ ...n, isRead: true, readAt: new Date().toISOString() })),
        );
    } catch {
      if (active.current) setError('markAllFailed');
    } finally {
      if (active.current) setMarking(false);
    }
  }, [onMarkAllRead, marking]);

  return (
    <div className="relative" ref={dropdownRef} data-testid="notification-dropdown">
      {/* Bell icon button */}
      <button
        ref={triggerRef}
        type="button"
        onClick={toggleDropdown}
        disabled={!hydrated}
        aria-busy={!hydrated}
        aria-expanded={open}
        className="relative flex size-9 items-center justify-center rounded-lg text-text-2 transition-colors hover:bg-hover hover:text-text aria-expanded:bg-hover"
        title={t('notification.center.title')}
        data-testid="notification-bell"
      >
        <BellIcon className="size-5" />
        {pendingCount !== undefined
          ? (pendingCount > 0 || unreadCount > 0) && (
              <span className="bg-accent ring-panel absolute end-1 top-1 size-2 rounded-full ring-2">
                <span className="sr-only">
                  {t('inbox.title')} {pendingCount} · {t('notification.center.title')} {unreadCount}
                </span>
              </span>
            )
          : unreadCount > 0 && (
              <span className="absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-500 px-1 text-xs font-medium text-white shadow-sm">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
      </button>

      {/* Dropdown panel */}
      {open && (
        <div
          className="fixed inset-x-4 top-14 z-50 mt-2 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:top-auto sm:right-0 sm:w-96 dark:border-gray-700 dark:bg-gray-800"
          data-testid="notification-dropdown-panel"
        >
          {pendingCount !== undefined && (
            <div className="border-border flex gap-1 border-b p-2">
              {[false, true].map((tab) => (
                <button
                  type="button"
                  key={String(tab)}
                  aria-pressed={tab === inbox}
                  title={
                    tab && pendingCount > 0
                      ? t('inbox.pendingCount', { count: pendingCount })
                      : undefined
                  }
                  data-testid={tab ? 'inbox-badge' : 'notifications-tab'}
                  onClick={() => setInbox(tab)}
                  className="text-text-2 aria-pressed:bg-accent-weak aria-pressed:text-accent flex-1 rounded-lg py-2 text-sm"
                >
                  {tab ? t('inbox.title') : t('notification.center.title')} ·{' '}
                  {tab ? pendingCount : unreadCount}
                </button>
              ))}
            </div>
          )}
          {inbox ? (
            <InboxHeaderWidget onDismiss={() => setOpen(false)} />
          ) : (
            <>
              {/* Header */}
              <div className="flex items-center justify-between border-b border-gray-200 bg-gray-50 px-4 py-3 dark:border-gray-700 dark:bg-gray-900/50">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                  {t('notification.center.title')}
                  {unreadCount > 0 && (
                    <span className="ml-2 inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800 dark:bg-red-900/30 dark:text-red-400">
                      {t('notification.center.unread_count', { count: String(unreadCount) })}
                    </span>
                  )}
                </h3>
                {unreadCount > 0 && (
                  <button
                    onClick={handleMarkAllRead}
                    disabled={marking}
                    aria-busy={marking}
                    className="text-xs font-medium text-indigo-600 transition-colors hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-300"
                    data-testid="mark-all-read-btn"
                  >
                    {t('notification.center.mark_all_read')}
                  </button>
                )}
              </div>

              {error && (
                <div role="alert" className="border-status-amber bg-status-amber-bg p-3 text-sm">
                  {getLocalizedText(FEEDBACK[error], locale)}
                  <button
                    type="button"
                    onClick={() => void fetchLatest()}
                    className="ms-2 underline"
                  >
                    {getLocalizedText(FEEDBACK.retry, locale)}
                  </button>
                </div>
              )}

              {/* Notification list */}
              <div className="max-h-80 overflow-y-auto">
                {loading ? (
                  <div className="flex items-center justify-center py-8">
                    <div className="h-5 w-5 animate-spin rounded-full border-b-2 border-indigo-600"></div>
                    <span className="ml-2 text-sm text-gray-500">{t('common.loading')}</span>
                  </div>
                ) : error === 'loadFailed' ? null : notifications.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-8 text-gray-400">
                    <BellIcon className="mb-2 h-10 w-10" />
                    <p className="text-sm">{t('notification.center.empty')}</p>
                  </div>
                ) : (
                  notifications.map((notification) => (
                    <button
                      key={notification.id}
                      onClick={() => handleNotificationClick(notification)}
                      className={`w-full border-b border-gray-100 px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-gray-50 dark:border-gray-700/50 dark:hover:bg-gray-700/50 ${
                        !notification.isRead ? 'bg-indigo-50/40 dark:bg-indigo-900/10' : ''
                      }`}
                      data-testid="notification-item"
                    >
                      <div className="flex items-start gap-3">
                        {/* Category icon */}
                        <div className="mt-0.5 flex-shrink-0">
                          {getCategoryIcon(notification.category)}
                        </div>

                        {/* Content */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p
                              className={`truncate text-sm ${
                                !notification.isRead
                                  ? 'font-semibold text-gray-900 dark:text-white'
                                  : 'font-medium text-gray-700 dark:text-gray-300'
                              }`}
                            >
                              {notification.title}
                            </p>
                            {/* Priority dot */}
                            {notification.priority === 'high' && (
                              <span
                                className={`inline-block h-2 w-2 flex-shrink-0 rounded-full ${getPriorityDotClass(notification.priority)}`}
                                title={t('notification.priority.high')}
                              />
                            )}
                          </div>
                          <p
                            className={`mt-0.5 text-xs text-gray-500 dark:text-gray-400 ${
                              notification.sourceType?.startsWith('wms_handoff_')
                                ? 'whitespace-normal [overflow-wrap:anywhere]'
                                : 'truncate'
                            }`}
                          >
                            {notification.content}
                          </p>
                          <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">
                            {formatRelativeTime(notification.createdAt, t)}
                          </p>
                        </div>

                        {/* Unread indicator */}
                        {!notification.isRead && (
                          <span className="mt-2 h-2 w-2 flex-shrink-0 rounded-full bg-indigo-500" />
                        )}
                      </div>
                    </button>
                  ))
                )}
              </div>

              {/* Footer */}
              <div className="border-t border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/50">
                <Link
                  to="/notifications"
                  onClick={() => setOpen(false)}
                  className="block w-full px-4 py-2.5 text-center text-sm font-medium text-indigo-600 transition-colors hover:bg-gray-100 dark:text-indigo-400 dark:hover:bg-gray-700/50"
                  data-testid="view-all-notifications"
                >
                  {t('notification.center.view_all')}
                </Link>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
