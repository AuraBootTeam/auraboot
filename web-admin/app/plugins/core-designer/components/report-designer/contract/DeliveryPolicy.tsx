import type { Plan } from './grid/PaperSheet';
import { validWatch, watchCells, testWatch } from './watchCells';
import { useState } from 'react';
import { request } from '../services/reportDesignerService';
import { buttonClass, useLabel, inputClass } from './grid/GridSetup';

export type Options = {
  cell?: string;
  rule?: string;
  limit?: string;
  keep?: number;
  work?: string;
};
export function PolicyEditor({
  value,
  onChange,
  preview,
  once,
}: {
  value: Options;
  onChange: (v: Options) => void;
  preview?: Plan;
  once: boolean;
}) {
  const t = useLabel();
  const cells = value.rule
    ? watchCells(preview?.pages.flatMap((p) => p.lines.flatMap((l) => l.boxes)) ?? [])
    : [];
  const sample = cells.find((c) => c.id === value.cell?.trim());
  const hit = testWatch(value.rule, sample?.raw, value.limit);
  return (
    <details className="basis-full" data-testid="subscription-policy">
      <summary>{t('投递条件、补班与留存', 'Conditions, working days and retention')}</summary>
      <div className="flex flex-wrap gap-2">
        {!once && (
          <label>
            {t('补班日期', 'Working weekends')}{' '}
            <input
              placeholder="2027-01-02, 2027-01-03"
              className={inputClass}
              value={value.work ?? ''}
              onChange={(e) => onChange({ ...value, work: e.target.value })}
            />
          </label>
        )}
        <label>
          {t('文件留存', 'Files')}{' '}
          <select
            className={inputClass}
            value={value.keep ?? 0}
            onChange={(e) => onChange({ ...value, keep: Number(e.target.value) || undefined })}
          >
            <option value={0}>{t('按到期时间', 'Until expiry')}</option>
            {[1, 3].map((n) => (
              <option key={n} value={n}>
                {t('清理时保留最近', 'Keep latest')} {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('投递条件', 'Deliver when')}{' '}
          <select
            className={inputClass}
            data-alert-rule
            value={value.rule ?? ''}
            onChange={(e) => onChange({ ...value, rule: e.target.value || undefined })}
          >
            <option value="">{t('始终', 'Always')}</option>
            <option value="PRESENT">{t('有数值', 'Has value')}</option>
            <option value="GT">{t('大于', 'Above')}</option>
            <option value="LT">{t('小于', 'Below')}</option>
            {!once && (
              <>
                <option value="RISE">{t('连续两次上升', 'Two increases')}</option>
                <option value="FALL">{t('连续两次下降', 'Two decreases')}</option>
              </>
            )}
          </select>
        </label>
        {value.rule && (
          <>
            {cells.length > 0 && (
              <label>
                {t('从当前页选择指标', 'Choose a metric from this page')}
                <select
                  className={inputClass}
                  value={cells.some((c) => c.id === value.cell) ? value.cell : ''}
                  onChange={(e) => onChange({ ...value, cell: e.target.value })}
                >
                  <option value="">{t('请选择或手填 ID', 'Select or enter an ID')}</option>
                  {cells.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.id} · {c.raw}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              {t('唯一数值格 ID', 'Unique numeric cell ID')}{' '}
              <input
                className={inputClass}
                value={value.cell ?? ''}
                onChange={(e) => onChange({ ...value, cell: e.target.value })}
              />
            </label>
            {hit !== undefined && (
              <output data-testid="watch-preview" className="basis-full text-blue-800">
                {t('当前预览试算', 'Preview only')} · {sample?.raw} ·{' '}
                {hit ? t('满足条件', 'Matches') : t('未满足条件', 'No match')}
              </output>
            )}
            <small className="basis-full">
              {t(
                '按运行结果的全部页面核对，展开为多个值的单元格不会触发。',
                'Checked across all pages. Expanded cells with multiple values do not trigger delivery.',
              )}
            </small>
          </>
        )}
        {['GT', 'LT'].includes(value.rule ?? '') && (
          <label>
            {t('阈值', 'Threshold')}{' '}
            <input
              className={inputClass}
              value={value.limit ?? ''}
              onChange={(e) => onChange({ ...value, limit: e.target.value })}
            />
          </label>
        )}
        {!validWatch(value, once) && (
          <p role="status" className="basis-full text-amber-800">
            {once && ['RISE', 'FALL'].includes(value.rule ?? '')
              ? t(
                  '趋势条件需要周期订阅，请切换频率或条件。',
                  'Trends require recurring delivery. Change the frequency or rule.',
                )
              : !value.cell?.trim() || value.cell.trim().length > 128
                ? t(
                    '请选择指标或填写不超过 128 个字符的单元格 ID。',
                    'Select a metric or enter a cell ID of up to 128 characters.',
                  )
                : t(
                    '请填写数字阈值，整数最多 64 位，小数最多 32 位，不含千位分隔符。',
                    'Enter a threshold with up to 64 integer and 32 decimal digits, without grouping separators.',
                  )}
          </p>
        )}
      </div>
    </details>
  );
}

type Observation = {
  prior?: string;
  current?: string;
  rule: string;
  cell: string;
  triggered: boolean;
  phase: 'OPEN' | 'TRACKING' | 'REVIEW' | 'CLOSED' | 'SKIPPED';
  resolution?: string;
};
export function Signal({ job }: { job: string }) {
  const t = useLabel();
  const [resolution, edit] = useState('');
  const [result, show] = useState<Observation | null>();
  return (
    <div>
      <button
        type="button"
        className={buttonClass}
        onClick={() =>
          request<Observation>('/api/report-jobs/' + job + '/observation')
            .then(show)
            .catch(() => show(null))
        }
      >
        {t('核对预警', 'Check condition')}
      </button>
      {result === null
        ? t('结果已过期或无权访问', 'Expired or unavailable')
        : result && (
            <span>
              {result.triggered ? t('命中', 'Triggered') : t('跳过', 'Skipped')} · {result.cell} ·{' '}
              {result.prior ?? '—'} → {result.current ?? '—'}
              {result.resolution && <span className="break-all">{result.resolution}</span>}
              {result.phase === 'TRACKING' && (
                <input
                  maxLength={500}
                  value={resolution}
                  onChange={(e) => edit(e.target.value)}
                  className={inputClass}
                  placeholder={t('处置结论', 'Resolution')}
                />
              )}
              {result.triggered &&
                (result.phase === 'CLOSED' ? (
                  t('已关闭', 'Closed')
                ) : (
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={result.phase === 'TRACKING' && !resolution.trim()}
                    onClick={() =>
                      request<Observation>('/api/report-jobs/' + job + '/follow', {
                        method: 'POST',
                        body: JSON.stringify({ phase: result.phase, resolution }),
                      })
                        .then(show)
                        .catch(() => show(null))
                    }
                  >
                    {result.phase === 'OPEN'
                      ? t('开始跟进', 'Follow up')
                      : result.phase === 'TRACKING'
                        ? t('提交复核', 'Submit for review')
                        : t('复核并关闭', 'Review and close')}
                  </button>
                ))}
            </span>
          )}
    </div>
  );
}

type Batch = {
  token: string;
  files: { job: string; bytes: number; keep: number }[];
  applied: boolean;
};
export function RetentionBatch({ dry }: { dry: boolean }) {
  const t = useLabel();
  const [batch, show] = useState<Batch | null>(),
    [busy, wait] = useState(false);
  async function run(token?: string) {
    wait(true);
    try {
      show(
        await request<Batch>('/api/report-portal/retention', {
          method: 'POST',
          body: JSON.stringify({ token }),
        }),
      );
    } catch {
      show(null);
    } finally {
      wait(false);
    }
  }
  return (
    <details data-testid="retention-list">
      <summary>{t('按订阅演练文件清理', 'Preview subscription cleanup')}</summary>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void run()}>
        {t('生成清单', 'Preview files')}
      </button>
      {batch === null
        ? t('清单已变化或不可用，请重新演练', 'Refresh the unavailable or outdated manifest')
        : batch && (
            <>
              {batch.applied ? t('已清理', 'Removed') : t('待清理', 'Pending')} {batch.files.length}
              <ul className="max-h-48 overflow-auto">
                {batch.files.map((f) => (
                  <li key={f.job}>
                    {f.job} · {f.bytes} B · {t('保留', 'Keep')} {f.keep}
                  </li>
                ))}
              </ul>
              {!dry && !batch.applied && batch.files.length > 0 && (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={() =>
                    window.confirm(
                      t('永久清除清单中的文件？', 'Permanently remove the listed files?'),
                    ) && void run(batch.token)
                  }
                >
                  {t('确认执行此清单', 'Apply this list')}
                </button>
              )}
            </>
          )}
    </details>
  );
}
