import { ReportDateInput } from './ReportDateInput';
import { address } from './grid/coordinates';
import { useEffect, useState, type ReactNode } from 'react';
import { useLabel, buttonClass } from './grid/GridSetup';
import { periodRange } from './panel/period';
import type { Plan } from './grid/PaperPanel';

export type Trust = { sourceTrust?: string; dataAsOf?: string; publishedAt?: string };
export function SourceStatus({ value }: { value: Trust }) {
  const t = useLabel();
  const current = value.sourceTrust === 'CURRENT',
    stale = value.sourceTrust === 'STALE';
  return (
    <div
      className="flex flex-wrap items-center gap-2 text-xs leading-5 text-slate-600"
      data-testid="source-status"
    >
      <span
        className={
          'rounded px-2 py-0.5 ' +
          (current
            ? 'bg-emerald-50 text-emerald-800'
            : stale
              ? 'bg-amber-100 text-amber-900'
              : 'bg-slate-100')
        }
      >
        {current
          ? t('已认证 · 时效内', 'Certified · Current')
          : stale
            ? t('已认证 · 已过期', 'Certified · Stale')
            : t('来源未认证', 'Unverified source')}
      </span>
      {value.dataAsOf && (
        <span>
          {t('数据截至', 'Data through')} {new Date(value.dataAsOf).toLocaleString()}
        </span>
      )}
      {value.publishedAt && (
        <span>
          {t('发布于', 'Published')} {new Date(value.publishedAt).toLocaleDateString()}
        </span>
      )}
    </div>
  );
}

export function businessRange(kind: 'month' | 'last' | 'quarter' | 'year', today = new Date()) {
  const day = [
    String(today.getFullYear()).padStart(4, '0'),
    String(today.getMonth() + 1).padStart(2, '0'),
    String(today.getDate()).padStart(2, '0'),
  ].join('-');
  return periodRange(day, kind === 'last' ? 'month' : kind, 1, kind === 'last' ? -1 : 0);
}
export function QuickDates({
  showMonth = true,
  label,
  change,
  value,
}: {
  showMonth?: boolean;
  label: string;
  value: { start: string; end: string };
  change: (range: { start: string; end: string }) => void;
}) {
  const t = useLabel();
  const month =
    /^\d{4}-\d\d-01$/.test(value.start) &&
    value.start >= '0001-01-01' &&
    Number(value.start.slice(5, 7)) > 0 &&
    Number(value.start.slice(5, 7)) <= 12 &&
    periodRange(value.start, 'month').end === value.end
      ? value.start.slice(0, 7)
      : '';
  return (
    <div
      className="flex flex-wrap items-center gap-1"
      role="group"
      aria-label={label + t('快捷期间', ' quick periods')}
    >
      {(
        [
          ['month', t('本月', 'This month')],
          ['last', t('上月', 'Last month')],
          ['quarter', t('本季度', 'This quarter')],
          ['year', t('今年', 'This year')],
        ] as const
      ).map(([key, name]) => (
        <button
          type="button"
          key={key}
          className="rounded border bg-white px-2 py-1 text-sm text-blue-800 hover:bg-blue-50"
          onClick={() => change(businessRange(key))}
        >
          {name}
        </button>
      ))}
      {showMonth && (
        <ReportDateInput
          className="max-w-full rounded border bg-white p-1 text-sm"
          type="month"
          min="0001-01"
          max="9999-12"
          aria-label={label + t('业务月份', ' business month')}
          value={month}
          onChange={(e) => {
            const v = e.currentTarget.value;
            if (v && e.currentTarget.validity.valid) change(periodRange(v + '-01', 'month'));
          }}
        />
      )}
    </div>
  );
}

export function ReadingMode({
  plan,
  children,
  manual,
  pick,
}: {
  plan: Plan;
  children: ReactNode;
  manual: boolean | undefined;
  pick: (value: boolean) => void;
}) {
  const t = useLabel();
  const [narrow, resize] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 640px)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 640px)');
    if (!mq) return;
    const change = () => resize(mq.matches);
    mq.addEventListener?.('change', change);
    return () => mq.removeEventListener?.('change', change);
  }, []);
  const page = plan.pages[0];
  const lines = page.lines.flatMap((line, index) =>
    line.boxes.some((b) => b.ink?.text?.trim()) ? [{ line, index }] : [],
  );
  const detail = (manual ?? narrow) && lines.length > 0;
  return (
    <>
      {lines.length > 0 && (
        <div className="reader-mode mb-3 flex gap-2">
          <button
            type="button"
            className={buttonClass + (detail ? ' bg-blue-100 ring-1 ring-blue-500' : '')}
            aria-pressed={detail}
            onClick={() => pick(true)}
          >
            {t('易读明细', 'Readable details')}
          </button>
          <button
            type="button"
            className={buttonClass + (!detail ? ' bg-blue-100 ring-1 ring-blue-500' : '')}
            aria-pressed={!detail}
            onClick={() => pick(false)}
          >
            {t('纸面排版', 'Paper layout')}
          </button>
        </div>
      )}
      {detail ? (
        <div data-testid="readable-detail" className="min-w-0 space-y-2 text-base leading-6">
          <p className="text-sm text-slate-600 max-md:sr-only">
            {t(
              '按本页行序展示，图表、交互与完整排版请切换到纸面。',
              'In page order. Switch to paper for charts, interactions and full layout.',
            )}
          </p>
          {lines.map(({ line, index }) => (
            <div
              key={index}
              className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-lg bg-white px-3 py-2 shadow-sm"
            >
              {line.boxes.map((b, k) =>
                b.ink?.text?.trim() ? (
                  <span
                    data-physical={address({ r: index, c: b.x })}
                    className="block max-w-full min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap tabular-nums last:font-semibold max-md:text-[15px]"
                    key={k}
                  >
                    {b.ink.text}
                  </span>
                ) : null,
              )}
            </div>
          ))}
        </div>
      ) : (
        children
      )}
    </>
  );
}
