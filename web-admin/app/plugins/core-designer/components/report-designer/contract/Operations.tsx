import { JobQueue } from './JobQueue';
import { useState } from 'react';
import { request } from '../services/reportDesignerService';
import { buttonClass, useLabel } from './grid/GridSetup';

type Stats = {
  jobs: number;
  pending: number;
  failures: number;
  slow: number;
  p95: number;
  bytes: number;
  hits: number;
};
type Monitor = {
  active: number;
  running: number;
  slow: { title: string; format: string; state: string; duration: number; created_at: string }[];
  partitions: { state: string; total: number; bytes: number; retries: number; expiry: string }[];
  errors: { id: string; error_code: string; attempt: number; created_at: string }[];
};
const api = '/api/report-operations';
export function Operations({ pid }: { pid?: string }) {
  const t = useLabel();
  const [data, set] = useState<Stats | Monitor>(),
    [error, fail] = useState(false),
    [busy, pending] = useState(false);
  async function load(id?: string) {
    pending(true);
    fail(false);
    try {
      if (id) await request(api + '/failures/' + id, { method: 'DELETE' });
      set(
        pid
          ? await request<Stats>('/api/report-runs/statistics?pid=' + encodeURIComponent(pid))
          : await request<Monitor>(api),
      );
    } catch {
      set(undefined);
      fail(true);
    } finally {
      pending(false);
    }
  }
  return (
    <section
      data-testid={pid ? 'my-stats' : 'report-operations'}
      className="min-w-0 space-y-2 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void load()}>
          {pid
            ? t('我的运行统计', 'My run statistics')
            : t('运行与加工监控', 'Run and preparation monitor')}
        </button>
        {data && (
          <button type="button" className={buttonClass} onClick={() => set(undefined)}>
            {t('收起', 'Collapse')}
          </button>
        )}
        {error && (
          <span role="alert">
            {t('操作失败，请检查权限并刷新', 'Operation failed. Check access and refresh.')}
          </span>
        )}
      </div>
      {data && 'jobs' in data && (
        <p role="status">
          {t('过去 24 小时', 'Last 24 hours')} · {t('任务', 'Jobs')} {data.jobs} ·{' '}
          {t('待完成', 'Pending')} {data.pending} · {t('失败', 'Failed')} {data.failures} · &gt;6s{' '}
          {data.slow} · P95 {data.p95} ms · {data.bytes} B · {t('复用', 'Reused')}{' '}
          <strong data-testid="reuse-count">{data.hits}</strong>
        </p>
      )}
      {data && 'active' in data && (
        <div className="space-y-2 rounded-lg border bg-slate-50 p-3">
          <JobQueue />
          <p>
            {t('租户未完成任务', 'Tenant pending jobs')} {data.active}/32 · {t('执行中', 'Running')}{' '}
            {data.running}/2
          </p>
          <h4 className="font-semibold">
            {t(
              '过去 24 小时耗时超过 6 秒的任务（含排队）',
              'Jobs over 6s including queue time in 24h',
            )}{' '}
            · {data.slow.length}
          </h4>
          {data.slow.map((j, i) => (
            <p key={i}>
              {new Date(j.created_at).toLocaleString()} · {j.title} · {j.format} · {j.state} ·{' '}
              {j.duration} ms
            </p>
          ))}
          <h4 className="font-semibold">{t('我的加工分区', 'My preparation partitions')}</h4>
          {!data.partitions.length && <p>{t('暂无有效分区', 'No active partitions')}</p>}
          {data.partitions.map((p) => (
            <p key={p.state}>
              {p.state} × {p.total} · {p.bytes} B · {t('重试', 'Retries')} {p.retries} ·{' '}
              {t('最早到期', 'First expiry')} {new Date(p.expiry).toLocaleString()}
            </p>
          ))}
          {data.errors.map((e) => (
            <div key={e.id}>
              {new Date(e.created_at).toLocaleString()} · {e.error_code} × {e.attempt}{' '}
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      t(
                        '清除失败记录？请随后重新运行原流水线。',
                        'Clear failure? Run the original pipeline again afterwards.',
                      ),
                    )
                  )
                    void load(e.id);
                }}
              >
                {t('清除失败记录', 'Clear failure')}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
