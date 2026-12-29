import { useState } from 'react';
import Decimal from 'decimal.js';
import { ranked } from '../pages/home/analysisOrder';
import type { DisplayPlan, Result } from '../pages/home/exploration';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';

export function rankSummary(plan: DisplayPlan, data: Result, additive: boolean) {
  const id = plan.rank ?? plan.measures[0]?.id;
  const total = data.totals[id],
    groups = ranked(plan, data.groups);
  if (
    !additive ||
    !groups.length ||
    !Number.isFinite(total) ||
    data.groups.some((r) => !Number.isFinite(r.values[id]))
  )
    return;
  const sum = (values: typeof groups) =>
    values.reduce((a, r) => a.plus(r.values[id]!), new Decimal(0));
  if (!sum(data.groups).eq(total!)) return;
  const inside = sum(groups);
  return {
    total: total!,
    inside: inside.toNumber(),
    other: new Decimal(total!).minus(inside).toNumber(),
    groups,
  };
}
export function RankReview({
  p,
  data,
  additive,
  all,
  toggle,
}: {
  p: DisplayPlan;
  data: Result;
  additive: boolean;
  all: boolean;
  toggle: () => void;
}) {
  const t = useLabel();
  const [percent, set] = useState(false);
  const m = p.measures.find((m) => m.id === p.rank) ?? p.measures[0];
  if (!m || !p.top || data.groups.length <= p.top) return null;
  const hasMore = p.top > 0 && data.groups.length > p.top;
  const summary = rankSummary(p, data, additive);
  const format = new Intl.NumberFormat(undefined, {
    style: m.format.kind === 'percent' ? 'percent' : 'decimal',
    maximumFractionDigits: m.format.scale,
  });
  const fmt = (x: number) => format.format(x);
  const canRate = summary && summary.total > 0 && data.groups.every((r) => r.values[m.id]! >= 0);
  const value = (x: number) =>
    canRate && percent ? ((100 * x) / summary!.total).toFixed(1) + '%' : fmt(x);
  return (
    <div data-testid="rank-summary">
      <div className="biz-row">
        <strong>{m.label}</strong>
        {hasMore && (
          <button type="button" className="ux-tool" aria-pressed={all} onClick={toggle}>
            {all ? t('恢复发布排名', 'Restore ranking') : t('全部分组', 'All groups')}
          </button>
        )}
        {canRate && (
          <button className="ux-tool" aria-pressed={percent} onClick={() => set(!percent)}>
            {percent ? t('显示数值', 'Show values') : t('显示占比', 'Show shares')}
          </button>
        )}
      </div>
      {summary ? (
        <>
          <div className="biz-cards">
            {[
              [t('全部合计', 'Total'), fmt(summary.total)],
              [t('排名内小计', 'Ranked subtotal'), value(summary.inside)],
              [t('排名外小计', 'Outside ranking'), value(summary.other)],
              canRate && !percent
                ? [
                    t('排名内占比', 'Ranked share'),
                    ((summary.inside / summary.total) * 100).toFixed(1) + '%',
                  ]
                : [
                    t('排名内 / 全部分组', 'Ranked / all groups'),
                    summary.groups.length + ' / ' + data.groups.length,
                  ],
            ].map(([k, v]) => (
              <div key={k}>
                <span>{k}</span>
                <strong>{v}</strong>
              </div>
            ))}
          </div>
          {hasMore && (
            <p>
              {t(
                '发布排名只影响展示，合计包含排名外分组。',
                'Published ranking affects display only. Totals include other groups.',
              )}{' '}
              {fmt(summary.inside)} + {fmt(summary.other)}{' '}
              {new Decimal(fmtRaw(summary.inside))
                .plus(fmtRaw(summary.other))
                .eq(fmtRaw(summary.total))
                ? '='
                : '≈'}{' '}
              {fmt(summary.total)}
            </p>
          )}
        </>
      ) : (
        hasMore && (
          <p>
            {t(
              '总计按全部授权数据计算，不按可见分组相加。',
              'The total is calculated across permitted data, not by adding displayed groups.',
            )}
          </p>
        )
      )}
    </div>
  );
  function fmtRaw(x: number) {
    return new Decimal(x)
      .times(m.format.kind === 'percent' ? 100 : 1)
      .toDecimalPlaces(m.format.scale);
  }
}
