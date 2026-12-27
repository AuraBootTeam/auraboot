import { notifyRecordReplay } from '~/shared/services/recordReplay';
import { notifyNamedQueryChanges } from '~/shared/services/namedQueryChanges';
import type { Result } from '~/shared/services/http-client/types';
import { ResultHelper } from '~/utils/type';
import { currentPdaActor, PDA_ACTOR_HEADER, PDA_REPLAY_HEADER, pdaCommandKind, setPdaActor } from './pdaOperationScope';

/**
 * PDA Offline Shell — ServiceWorker registration + auto replay executor (WMS D3).
 *
 * Semantics follow plugins#779 (`inv_pda_offline_queue`):
 *  - The ServiceWorker (public/sw.js) keeps the five PDA page shells reachable
 *    offline and captures enqueue POSTs that fail at the network level into the
 *    `pda-offline-outbox` cache.
 *  - On reconnect this executor drains the outbox (flushing the original
 *    enqueue commands so each capture becomes an auditable queue row), then
 *    sweeps queued rows in order: the stored command is re-executed with the
 *    row's `inv_pq_create_key` as clientRequestId — the platform create_key
 *    idempotency dedups the operator's own retries, while the underlying task
 *    row_version CAS rejects when another device already processed the task
 *    (绝不覆盖他人结果). Outcomes are recorded via inv:pda_mark_replayed /
 *    inv:pda_mark_rejected. The executor itself never touches inventory.
 *
 * Registration failure or unsupported browsers degrade silently (e2e-truth:
 * the shell reports `registered:false` instead of pretending offline works).
 */

const OUTBOX_CACHE = 'pda-offline-outbox';
const ENQUEUE_COMMAND = 'inv:pda_queue_offline';
const MARK_REPLAYED_COMMAND = 'inv:pda_mark_replayed';
const MARK_REJECTED_COMMAND = 'inv:pda_mark_rejected';
const QUEUE_VIEW = 'nq:inv_pda_queue_view';

// Match the explicit offline shell routes in public/sw.js.
export const PDA_SHELL_ROUTES = [
  '/inventory/pda-tasks',
  '/inventory/pda-receive',
  '/inventory/pda-putaway',
  '/inventory/pda-replenishment',
  '/inventory/pda-pick',
  '/inventory/pda-stockcheck',
] as const;

export function isPdaShellPath(pathname: string, search = ''): boolean {
  // A shared detail page is an execution surface only when opened from the PDA.
  if (/^\/p\/inv_replenishment\/view\/[\w-]+$/.test(pathname)) {
    return new URLSearchParams(search).get('pda') === 'replenishment';
  }
  return PDA_SHELL_ROUTES.some((path) => pathname === path || pathname.startsWith(path + '/'));
}

interface OutboxEntry {
  actor?: string;
  commandCode?: string;
  body?: string;
}

export interface PdaOfflineShellStatus {
  serviceWorkerSupported: boolean;
  registered: boolean;
  replaying: boolean;
  lastReplayAt: string | null;
  lastError: string | null;
}

const status: PdaOfflineShellStatus = {
  serviceWorkerSupported: false,
  registered: false,
  replaying: false,
  lastReplayAt: null,
  lastError: null,
};

// Only the retry deadline and actor survive a reload in this tab. Never persist
// server diagnostics, request bodies or credentials in session storage.
const RETRY_WINDOW = 'pda-replay-retry';
function pendingMessage() {
  return document.documentElement.lang.toLowerCase().startsWith('zh')
    ? '服务暂时不可用，回执仍待确认。请勿重复操作，系统将在一分钟后重试。'
    : 'Service unavailable. Receipt pending. Do not repeat the move. Retrying in one minute.';
}

// Deferring a sweep must not block durable enqueue writes.
let cooldown: { actor: string; until: number; error: string } | undefined;

function deferSweep(actor: string, error: string, until = Date.now() + 60_000) {
  const pending = { actor, until, error };
  try {
    sessionStorage.setItem(RETRY_WINDOW, JSON.stringify({ actor, until }));
  } catch {
    // A blocked storage API still allows an in-memory retry.
  }
  cooldown = pending;
  window.setTimeout(() => {
    if (cooldown !== pending || currentPdaActor() !== actor) return;
    cooldown = undefined;
    if (status.lastError === error) status.lastError = null;
    void replayNow('queue-window');
  }, Math.max(0, until - Date.now()));
}

let started = false;
let activeScope: 'warehouse' | 'count' = 'warehouse';
export function startPdaOfflineShell(actor: string, scope: 'warehouse' | 'count' = 'warehouse'): PdaOfflineShellStatus {
  if (typeof window === 'undefined' || !isPdaShellPath(window.location.pathname, window.location.search)) return status;
  if (cooldown && cooldown.actor !== actor) {
    if (status.lastError === cooldown.error) status.lastError = null;
    cooldown = undefined;
  }
  if (!cooldown) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(RETRY_WINDOW) ?? 'null');
      const now = Date.now();
      if (saved?.actor === actor && Number.isSafeInteger(saved.until) && saved.until > now && saved.until <= now + 60_000) {
        status.lastError = pendingMessage();
        deferSweep(actor, status.lastError, saved.until);
      } else if (saved) sessionStorage.removeItem(RETRY_WINDOW);
    } catch {
      // Ignore unreadable tab state.
    }
  }
  activeScope = scope;
  setPdaActor(actor);
  if (started) return status;
  started = true;

  const runWhenOnline = () => {
    if (navigator.onLine) void replayNow('online-event');
  };
  window.addEventListener('online', runWhenOnline);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      // Only the worker controlling this document may request an outbox sweep.
      if (
        event.origin === window.location.origin &&
        navigator.serviceWorker.controller !== null &&
        event.source === navigator.serviceWorker.controller &&
        (event.data as { type?: string } | null)?.type === 'PDA_OUTBOX_STASHED'
      ) {
        void replayNow('sw-outbox-stashed');
      }
    });
  }
  // Late sweep for rows queued while this tab was closed/reloading.
  window.setTimeout(() => {
    if (navigator.onLine) void replayNow('startup');
  }, 3000);

  void registerServiceWorker();

  (window as unknown as Record<string, unknown>).__pdaOfflineShell = {
    status,
    replayNow,
  };
  return status;
}

export function suspendPdaOfflineShell(): void {
  setPdaActor(null);
}

export async function registerServiceWorker(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  status.serviceWorkerSupported = true;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    status.registered = Boolean(reg);
    return status.registered;
  } catch (err) {
    // Honest degradation: no SW, no offline shell claim.
    status.lastError = `serviceWorker register failed: ${String(err)}`;
    return false;
  }
}

/** Drain the offline outbox, then replay queued rows once, in queue order. */
export async function replayNow(trigger: string): Promise<PdaOfflineShellStatus> {
  const actor = currentPdaActor();
  if (
    !actor ||
    typeof window === 'undefined' ||
    !isPdaShellPath(window.location.pathname, window.location.search) ||
    !navigator.onLine ||
    status.replaying
  )
    return status;
  status.replaying = true;
  try {
    const countOnly = activeScope === 'count';
    const drained = await drainOutbox(actor, countOnly);
    if (drained > 0) {
      console.info(
        `[pda-offline] drained ${drained} offline-captured enqueue(s) (trigger=${trigger})`,
      );
    }
    if (currentPdaActor() !== actor) return status;
    if (cooldown?.actor === actor) {
      if (Date.now() < cooldown.until) return status;
      if (status.lastError === cooldown.error) status.lastError = null;
      cooldown = undefined;
    }
    const replayed = await sweepQueue(actor, countOnly);
    if (currentPdaActor() === actor && (replayed.replayed || replayed.rejected)) {
      const codes = countOnly ? ['inv_pda_count_queue'] : ['inv_pda_queue_view', 'inv_pda_home_summary'];
      if (replayed.replayed && !countOnly) codes.push('inv_pda_task_home');
      codes.push(...replayed.changedViews);
      notifyRecordReplay(replayed.targets);
      notifyNamedQueryChanges(codes);
    }
    if (replayed.total > 0) {
      console.info(
        `[pda-offline] sweep (trigger=${trigger}): ${replayed.replayed} replayed, ${replayed.rejected} rejected`,
      );
    }
  } catch (err) {
    status.lastError = String(err);
  } finally {
    status.replaying = false;
  }
  return status;
}

async function executeCommand(
  actor: string,
  command: string,
  body: Record<string, unknown>,
): Promise<Result<Record<string, unknown>>> {
  const { fetchResult } = await import('~/shared/services/http-client/HttpClient');
  const result = await fetchResult<Record<string, unknown>>(
    `/api/meta/commands/execute/${command}`,
    { method: 'post', body, headers: { [PDA_ACTOR_HEADER]: actor, [PDA_REPLAY_HEADER]: '1' } },
  );
  return { ...result, code: String(result.code ?? 'unknown') };
}

function replayRejectionReason(result: Result<unknown>): string {
  if (result.code === '41001') {
    return document.documentElement.lang.toLowerCase().startsWith('zh')
      ? '任务版本冲突，请刷新任务并核对剩余数量。'
      : 'Task version conflict. Refresh the task and check the remaining quantity.';
  }
  const detail = ResultHelper.getErrorDetail(result);
  return (detail || result.message || result.code || 'Replay rejected').slice(0, 480);
}

async function drainOutbox(actor: string, countOnly: boolean): Promise<number> {
  if (typeof caches === 'undefined') return 0;
  const cache = await caches.open(OUTBOX_CACHE);
  let drained = 0;
  for (const key of await cache.keys()) {
    if (currentPdaActor() !== actor) break;
    const response = await cache.match(key);
    if (!response) continue;
    try {
      const entry: OutboxEntry = await response.json();
      // Captures without trustworthy provenance stay on the device for review.
      if (entry.actor !== actor || !await flushOutboxEntry(entry, actor, countOnly)) continue;
      await cache.delete(key);
      drained += 1;
    } catch (error) {
      console.warn('[pda-offline] retaining a capture for retry', error);
    }
  }
  return drained;
}

async function flushOutboxEntry(entry: OutboxEntry, actor: string, countOnly: boolean): Promise<boolean> {
  const command = String(entry.commandCode ?? '');
  const kind = pdaCommandKind(command);
  if ((countOnly && kind !== 'stockcheck') || !kind || typeof entry.body !== 'string') return false;
  const original: Record<string, unknown> = JSON.parse(entry.body);
  if (currentPdaActor() !== actor || !original || typeof original !== 'object'
      || typeof original.clientRequestId !== 'string' || !original.clientRequestId) return false;
  if (command === ENQUEUE_COMMAND) return (await executeCommand(actor, command, original)).code === '0';

  if (kind === 'replenishment' && !isReplenishmentSnapshot(original)) return false;
  const captureCommand = command === 'inv:submit_blind_stock_count'
    ? 'inv:pda_queue_count_submit' : 'inv:pda_queue_count_record';
  const enqueue = await executeCommand(actor, countOnly ? captureCommand : ENQUEUE_COMMAND, {
    clientRequestId: original.clientRequestId + ':pda-enqueue',
    payload: {
      ...(countOnly ? {} : { inv_pq_kind: kind, inv_pq_command: command }),
      inv_pq_target_pid: String(original.targetRecordPid ?? ''),
      inv_pq_payload: JSON.stringify({ $pda: original }),
    },
    operationType: 'CREATE',
  });
  return enqueue.code === '0';
}

// Never infer a physical move or its version from current stock after reconnect.
function isReplenishmentSnapshot(body: Record<string, unknown>): boolean {
  const quantity = (body.payload as { quantity?: unknown } | null)?.quantity;
  return typeof body.targetRecordPid === 'string' && body.targetRecordPid.length > 0
    && typeof body.expectedVersion === 'number' && Number.isSafeInteger(body.expectedVersion)
    && body.expectedVersion >= 0 && String(body.operationType).toLowerCase() === 'update'
    && (typeof quantity === 'number' || typeof quantity === 'string')
    && Number.isFinite(Number(quantity)) && Number(quantity) > 0;
}

interface QueueRow {
  entry_pid: string;
  queued_at: string;
  kind: string;
  command_code: string;
  target_pid: string;
  payload: unknown;
  create_key: string;
  row_version: number;
}

// An acknowledged replay bypasses the page action's normal data-source reload.
// Derive the affected views from the executed command, never the supplied row label.
const operationViews: Record<string, readonly string[]> = {
  receive: ['inv_pda_receive_view', 'inv_arrival_putaway_lines'],
  putaway: ['inv_pda_putaway_view', 'inv_pda_location_lookup'],
  pick: ['inv_pda_pick_view'],
  replenishment: ['inv_pda_replenishment_view'],
  stockcheck: ['inv_pda_stockcheck_view', 'inv_pda_stockcheck_target', 'inv_pda_stockcheck_lines'],
};

async function sweepQueue(actor: string, countOnly: boolean) {
  const targets = new Set<string>();
  const changedViews = new Set<string>();
  const { fetchResult } = await import('~/shared/services/http-client/HttpClient');
  const listed = await fetchResult<{ records?: QueueRow[] }>('/api/datasource/list', {
    method: 'get',
    params: { datasourceId: countOnly ? 'nq:inv_pda_count_queue' : QUEUE_VIEW, format: 'records', status: 'queued' },
  });
  if (Number(listed.code) === 429 && currentPdaActor() === actor) {
    const error = listed.message || 'Too many requests. Refresh receipts in one minute.';
    status.lastError = error;
    deferSweep(actor, error);
    return { total: 0, replayed: 0, rejected: 0, changedViews, targets };
  }
  if (listed.code !== '0') throw new Error(listed.message ?? 'Could not load PDA queue');
  const freshCutoff = Date.now() - 24 * 3600 * 1000;
  const queued = (listed.data?.records ?? [])
    .filter((row) => Date.parse(row.queued_at) >= freshCutoff)
    .sort((a, b) => a.entry_pid.localeCompare(b.entry_pid));

  let replayed = 0;
  let rejected = 0;
  for (const row of queued) {
    if (currentPdaActor() !== actor) break;
    if (countOnly && pdaCommandKind(row.command_code) !== 'stockcheck') continue;
    const outcome = await replayRow(row, actor, countOnly);
    if (outcome === 'deferred') break;
    if (outcome === 'replayed') {
      replayed += 1;
      if (row.target_pid) targets.add(row.target_pid);
      const kind = pdaCommandKind(row.command_code);
      if (kind) for (const view of operationViews[kind] ?? []) changedViews.add(view);
    }
    if (outcome === 'rejected') rejected += 1;
  }
  return { total: queued.length, replayed, rejected, changedViews, targets };
}

async function replayRow(row: QueueRow, actor: string, countOnly: boolean): Promise<'replayed' | 'rejected' | 'skipped' | 'deferred'> {
  const command = row.command_code;
  const kind = pdaCommandKind(command);
  if (!kind || kind === 'queue' || !row.create_key) return 'skipped';
  const snapshot = parsePayload(row.payload);
  let body: Record<string, unknown>;
  if (Object.hasOwn(snapshot, '$pda')) {
    const raw = snapshot.$pda;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'skipped';
    body = raw as Record<string, unknown>;
    if (kind === 'replenishment' && !isReplenishmentSnapshot(body)) return 'skipped';
    if (!body.clientRequestId || (body.targetRecordPid ?? '') !== row.target_pid) return 'skipped';
  } else {
    if (countOnly || kind === 'replenishment') return 'skipped';
    const payload = isEmptyPayload(snapshot) ? await resolveDefaultPayload(row.kind, row.target_pid) : snapshot;
    if (payload === null) return 'skipped';
    body = {
      clientRequestId: row.create_key,
      payload,
      ...(row.target_pid ? { targetRecordPid: row.target_pid, operationType: 'update' } : {}),
    };
  }
  if (currentPdaActor() !== actor) return 'skipped';
  const replay = await executeCommand(actor, command, body);
  if (currentPdaActor() !== actor) return 'skipped';
  if (['401', '419', 'OFFLINE_QUEUED', 'network_error', 'json_parse_error', 'timeout_error'].includes(replay.code)) return 'skipped';

  // Infrastructure failures do not establish a business rejection. Retry the
  // original snapshot and idempotency key before advancing later commands.
  const rolledBack = replay.code === '40900' && replay.context?.errorCode === 'SERIALIZATION_ROLLBACK';
  if (rolledBack || replay.code === '1' || replay.code === '429' || Number(replay.httpStatus) >= 500) {
    const error = pendingMessage();
    status.lastError = error;
    deferSweep(actor, error);
    return 'deferred';
  }
  const accepted = replay.code === '0';
  const outcome = countOnly
    ? (accepted ? 'inv:pda_count_replayed' : 'inv:pda_count_rejected')
    : (accepted ? MARK_REPLAYED_COMMAND : MARK_REJECTED_COMMAND);
  const marked = await executeCommand(actor, outcome, {
    payload: accepted ? { inv_pq_replayed_at: new Date().toISOString() }
      : { inv_pq_reject_reason: replayRejectionReason(replay) },
    targetRecordPid: row.entry_pid,
    operationType: 'update',
    expectedVersion: row.row_version,
  });
  return marked.code !== '0' ? 'skipped' : accepted ? 'replayed' : 'rejected';
}

/** Payload-less rows: re-derive from the live task so replay stays truthful. */
async function resolveDefaultPayload(
  kind: string,
  targetPid: string,
): Promise<Record<string, unknown> | null> {
  if (kind === 'receive' || kind === 'stockcheck') return {};
  if (kind === 'putaway' && targetPid) {
    const { fetchResult } = await import('~/shared/services/http-client/HttpClient');
    const task = await fetchResult<Record<string, unknown>>(
      `/api/dynamic/inv_putaway_task/${targetPid}`,
      { method: 'get' },
    );
    const row = (task.data ?? {}) as Record<string, unknown>;
    const qty = row.inv_pt_remaining_qty ?? row.inv_pt_required_qty;
    const loc = row.inv_pt_suggested_location_id;
    if (qty != null && loc) {
      return { inv_pt_confirm_qty: qty, inv_pt_target_location_id: loc };
    }
  }
  return null;
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isEmptyPayload(payload: Record<string, unknown>): boolean {
  return Object.keys(payload).length === 0;
}
