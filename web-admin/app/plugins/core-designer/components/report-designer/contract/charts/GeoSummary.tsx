import { useState } from 'react';
import { useLabel } from '../grid/GridSetup';
import type { mapView } from './geoAudit';
import type { NativeChart } from '../report';
type Audit = ReturnType<typeof mapView>;
export function GeoSummary({
  audit,
  spec,
  locate,
}: {
  audit: Audit;
  spec: NativeChart;
  locate: (index: number) => void;
}) {
  const t = useLabel();
  const [expanded, open] = useState(false);
  const [query, search] = useState('');
  const flow = spec.mark === 'flow';
  const reasons = {
    empty: t('缺少区划代码', 'Missing code'),
    unknown: t('代码未匹配', 'Unknown code'),
    parent: t('不属于所选父区', 'Wrong parent'),
    origin: t('起点坐标缺失或越界', 'Invalid origin'),
    destination: t('终点坐标缺失或越界', 'Invalid destination'),
    value: t('缺少指标值', 'Missing value'),
  };
  const operations = {
    sum: t('合计', 'Sum'),
    avg: t('加权均值', 'Weighted mean'),
    min: t('最小值', 'Minimum'),
    max: t('最大值', 'Maximum'),
    count: t('计数', 'Count'),
  };
  const count = audit.issues.filter(Boolean).length;
  const matches = audit.rows
    .map((r, i) => ({ r, i }))
    .filter(({ r, i }) => audit.issues[i] && String(r.key ?? '').includes(query.trim()));
  return (
    <section
      data-testid="geo-summary"
      className="space-y-2 rounded-lg border bg-slate-50 p-2 text-xs text-slate-700"
    >
      <header className="flex flex-wrap items-center gap-2">
        <strong>
          {flow ? t('流向核对', 'Flow audit') : t('区域核对', 'Region audit')} ·{' '}
          {operations[spec.aggregate]}
        </strong>
        <span>
          {t('当前层全部分组', 'All groups at this level')} {audit.rows.length}
        </span>
        <button
          type="button"
          aria-expanded={expanded}
          className="ml-auto text-blue-700 underline"
          onClick={() => open(!expanded)}
        >
          {expanded ? t('收起核对', 'Hide audit') : t('展开核对', 'Inspect audit')}
        </button>
      </header>
      <div className="grid grid-cols-3 gap-1 tabular-nums">
        {[
          [t('全部', 'All'), audit.all, 'all'],
          [t('可绘制', 'Plottable'), audit.mapped, 'mapped'],
          [t('未绘制', 'Excluded') + ' (' + count + ')', audit.excluded, 'excluded'],
        ].map(([label, value, id]) => (
          <div key={id} className="min-w-0 rounded bg-white p-2">
            {label}
            <b
              data-testid={'geo-' + id}
              className={
                'block text-sm break-all ' + (id === 'excluded' && count ? 'text-amber-800' : '')
              }
            >
              {value}
            </b>
          </div>
        ))}
      </div>
      {flow && (
        <p>
          {t(
            '箭头指向终点。点击后按业务分组联动。',
            'Arrows point to destinations. Click to link the category.',
          )}
        </p>
      )}
      {expanded && (
        <div className="max-h-64 space-y-2 overflow-auto">
          {count > 0 && (
            <>
              <input
                type="search"
                className="w-full rounded border bg-white p-1"
                aria-label={t('查找异常分组', 'Find excluded group')}
                placeholder={t('按代码或分组查找', 'Find code or category')}
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {matches.slice(0, 100).map(({ r, i }) => (
                <button
                  type="button"
                  key={i}
                  className="block w-full rounded bg-amber-50 p-1 text-left break-all text-amber-900"
                  onClick={() => locate(i)}
                >
                  {r.key || '—'} · {reasons[audit.issues[i]!]} · {r.value ?? '—'} ·{' '}
                  {t('定位分组', 'Locate group')}
                </button>
              ))}
              {matches.length > 100 && (
                <p>
                  {t('仅列出前 100 项，请缩小搜索范围。', 'First 100 shown. Refine your search.')}
                </p>
              )}
            </>
          )}
          {!!audit.unused.length && (
            <p className="break-words">
              {t('无数据边界', 'Boundaries without data')} ({audit.unused.length}) ·{' '}
              {audit.unused.join(' · ')}
            </p>
          )}
          {flow && !!audit.balances.length && (
            <table className="w-full text-right tabular-nums" data-testid="flow-balances">
              <thead>
                <tr>
                  <th className="text-left">{t('经度，纬度', 'Longitude, latitude')}</th>
                  <th>{t('流入', 'In')}</th>
                  <th>{t('流出', 'Out')}</th>
                  <th>{t('净流入', 'Net')}</th>
                </tr>
              </thead>
              <tbody>
                {audit.balances.map((b) => (
                  <tr key={b.point} className="border-t">
                    <td className="text-left">{b.point}</td>
                    <td>{b.incoming}</td>
                    <td>{b.outgoing}</td>
                    <td>{b.net}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {flow && !audit.balances.length && (
            <p>
              {t(
                '流入流出仅统计可绘制的合计与计数。',
                'Balances require plottable sums or counts.',
              )}
            </p>
          )}
          {!flow && !count && !audit.unused.length && <p>{t('全部匹配', 'All matched')}</p>}
        </div>
      )}
    </section>
  );
}
