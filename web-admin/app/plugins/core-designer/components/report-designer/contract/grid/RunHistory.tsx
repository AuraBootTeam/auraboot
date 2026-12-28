import { ReaderFile, available } from './DownloadDiagnostics';
import { Expiry, remaining } from '../Expiry';
import { request } from '../../services/reportDesignerService';
import { buttonClass, useLabel } from './GridSetup';

import {
  type Task,
  type Attempt,
  type RunAction,
  stamp,
  timings,
  api,
  pending,
  post,
} from './runTasks';

export function RunHistory({
  jobs,
  labels,
  unavailable,
  audit,
  inspect,
  act,
  preview,
  exportable,
}: {
  jobs: Task[];
  labels: Record<string, string>;
  unavailable: string;
  audit?: { id: string; list: Attempt[] };
  inspect: (a: { id: string; list: Attempt[] } | undefined) => void;
  act: RunAction;
  preview: (job: Task, page?: number) => Promise<void>;
  exportable: boolean;
}) {
  const t = useLabel();
  return (
    <div className="max-h-96 divide-y overflow-auto" data-testid="run-history">
      {!jobs.length && <p className="p-2 text-slate-500">{t('暂无运行记录', 'No runs yet')}</p>}
      {jobs.map((j) => (
        <div
          key={j.jobId}
          data-job={j.jobId}
          className="flex flex-wrap items-center justify-between gap-2 py-3"
        >
          <div>
            <b>
              {j.subscriptionId ? t('收件箱 · ', 'Inbox · ') : ''}
              {j.format === 'view' ? t('预览', 'Preview') : j.format.toUpperCase()} · v{j.revision}
            </b>
            <time className="ml-3 text-slate-600">{stamp(j.createdAt)}</time>
            <div className="mt-1 text-xs text-slate-600">
              {!available(j)
                ? j.revoked && remaining(j.expiresAt) > 0
                  ? t('已撤销', 'Revoked')
                  : t('已过期', 'Expired')
                : j.deliveredAt
                  ? t('已送达', 'Delivered')
                  : labels[j.state]}{' '}
              · {t('执行次数 ', 'Attempts ')}
              {j.attempts}
              {timings(j, t)}
              {j.sealedAt && ' · ' + t('封存于 ', 'Sealed ') + stamp(j.sealedAt)}{' '}
              {j.bytes && ' · ' + Math.ceil(j.bytes / 1024) + ' KB'}
              {j.error && (
                <span className="text-red-700">
                  {' '}
                  ·{' '}
                  {j.error === 'QUERY_RATE_LIMIT'
                    ? t(
                        '查询次数过多，请等待一分钟后重试。',
                        'Query limit reached. Retry in one minute.',
                      )
                    : j.error === 'REVISION_CHANGED'
                      ? t('版本已变更，请重新订阅', 'Revision changed. Subscribe again.')
                      : unavailable}
                </span>
              )}
            </div>
            {audit?.id === j.jobId && (
              <div
                className="mt-2 rounded bg-slate-50 p-2 text-xs leading-6"
                data-testid="attempts"
              >
                <div>
                  <Expiry value={j.expiresAt} />
                </div>
                {j.digest && (
                  <div>
                    {t('封存摘要', 'Snapshot digest')} <code>{j.digest.slice(0, 16)}</code>
                  </div>
                )}
                {audit.list.map((a) => (
                  <div key={a.number}>
                    #{a.number}　{stamp(a.startedAt)} →{' '}
                    {a.endedAt ? stamp(a.endedAt) : t('执行中', 'Running')} ·{' '}
                    {a.outcome === 'SUCCEEDED'
                      ? t('成功', 'Completed')
                      : a.outcome === 'LEASE_LOST'
                        ? t('租约中断', 'Lease lost')
                        : a.endedAt
                          ? t('已停止', 'Stopped')
                          : t('等待结果', 'Pending')}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className={buttonClass}
              onClick={() =>
                audit?.id === j.jobId
                  ? inspect(undefined)
                  : act(async () =>
                      inspect({
                        id: j.jobId,
                        list: await request<Attempt[]>('/api/report-jobs/' + j.jobId + '/attempts'),
                      }),
                    )
              }
            >
              {audit?.id === j.jobId ? t('收起详情', 'Hide details') : t('执行详情', 'Run details')}
            </button>
            {available(j) && pending(j) && (
              <button
                className={buttonClass}
                onClick={() =>
                  act(() => post('/api/report-jobs/' + j.jobId + '/cancel?fence=' + j.attempts))
                }
              >
                {t('取消任务', 'Cancel job')}
              </button>
            )}
            {available(j) && j.state === 'SUCCEEDED' && (
              <>
                {j.format === 'view' && (
                  <button className={buttonClass} onClick={() => act(() => preview(j))}>
                    {t('查看封存', 'View snapshot')}
                  </button>
                )}
                {j.bytes && exportable && <ReaderFile key={j.jobId} job={j} history />}
                {j.runId === j.jobId && (
                  <button
                    className={buttonClass}
                    onClick={() => {
                      if (
                        window.confirm(
                          t('撤销本次封存及全部关联文件？', 'Revoke this snapshot and its files?'),
                        )
                      )
                        void act(() => post(api + '/' + j.runId + '/revoke'));
                    }}
                  >
                    {t('撤销结果', 'Revoke result')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
