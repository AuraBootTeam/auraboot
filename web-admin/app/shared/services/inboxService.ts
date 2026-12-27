/**
 * Unified Inbox Service — API client for /api/inbox endpoints.
 *
 * Data source: ab_inbox_item table via InboxController.
 * Used by InboxBadge, InboxDropdown, and UnifiedInboxPage.
 *
 * @since 6.4.0
 */

import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper, type Result } from '~/utils/type';

export interface InboxItem {
  id: number;
  tenantId: number;
  userId: number;
  itemType: string; // 'approval' | 'task' | 'mention' | 'ai_suggestion' | 'alert' | 'assignment'
  title: string;
  subtitle?: string;
  priority: string; // 'low' | 'normal' | 'high' | 'urgent'
  status: string; // 'pending' | 'acted' | 'dismissed' | 'expired' | 'closed'
  sourceType?: string; // 'bpm' | 'im' | 'command' | 'ai' | 'notification'
  sourceId?: string;
  modelCode?: string;
  sourceModel?: string;
  recordPid?: string;
  sourceRecordPid?: string;
  cardPayload?: string; // JSON string
  cardData?: Record<string, unknown>;
  actionTaken?: string;
  actedAt?: string;
  deepLink?: string;
  isRead: boolean;
  readAt?: string;
  createdAt: string;
  expiresAt?: string;
  clientItemId?: string;
}

export interface InboxPage {
  records: InboxItem[];
  total: number;
  current: number;
  size: number;
  pages: number;
}

// ---------------------------------------------------------------------------
// Contract anchoring (2026-11-14 pilot): the handwritten view types above stay
// the public surface of this module, but the backend OpenAPI contract is now
// wired in so drift fails the build instead of surfacing at runtime:
//  - fetchResult generics use the generated contract types;
//  - AssertContractKeys fails to compile if a field the view promises stops
//    existing in the contract (renamed / removed upstream).
// ---------------------------------------------------------------------------
import type { components as InternalApi } from '~/generated/internal-api/schema';

export type ContractInboxItem = InternalApi['schemas']['InboxItemResponse'];
export type ContractInboxPage = InternalApi['schemas']['IPageInboxItemResponse'];
export type ContractUnreadSummary = InternalApi['schemas']['UnreadSummary'];

type AssertContractKeys<T, K extends keyof T & string> = K;
// NOTE: the view also carries `recordPid`, which the generated contract does
// NOT expose (scan gap or legacy) — the guard caught this on first wiring.
// Verify before relying on it; do not add it back to the guard list until
// the contract carries it.
type _InboxItemFieldsExist = AssertContractKeys<ContractInboxItem,
  'id' | 'itemType' | 'title' | 'priority' | 'status' | 'isRead' | 'createdAt'
  | 'subtitle' | 'sourceType' | 'sourceId' | 'sourceRecordPid'
  | 'cardPayload' | 'cardData' | 'actionTaken' | 'actedAt' | 'deepLink'
  | 'readAt' | 'expiresAt' | 'clientItemId' | 'sourceModel' | 'modelCode'>;
type _InboxPageFieldsExist = AssertContractKeys<ContractInboxPage,
  'records' | 'total' | 'current' | 'size' | 'pages'>;

export interface UnreadSummary {
  [key: string]: number;
}

const BASE = '/api/inbox';

function requireSuccess<T>(result: Result<T>): T | null {
  if (!ResultHelper.isSuccess(result)) {
    throw new Error(result.message || 'Inbox request failed');
  }
  return result.data;
}

function requireData<T>(result: Result<T>): T {
  const data = requireSuccess(result);
  if (data == null) throw new Error('Inbox response is missing data');
  return data;
}

function notifyInboxChanged(count?: number): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('aura:inbox-update', {
      detail: { type: 'inbox', ...(count == null ? {} : { count }) },
    }));
  }
}

/**
 * List inbox items with optional filters.
 */
export async function listInboxItems(params: {
  /** Set false for previews that only consume records. Total will be -1. */
  includeTotal?: boolean;
  itemType?: string;
  status?: string;
  pageNum?: number;
  pageSize?: number;
}): Promise<InboxPage> {
  const result = await fetchResult<ContractInboxPage>(BASE, {
    method: 'get',
    params,
  });
  // Contract→view boundary: the contract types everything optional; the
  // backend always materializes these fields (asserted above via
  // AssertContractKeys), so the view cast documents that promise.
  return requireData(result) as InboxPage;
}

/**
 * Get unread counts grouped by item type.
 */
export async function getUnreadSummary(): Promise<UnreadSummary> {
  const result = await fetchResult<ContractUnreadSummary>(`${BASE}/unread-summary`, {
    method: 'get',
  });
  return requireData(result) as UnreadSummary;
}

/**
 * Get total unread count (for badge).
 */
export async function getUnreadCount(): Promise<number> {
  const result = await fetchResult<number>(`${BASE}/unread-count`, {
    method: 'get',
  });
  const count = requireData(result);
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
    throw new Error('Inbox unread count is invalid');
  }
  return count;
}

/** Pending business work is independent from whether its reminder was read. */
export async function getPendingCount(): Promise<number> {
  const result = await fetchResult<number>(`${BASE}/pending-count`, { method: 'get' });
  const count = requireData(result);
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new Error('Inbox pending count is invalid');
  return count;
}

/**
 * Get single inbox item detail.
 */
export async function getInboxItem(id: number): Promise<InboxItem | null> {
  const result = await fetchResult<InboxItem>(`${BASE}/${id}`, {
    method: 'get',
  });
  return requireSuccess(result);
}

/**
 * Get full approval detail for a BPM task inbox item.
 */
export async function getApprovalDetail(id: number): Promise<any> {
  const result = await fetchResult<any>(`${BASE}/${id}/approval-detail`, {
    method: 'get',
  });
  return requireSuccess(result);
}

/**
 * Mark a single item as read.
 */
export async function markRead(id: number): Promise<void> {
  const result = await fetchResult(`${BASE}/${id}/read`, { method: 'put' });
  requireSuccess(result);
  notifyInboxChanged();
}

/**
 * Mark all items as read.
 */
export async function markAllRead(): Promise<void> {
  const result = await fetchResult(`${BASE}/read-all`, { method: 'put' });
  requireSuccess(result);
  notifyInboxChanged(0);
}

/**
 * Mark item as acted with an action.
 */
export async function markActed(id: number, action: string, comment?: string): Promise<void> {
  const result = await fetchResult(`${BASE}/${id}/act`, {
    method: 'put',
    params: { action, ...(comment != null ? { comment } : {}) },
  });
  requireSuccess(result);
  notifyInboxChanged();
}

/**
 * Dismiss an item.
 */
export async function dismissItem(id: number): Promise<void> {
  const result = await fetchResult(`${BASE}/${id}/dismiss`, { method: 'put' });
  requireSuccess(result);
  notifyInboxChanged();
}

/**
 * Submit approval action on an inbox item.
 */
export async function submitApprovalAction(
  id: number,
  action: string,
  comment?: string,
): Promise<void> {
  const result = await fetchResult(`${BASE}/${id}/approval-action`, {
    method: 'post',
    params: { action, ...(comment != null ? { comment } : {}) },
  });
  requireSuccess(result);
  notifyInboxChanged();
}

/**
 * Batch approve items.
 */
export async function batchApprove(ids: number[]): Promise<void> {
  const result = await fetchResult(`${BASE}/batch/approve`, { method: 'post', params: { ids } });
  requireSuccess(result);
  notifyInboxChanged();
}

/**
 * Batch reject items.
 */
export async function batchReject(ids: number[], comment: string): Promise<void> {
  const result = await fetchResult(`${BASE}/batch/reject`, { method: 'post', params: { ids, comment } });
  requireSuccess(result);
  notifyInboxChanged();
}

/**
 * Batch mark items as read.
 */
export async function batchMarkRead(ids: number[]): Promise<void> {
  const result = await fetchResult(`${BASE}/batch/read`, { method: 'put', params: { ids } });
  requireSuccess(result);
  notifyInboxChanged();
}
