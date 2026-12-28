import { request } from '../services/reportDesignerService';

type Seal = { runId: string; state: string; pages?: number; revoked?: boolean; error?: string };

// A submission acknowledges the run, not necessarily its checkpoint. Never resubmit a slow job.
export async function awaitSeal<T extends Seal>(initial: T, parent: AbortSignal): Promise<T> {
  if (!initial.runId) throw Error('SEAL_FAILED');
  const controller = new AbortController();
  const signal = controller.signal;
  const cancel = () => controller.abort(Error('SEAL_CANCELLED'));
  parent.throwIfAborted();
  parent.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(Error('SEAL_TIMEOUT')), 30000);
  let job = initial;
  try {
    while (['QUEUED', 'RUNNING', 'WAIT_RETRY'].includes(job.state)) {
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          clearTimeout(id);
          reject(signal.reason);
        };
        const id = setTimeout(() => {
          signal.removeEventListener('abort', stop);
          resolve();
        }, 500);
        signal.addEventListener('abort', stop, { once: true });
      });
      signal.throwIfAborted();
      job = await request<T>('/api/report-runs/' + encodeURIComponent(initial.runId), {
        signal,
        cache: 'no-store',
      });
      signal.throwIfAborted();
      if (job.runId !== initial.runId || job.revoked) throw Error('SEAL_FAILED');
    }
    if (job.state === 'FAILED' && job.error === 'QUERY_RATE_LIMIT') throw Error(job.error);
    if (job.state === 'CANCELLED') throw Error('SEAL_CANCELLED');
    if (
      job.state !== 'SUCCEEDED' ||
      job.revoked ||
      !Number.isInteger(job.pages) ||
      !job.pages ||
      job.pages < 1
    )
      throw Error('SEAL_FAILED');
    return job;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', cancel);
  }
}
