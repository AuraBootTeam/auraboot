import { Plot } from '~/plugins/core-designer/components/report-designer/contract/charts/Plot';
import { hues } from '~/plugins/core-designer/components/report-designer/contract/charts/reading';
import { ChartColumn, ChartPie, Layers3, Target } from 'lucide-react';
import { useState, type ReactNode } from 'react';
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
  focus,
  children,
}: {
  focus: boolean;
  children: ReactNode;
  p: DisplayPlan;
  data: Result;
  additive: boolean;
  all: boolean;
  toggle: () => void;
}) {
  const t = useLabel();
  const [percent, set] = useState(false);
  const m = p.measures.find((m) => m.id === p.rank) ?? p.measures[0];
  if (!m || !p.top || data.groups.length <= p.top) return children;

  const summary = rankSummary(p, data, additive);
  const format = new Intl.NumberFormat(undefined, {
    style: m.format.kind === 'percent' ? 'percent' : 'decimal',
    maximumFractionDigits: m.format.scale ?? 2,
  });
  const fmt = (x: number) => format.format(x);
  const canRate = summary && summary.total > 0 && data.groups.every((r) => r.values[m.id]! >= 0);
  const value = (x: number) =>
    canRate && percent ? ((100 * x) / summary!.total).toFixed(1) + '%' : fmt(x);
  const labels =
    summary?.groups.map((g) => g.key.map((k) => k ?? t('空值', 'Null')).join(' / ')) ?? [];
  const name = labels.length === 1 ? labels[0] : t('排名内合计', 'Ranked');
  const other = t('其余分组合计', 'Remaining groups');
  const axis = data.groups[0].key.length === 1 ? p.ds.fields[0]?.label : t('分组', 'Group');
  const entries = summary
    ? ([
        [name, summary.inside],
        [other, summary.other],
      ] as const)
    : [];
  const icons = [ChartColumn, Layers3, Target, ChartPie];
  return (
    <div data-testid="rank-summary">
      <div className="biz-row">
        <strong>{m.label}</strong>
        {
          <button type="button" className="ux-tool" aria-pressed={all} onClick={toggle}>
            {all ? t('恢复发布排名', 'Restore ranking') : t('全部分组', 'All groups')}
          </button>
        }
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
            ].map(([k, v], i) => {
              const Icon = icons[i];
              return (
                <div key={k}>
                  <Icon size={18} aria-hidden />
                  <span>{k}</span>
                  <strong>{v}</strong>
                  <small>
                    {
                      [
                        data.groups.length + t(' 个分组', ' groups'),
                        name,
                        data.groups.length - labels.length + t(' 个分组', ' groups'),
                        m.label,
                      ][i]
                    }
                  </small>
                </div>
              );
            })}
          </div>
          {focus && (
            <div className="rank-split">
              <section>
                <h3>
                  {axis} · {t('排名明细', 'Ranking')}
                </h3>
                <table>
                  <thead>
                    <tr>
                      <th>{axis}</th>
                      <th>{m.label}</th>
                      {canRate && <th>{t('占比', 'Share')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map(([label, n], i) => (
                      <tr key={i}>
                        <td>
                          <i style={{ background: hues[i] }} />
                          {label}
                        </td>
                        <td>{fmt(n)}</td>
                        {canRate && <td>{((100 * n) / summary.total).toFixed(1)}%</td>}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>{t('全部合计', 'Total')}</td>
                      <td>{fmt(summary.total)}</td>
                      {canRate && <td>100%</td>}
                    </tr>
                  </tfoot>
                </table>
                <button className="ux-tool" onClick={toggle}>
                  {t('查看全部明细', 'View all details')} →
                </button>
              </section>
              <section>
                <h3>
                  {m.label} ·{' '}
                  {canRate && percent ? t('占比', 'Share') : t('分组对比', 'Group comparison')}
                </h3>
                <div className="aspect-[600/286]">
                  <Plot
                    legend={false}
                    directLabels
                    valueLabels={entries.map(([, n]) => value(n))}
                    memberColors={hues}
                    labels={[name, other]}
                    shape="bar"
                    series={[
                      {
                        mark: 'bar',
                        color: hues[0],
                        label: m.label,
                        values: entries.map(([, n]) =>
                          String(canRate && percent ? (100 * n) / summary.total : n),
                        ),
                      },
                    ]}
                    onPick={toggle}
                  />
                </div>
              </section>
            </div>
          )}
          {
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
          }
        </>
      ) : (
        <p>
          {t(
            '总计按全部授权数据计算，不按可见分组相加。',
            'The total is calculated across permitted data, not by adding displayed groups.',
          )}
        </p>
      )}
      {(!focus || !summary) && children}
    </div>
  );
  function fmtRaw(x: number) {
    return new Decimal(x)
      .times(m.format.kind === 'percent' ? 100 : 1)
      .toDecimalPlaces(m.format.scale ?? 2);
  }
}
