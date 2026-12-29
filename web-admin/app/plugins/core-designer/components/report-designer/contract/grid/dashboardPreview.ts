import { request } from '../../services/reportDesignerService';
import { awaitSeal } from '../awaitSeal';
import type { Board } from '../charts/model';
import type { Plan } from './PaperPanel';
import { api, postOptions, type RunInput, type Task } from './runTasks';

// RunLedger resolves the same key and payload to the same job before admission.
// Replay only a stalled transport, never an HTTP error or a pending job.
async function read<T>(url: string, parent: AbortSignal, options: RequestInit = {}): Promise<T> {
  for (const budget of [1800, 30000]) {
    parent.throwIfAborted();
    const deadline = new AbortController();
    const signal = AbortSignal.any([parent, deadline.signal]);
    const timer = setTimeout(() => deadline.abort(), budget);
    try {
      const value = await request<T>(url, { ...options, signal, cache: 'no-store' });
      signal.throwIfAborted();
      return value;
    } catch (error) {
      if (parent.aborted || !deadline.signal.aborted) throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw Error('SEAL_TIMEOUT');
}

export type InitialBoard = Promise<Board | undefined>;

export async function dashboardPreview(
  url: string,
  input: RunInput,
  opening: boolean,
  signal: AbortSignal,
) {
  const initial = await read<Task>(url, signal, postOptions(input, opening));
  const job = await awaitSeal(initial, signal);
  const base = api + '/' + job.runId;
  // Share this one run-scoped read across mount effects. Never display it
  // until the matching page has also passed the reader's access checks.
  const board = read<Board>(base + '/charts', signal).catch(() => undefined);
  const plan = await read<Plan>(base + '/pages/1', signal);
  return { job, board, plan };
}
