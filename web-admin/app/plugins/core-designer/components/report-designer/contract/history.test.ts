import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { blank } from './grid/commands';
import { newBlockReport } from './blockCommands';
import { empty, record, travel, limit } from './history';
import { readBackup, writeBackup } from './draftBackup';
import { useRecovery } from './Workbench';

const auth = vi.hoisted(() => ({ user: { pid: 'author', tenantId: 'one' }, impersonation: false }));
vi.mock('~/contexts/AuthContext', () => ({ useAuth: () => auth }));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
  auth.user.tenantId = 'one';
  auth.impersonation = false;
});
const grid = blank('Original', {
  id: 'main',
  source: { kind: 'model', modelCode: 'orders' },
  fields: [{ id: 'region', label: 'Region', type: 'string', nullable: false }],
  grain: ['region'],
  filters: [],
  orderBy: [],
});
const block = newBlockReport(grid);
const updated = { ...block, title: 'Changed' };
const log = record(record(empty, grid, block, 'import'), block, updated);
const draft = { version: 3, code: 'sales', doc: updated, log, updated: 12345 };
const props = { ...draft, pid: 'report', manage: true, dirty: true };
it('jumps across modes, reverses in order, preserves labels and drops an abandoned branch', () => {
  const moved = travel(log, updated, -2)!;
  expect(moved.doc).toBe(grid);
  expect(moved.log.future.map((s) => s.action)).toEqual(['block', 'import']);
  expect(travel(moved.log, grid, 2)).toEqual({ doc: updated, log });
  const branched = record(moved.log, grid, { ...grid, title: 'New' });
  expect(branched.future).toEqual([]);
  expect(record(branched, grid, grid)).toBe(branched);
  expect(travel(log, updated, -3)).toBeUndefined();
  expect(travel(log, updated, 0.5)).toBeUndefined();
});
it('retains the nearest eighty steps without mutating earlier history', () => {
  let timeline = empty;
  for (let i = 0; i < limit + 4; i++)
    timeline = record(timeline, { ...grid, title: String(i) }, grid);
  expect(timeline.past).toHaveLength(limit);
  expect(travel(timeline, grid, -limit)?.doc.title).toBe('4');
  expect(empty.past).toHaveLength(0);
});
it('round-trips undo and redo stacks and preserves the original server revision', () => {
  const moved = travel(log, updated, -1)!;
  const input = { ...draft, ...moved };
  expect(writeBackup(sessionStorage, 'saved', input)).toBe('saved');
  expect(readBackup(sessionStorage.getItem('saved')!)).toEqual(input);
});
it('drops oversized history before the document and does not overwrite a good copy on storage failure', () => {
  expect(writeBackup(sessionStorage, 'saved', draft, 1)).toBe('limited');
  const good = sessionStorage.getItem('saved')!;
  expect(readBackup(good)).toEqual({ ...draft, log: empty });
  const quota = {
    setItem: (key: string, text: string) => {
      if (text.length > good.length) throw new DOMException('Full', 'QuotaExceededError');
      sessionStorage.setItem(key, text);
    },
  };
  expect(writeBackup(quota, 'saved', draft)).toBe('limited');
  expect(() => writeBackup(quota, 'saved', { ...draft, code: 'longer_than_before' })).toThrow();
  expect(sessionStorage.getItem('saved')).toBe(good);
});
it('rejects broken current records while keeping a usable document with damaged history', () => {
  expect(() => readBackup(JSON.stringify({ ...draft, version: -1 }))).toThrow();
  expect(() => readBackup(JSON.stringify({ ...draft, doc: {} }))).toThrow();
  expect(readBackup(JSON.stringify({ ...draft, log: { past: [{}], future: [] } }))).toEqual({
    ...draft,
    log: empty,
  });
});
it('flushes the most recent edit on immediate unmount and cancels pending writes on save', () => {
  vi.useFakeTimers();
  const hook = renderHook((doc: typeof block) => useRecovery({ ...props, doc }), {
    initialProps: block,
  });
  hook.rerender(updated);
  hook.unmount();
  const key = sessionStorage.key(0)!;
  expect(readBackup(sessionStorage.getItem(key)!).doc.title).toBe('Changed');
  sessionStorage.clear();
  const saved = renderHook(() => useRecovery(props));
  act(() => saved.result.current.clear());
  act(() => vi.advanceTimersByTime(500));
  saved.unmount();
  expect(sessionStorage.length).toBe(0);
});
it('pauses backups until a recovery decision and isolates tenant and impersonation contexts', () => {
  vi.useFakeTimers();
  renderHook(() => useRecovery(props)).unmount();
  const saved = renderHook(() => useRecovery({ ...props, doc: block }));
  expect(saved.result.current.entry?.doc.title).toBe('Changed');
  act(() => vi.advanceTimersByTime(500));
  saved.unmount();
  expect(readBackup(sessionStorage.getItem(sessionStorage.key(0)!)!).doc.title).toBe('Changed');
  auth.user.tenantId = 'two';
  const next = renderHook(() => useRecovery({ ...props, dirty: false }));
  expect(next.result.current.entry).toBeUndefined();
  next.unmount();
  auth.impersonation = true;
  renderHook(() => useRecovery(props)).unmount();
  auth.impersonation = false;
  renderHook(() => useRecovery({ ...props, manage: false })).unmount();
  expect(sessionStorage.length).toBe(1);
});
