import { useEffect, useState } from 'react';
import { useSmartText } from '~/utils/i18n';
import { request } from '../services/reportDesignerService';
import type { ReportDocument } from './report';

type Job = {
  jobId: string;
  state: 'QUEUED' | 'RUNNING' | 'PAUSED' | 'INTERRUPTED' | 'FAILED' | 'READY';
  rows: number;
  parts: number;
  expiresAt: number;
};
const api = '/api/report-detail-exports/';
export function DetailExport({
  doc,
  pid,
  params,
}: {
  doc: ReportDocument;
  pid: string;
  params: Record<string, unknown>;
}) {
  const t = useSmartText();
  const sources = doc.datasets.filter((ds) => ds.source.kind === 'namedQuery');
  const [dataset, setDataset] = useState(sources[0]?.id ?? '');
  const [available, setAvailable] = useState(false);
  const [job, setJob] = useState<Job>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const key = 'report-export:' + pid;
  const active = job?.state === 'RUNNING' || job?.state === 'QUEUED';
  useEffect(() => {
    let live = true;
    void request<boolean>(api + 'available')
      .then(async (enabled) => {
        if (!live || !enabled) return;
        setAvailable(true);
        const saved = sessionStorage.getItem(key);
        if (saved) {
          try {
            const restored = await request<Job>(api + saved);
            if (live) setJob(restored);
          } catch {
            if (live) sessionStorage.removeItem(key);
          }
        }
      })
      .catch(() => {
        if (live) setAvailable(false);
      });
    return () => {
      live = false;
    };
  }, [key]);
  useEffect(() => {
    if (!job || !active || busy) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const status = await request<Job>(api + job.jobId);
        if (live) {
          setJob(status);
          setError(false);
        }
      } catch {
        if (live) setError(true);
      }
    }, 600);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, job, busy]);
  if (!available || !sources.length || !doc.policy.formats.includes('json')) return null;
  async function send(action: 'start' | 'resume' | 'pause' | 'delete' | 'refresh') {
    setBusy(true);
    setError(false);
    try {
      const url = api + job?.jobId;
      if (action === 'delete') {
        await request(url, { method: 'DELETE' });
        sessionStorage.removeItem(key);
        setJob(undefined);
        return;
      }
      const next =
        action === 'start'
          ? await request<Job>(
              '/api/report-definitions/' +
                encodeURIComponent(pid) +
                '/datasets/' +
                encodeURIComponent(dataset) +
                '/exports',
              {
                method: 'POST',
                body: JSON.stringify(
                  Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '')),
                ),
              },
            )
          : action === 'refresh'
            ? await request<Job>(url)
            : await request<Job>(url + '/' + action, { method: 'POST', body: '{}' });
      sessionStorage.setItem(key, next.jobId);
      setJob(action === 'resume' ? { ...next, state: 'QUEUED' } : next);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const labels = {
    QUEUED: t({ zh: '排队中', en: 'Queued' }),
    RUNNING: t({ zh: '导出中', en: 'Exporting' }),
    PAUSED: t({ zh: '已暂停', en: 'Paused' }),
    FAILED: t({ zh: '导出失败', en: 'Failed' }),
    READY: t({ zh: '可下载', en: 'Ready' }),
    INTERRUPTED: t({ zh: '已中断', en: 'Interrupted' }),
  };
  const button = 'rounded border px-3 py-1.5 text-blue-800 disabled:opacity-50';
  return (
    <div
      className="flex flex-wrap items-center gap-3 border-t pt-3 text-sm"
      data-testid="detail-export"
    >
      <strong>{t({ zh: '明细导出', en: 'Detail export' })}</strong>
      {!job ? (
        <>
          <select
            aria-label={t({ zh: '导出数据集', en: 'Export dataset' })}
            className="rounded border p-1.5"
            value={dataset}
            onChange={(e) => setDataset(e.target.value)}
          >
            {sources.map((ds, i) => (
              <option key={ds.id} value={ds.id}>
                {doc.measures
                  .filter((m) => m.dataset === ds.id)
                  .map((m) => m.label)
                  .join(' / ') || t({ zh: '数据集', en: 'Dataset' }) + ' ' + (i + 1)}
              </option>
            ))}
          </select>
          <button className={button} disabled={busy} onClick={() => void send('start')}>
            {t({ zh: '导出 JSON', en: 'Export JSON' })}
          </button>
        </>
      ) : (
        <>
          <span role="status">
            {labels[job.state]} · {job.rows} {t({ zh: '行', en: 'rows' })}
          </span>
          {job.state === 'READY' ? (
            <a className={button} href={api + job.jobId + '/download'} download="details.json">
              {t({ zh: '下载明细', en: 'Download details' })}
            </a>
          ) : (
            <button
              className={button}
              disabled={busy}
              onClick={() => void send(active ? 'pause' : 'resume')}
            >
              {active ? t({ zh: '暂停', en: 'Pause' }) : t({ zh: '继续导出', en: 'Resume' })}
            </button>
          )}
          {!active && (
            <button className={button} disabled={busy} onClick={() => void send('delete')}>
              {t({ zh: '删除任务', en: 'Delete job' })}
            </button>
          )}
          {error && (
            <button className={button} onClick={() => void send('refresh')}>
              {t({ zh: '刷新', en: 'Refresh' })}
            </button>
          )}
        </>
      )}
      {error && (
        <span role="alert">
          {t({
            zh: '操作未完成，请检查权限和任务有效期。',
            en: 'Check your access and job expiry.',
          })}
        </span>
      )}
    </div>
  );
}
