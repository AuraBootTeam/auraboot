import '../report-controls.css';
import { useState, useEffect, useRef } from 'react';
import { useLabel, buttonClass } from './GridSetup';

const stages = ['authorize', 'connection', 'query', 'verify', 'recheck'] as const;
export type Stages = Record<(typeof stages)[number], number>;

// Only numeric durations from this job are displayed. Never echo arbitrary headers.
export function parseDownloadTiming(header: string | null): Stages | undefined {
  const result: Partial<Stages> = {};
  for (const item of header?.split(',') ?? []) {
    const match = /^\s*(\w+);dur=(\d+(?:\.\d{1,3})?)\s*$/.exec(item);
    if (!match) continue;
    const key = stages.find((k) => k === match[1]);
    if (!key) continue;
    if (result[key] != null || !Number.isFinite(Number(match[2]))) return;
    result[key] = Number(match[2]);
  }
  if (stages.every((key) => result[key] != null)) return result as Stages;
}

export function failureKind(status: number) {
  if ([401, 403, 404].includes(status)) return 'access';
  if (status === 410) return 'expired';
  if (status === 409) return 'changed';
  return 'retry';
}

// Use the server's sealed revision name on both verified blob and native downloads.
export function artifactName(header: string | null, job: DownloadJob) {
  const encoded = /filename\*=utf-8''([^;]+)/i.exec(header ?? '')?.[1];
  if (encoded) {
    try {
      const name = decodeURIComponent(encoded.trim());
      if (
        /^[\p{L}\p{N} _()-]+\.(xlsx|json|pdf)$/u.test(name) &&
        name.endsWith('.' + job.format) &&
        name.length <= 160
      )
        return name;
    } catch {
      /* Invalid RFC 5987 encoding. */
    }
  }
  return 'report-v' + job.revision + '-' + job.jobId + '.' + job.format;
}
type DownloadJob = {
  jobId: string;
  format: string;
  revision: number;
  expiresAt: string;
  revoked: boolean;
  bytes?: number;
  checksum?: string;
  queueMs?: number;
  processingMs?: number;
};
export const available = (j: DownloadJob) => !j.revoked && Date.parse(j.expiresAt) > Date.now();
export type Transfer = { server?: Stages; first: number; body: number; client: number };
export function DownloadDiagnostics({ job, transfer }: { job: DownloadJob; transfer?: Transfer }) {
  const t = useLabel();
  const [expanded, set] = useState(false);
  type Row = [string, number | undefined];
  function panel(label: string, rows: Row[]) {
    const peak = Math.max(0, ...rows.map(([, n]) => n ?? 0));
    if (rows.every(([, n]) => n == null)) return null;
    return (
      <span className="mt-3 block">
        <span className="mb-1 block font-medium text-slate-900">{label}</span>
        {rows.map(
          ([name, value]) =>
            value != null && (
              <span
                key={name}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 py-0.5"
              >
                <span>{name}</span>
                <span className="font-mono tabular-nums">{Number(value.toFixed(3))} ms</span>
                <span
                  aria-hidden
                  className="col-span-2 mt-1 h-1 overflow-hidden rounded-full bg-slate-200"
                >
                  <span
                    className="block h-full rounded-full bg-blue-600"
                    style={{ width: (peak > 0 ? (100 * Math.max(0, value)) / peak : 0) + '%' }}
                  />
                </span>
              </span>
            ),
        )}
      </span>
    );
  }
  const server = transfer?.server;
  return (
    <span
      className="mt-1 block max-w-full text-xs text-slate-600"
      data-testid="download-diagnostics"
    >
      <button
        type="button"
        className="cursor-pointer text-blue-700 underline"
        aria-expanded={expanded}
        onClick={() => set(!expanded)}
      >
        {t('下载诊断', 'Download diagnostics')}
      </button>
      {expanded && (
        <span className="mt-2 block max-w-md rounded-lg border border-slate-200 bg-slate-50 p-3 text-left leading-5">
          <span className="flex flex-wrap items-center justify-between gap-x-2">
            <span>{t('任务编号', 'Job ID')}</span>
            <span>
              v{job.revision} · {job.bytes} B
            </span>
          </span>
          <span className="block font-mono break-all select-all">{job.jobId}</span>
          {panel(t('生成文件', 'File generation'), [
            [t('排队', 'Queue'), job.queueMs],
            [t('处理（含重试）', 'Processing incl. retries'), job.processingMs],
          ])}
          {transfer &&
            panel(t('下载与核验', 'Download and verification'), [
              [t('等待响应头', 'Awaiting headers'), transfer.first],
              [t('读取文件', 'Body transfer'), transfer.body],
              [t('客户端核验', 'Client verification'), transfer.client],
            ])}
          {server &&
            panel(t('等待响应头中的服务端耗时', 'Server stages within header wait'), [
              [t('读取前鉴权', 'Initial access'), server.authorize],
              [t('文件连接等待', 'Artifact connection'), server.connection],
              [t('文件查询', 'Artifact query'), server.query],
              [t('解封与校验', 'Decrypt and verify'), server.verify],
              [t('权限复验', 'Access recheck'), server.recheck],
            ])}
          {transfer && !server && (
            <span>{t('未收到完整服务端计时。', 'Incomplete server timings.')}</span>
          )}
          <span className="mt-2 block text-slate-500">
            {t('各组内最长耗时显示为满条。', 'Bars are scaled to the longest stage in each group.')}
          </span>
        </span>
      )}
    </span>
  );
}
export async function verifyExport(bytes: ArrayBuffer, expected: string) {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  const actual = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return actual === expected;
}

export function ReaderFile({ job, history = false }: { job: DownloadJob; history?: boolean }) {
  const [transfer, trace] = useState<Transfer>();
  const [retry, offer] = useState(false);
  const [blocked, block] = useState(false);
  const testid = history ? 'history-download' : 'reader-download';

  const t = useLabel();
  const [message, notify] = useState('');
  const [busy, wait] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  const url = '/api/report-artifacts/' + encodeURIComponent(job.jobId) + '/content';
  const label =
    (retry
      ? t('重新下载 ', 'Download again ')
      : history
        ? t('下载文件 ', 'Download file ')
        : t('下载 ', 'Download ')) + job.format.toUpperCase();
  // Preserve native streaming for large files and clients without Web Crypto.
  if (!job.bytes || job.bytes > 32 * 1024 * 1024 || !job.checksum || !globalThis.crypto?.subtle)
    return (
      <a download href={url} data-testid={testid} className="underline">
        {label}
      </a>
    );
  const checksum = job.checksum;
  async function save() {
    if (active.current || blocked) return;
    trace(undefined);
    if (!available(job)) {
      block(true);
      notify(t('结果已失效，请重新查询。', 'Result unavailable. Run the query again.'));
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    wait(true);
    notify(t('正在下载…', 'Downloading…'));
    const deadline = window.setTimeout(() => controller.abort('timeout'), 60000);
    try {
      const start = performance.now();
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      if (controller.signal.aborted) throw Error();
      const headersAt = performance.now();
      if (!response.ok) {
        const kind = failureKind(response.status);
        if (kind === 'retry') throw Error();
        block(true);
        notify(
          kind === 'access'
            ? t('无权下载，请联系报表负责人。', 'Access denied. Contact the report owner.')
            : kind === 'expired'
              ? t('文件已失效，请重新查询。', 'File unavailable. Run the query again.')
              : t('任务状态已变化，请刷新任务。', 'Job changed. Refresh tasks.'),
        );
        return;
      }
      const same = response.headers.get('X-Report-Job') === job.jobId;
      const server = parseDownloadTiming(response.headers.get('Server-Timing'));
      notify(t('正在核验文件…', 'Verifying file…'));
      const bytes = await response.arrayBuffer();
      const downloaded = performance.now();
      if (
        !same ||
        bytes.byteLength !== job.bytes ||
        !(await verifyExport(bytes, checksum)) ||
        !available(job)
      ) {
        block(true);
        notify(
          t(
            '文件失效或核验未通过，已停止保存，请重新导出。',
            'Invalid or expired file. Save blocked. Export again.',
          ),
        );
        return;
      }
      if (controller.signal.aborted) throw Error();
      const verified = performance.now();
      trace({
        server,
        first: headersAt - start,
        body: downloaded - headersAt,
        client: verified - downloaded,
      });
      offer(true);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(
        new Blob([bytes], {
          type: response.headers.get('Content-Type') ?? 'application/octet-stream',
        }),
      );
      link.download = artifactName(response.headers.get('Content-Disposition'), job);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      notify(
        t('下载 ', 'Transfer ') +
          Math.round(downloaded - start) +
          ' ms · ' +
          t('核验 ', 'Verified in ') +
          Math.ceil(verified - downloaded) +
          ' ms',
      );
    } catch {
      if (!controller.signal.aborted || controller.signal.reason === 'timeout') {
        offer(true);
        notify(
          t(
            '下载中断，可重新下载原文件。',
            'Download interrupted. Download the original file again.',
          ),
        );
      }
    } finally {
      window.clearTimeout(deadline);
      active.current = undefined;
      wait(false);
    }
  }
  return (
    <>
      {history ? (
        <a
          className={buttonClass}
          download
          href={blocked ? undefined : url}
          data-testid={testid}
          aria-disabled={busy || blocked}
          onClick={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {label}
        </a>
      ) : (
        <button
          type="button"
          className="report-reader-primary rounded-md px-3 py-2 font-medium disabled:opacity-60"
          disabled={busy || blocked}
          data-testid={testid}
          onClick={() => void save()}
        >
          {label}
        </button>
      )}
      <span className="text-sm empty:hidden" data-testid="reader-verification" aria-live="polite">
        {message}
      </span>
      <DownloadDiagnostics job={job} transfer={transfer} />
    </>
  );
}
