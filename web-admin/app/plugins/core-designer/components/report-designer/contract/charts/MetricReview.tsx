import { useState } from 'react';
import Decimal from 'decimal.js';
import { useLabel, buttonClass, inputClass } from '../grid/GridSetup';
import { Insights, summarize } from './Insights';
import type { Chart, Selection } from './model';
import { completion, trend } from './periods';

export function MetricReview({
  charts,
  selected,
}: {
  charts: Chart[];
  selected: (group: string) => Selection | undefined;
}) {
  const t = useLabel();
  const [choice, pick] = useState(''),
    [targets, save] = useState<Record<string, string>>({}),
    [open, toggle] = useState(false);
  const chart = charts.find((c) => c.spec.id === choice) ?? charts[0];
  if (!chart) return null;
  const selection = selected(chart.spec.group),
    id = chart.spec.id;
  const target = targets[id] ?? '';
  const summary = open ? summarize(chart, selection) : undefined;
  const result = completion(summary?.total ?? null, target);
  const data = open ? trend(chart, selection) : undefined;
  const recent = data?.series.slice(-12) ?? [];
  const max = Decimal.max(1, ...recent.map((p) => new Decimal(p.value ?? 0).abs()));
  return (
    <>
      <Insights chart={chart} selection={selection} />
      <div className="flex flex-wrap items-center gap-2" data-testid="metric-comparison">
        <button className="ux-tool" aria-expanded={open} onClick={() => toggle(!open)}>
          {t('趋势与目标', 'Trend and target')}
        </button>
        {charts.length > 1 && (
          <select
            aria-label={t('摘要指标', 'Summary metric')}
            value={id}
            className={inputClass + ' max-w-full bg-white text-slate-800'}
            onChange={(e) => pick(e.target.value)}
          >
            {charts.map((c) => (
              <option key={c.spec.id} value={c.spec.id}>
                {c.spec.title}
              </option>
            ))}
          </select>
        )}
        {open && (
          <section className="grid w-full min-w-0 gap-4 rounded-xl border bg-white p-4 text-sm text-slate-800 md:grid-cols-[minmax(0,1fr)_minmax(220px,0.48fr)]">
            <div className="min-w-0">
              {data ? (
                <>
                  <div className="flex flex-wrap items-center gap-3">
                    <strong>
                      {data.current.key} · {data.current.value ?? '—'}
                    </strong>
                    {[data.prior, data.year].map((p, i) => (
                      <span key={i} className="rounded-md bg-slate-100 px-2 py-1">
                        {i ? t('同比', 'YoY') : t('环比', 'Prior period')} {p.rate ?? '—'} ·{' '}
                        {p.date} {p.base ?? t('无数据', 'Missing')}
                      </span>
                    ))}
                  </div>
                  <div
                    className="mt-4 flex gap-2 overflow-auto"
                    aria-label={t('最近十二个有数据期间', 'Last twelve available periods')}
                  >
                    {recent.map((p) => (
                      <div
                        key={p.key}
                        className="flex min-w-24 flex-1 flex-col justify-end gap-1 text-center tabular-nums"
                      >
                        <span>{p.value ?? '—'}</span>
                        <div className="flex h-20 flex-col justify-end">
                          <div
                            className="mx-auto w-1/2 rounded-t-md"
                            style={{
                              background: p.value?.startsWith('-') ? '#be5062' : chart.spec.color,
                              height:
                                new Decimal(p.value ?? 0).abs().div(max).times(100).toNumber() +
                                '%',
                            }}
                          />
                        </div>
                        <small>{p.key}</small>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    {t(
                      '按当前选择比较相邻日或月与去年同期，柱高为绝对值。缺期或基期为零时不计算增幅。',
                      'Daily or monthly comparison within selection. Bars show magnitude. Missing or zero bases have no growth rate.',
                    )}
                  </p>
                </>
              ) : (
                <p>
                  {t(
                    '当前指标没有日期或月份维度，无法比较期间。',
                    'A date or month dimension is required.',
                  )}
                </p>
              )}
            </div>
            <div className="space-y-2 rounded-xl bg-indigo-50 p-3 text-indigo-950">
              <label className="block">
                {t('当前范围目标 · 仅本次试算', 'Current scope target · temporary')}
                <input
                  className={inputClass + ' mt-2 w-full bg-white'}
                  inputMode="decimal"
                  value={target}
                  onChange={(e) => save({ ...targets, [id]: e.target.value })}
                />
              </label>
              <strong className="block text-lg" aria-live="polite">
                {t('达成率', 'Attainment')} {result ?? '—'}
              </strong>
              {result ? (
                <progress
                  className="w-full"
                  value={Math.max(0, Math.min(100, parseFloat(result)))}
                  max={100}
                />
              ) : (
                target && (
                  <span role="alert">
                    {t('需有数据且目标大于零', 'Enter a positive target with available data')}
                  </span>
                )
              )}
              {target && (
                <button className={buttonClass} onClick={() => save({ ...targets, [id]: '' })}>
                  {t('清空目标', 'Clear target')}
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
