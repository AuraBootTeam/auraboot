import { request } from '../../services/reportDesignerService';

export type Attempt = { number: number; startedAt: string; endedAt?: string; outcome?: string };
export function timings(job: Task, t: (zh: string, en: string) => string, inline = true) {
  return job.queueMs != null && job.processingMs != null ? (
    <span data-testid="export-timing">
      {inline && ' · '}
      {t('排队', 'Queued')} {job.queueMs} ms · {t('处理（含重试）', 'Processing incl. retries')}{' '}
      {job.processingMs} ms
    </span>
  ) : null;
}
export type Task = {
  checksum?: string;
  queueMs?: number;
  processingMs?: number;
  runId: string;
  jobId: string;
  revision: number;
  state: string;
  stage: string;
  format: string;
  attempts: number;
  createdAt: string;
  expiresAt: string;
  sealedAt?: string;
  digest?: string;
  pages?: number;
  bytes?: number;
  revoked: boolean;
  subscriptionId?: string;
  deliveredAt?: string;
  error?: string;
};
export type Delivery = {
  available: boolean;
  departments: string[];
  entries: { channel: string; job_id: string; next_at?: string; state: string; attempts: number }[];
};
export type Schedule = {
  channel: string;
  department?: string;
  weekdaysOnly: boolean;
  holidays: string[];
  upstreams: string[];
  catchUp: boolean;
  waiting: boolean;
  id: string;
  format: string;
  zone: string;
  nextAt?: string;
  paused: boolean;
  cron?: string;
};
export const api = '/api/report-runs',
  schedules = '/api/report-schedules/runtime';
export const postOptions = (body?: unknown, opening = false): RequestInit => ({
  method: 'POST',
  headers: {
    'Idempotency-Key': crypto.randomUUID(),
    ...(opening ? { Prefer: 'coalesce-open' } : {}),
  },
  body: JSON.stringify(body),
});
export const post = <T,>(url: string, body?: unknown, opening = false) =>
  request<T>(url, postOptions(body, opening));
export const pending = (j: Task) => ['RUNNING', 'QUEUED', 'WAIT_RETRY'].includes(j.state);
export const stamp = (v: string) => new Date(v).toLocaleString();

export type RunAction = (action: () => Promise<unknown>, keepResult?: boolean) => Promise<void>;
export type RunInput = {
  publication?: number;
  pid: string;
  revision: number;
  parameters: unknown;
  options: unknown;
};
