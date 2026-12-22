import { focusRegion, moveFocus } from './workbenchKeys';
import { useLabel } from './grid/GridSetup';
import type { OutputChart } from './outputPolicy';

export function OutputCheck({
  charts = [],
  blocked,
  missing = [],
}: {
  charts?: OutputChart[];
  blocked?: boolean;
  missing?: string[];
}) {
  const t = useLabel();
  if (!charts.length && !blocked) return null;
  return (
    <section
      className="my-2 space-y-1 rounded border bg-slate-50 p-3 text-sm text-slate-800"
      data-testid="output-check"
    >
      <strong>{t('图表输出预检', 'Chart output check')}</strong>
      {charts.map((c, i) => (
        <p key={i}>
          {c.title} ·{' '}
          {c.reason === 'missing'
            ? t(
                '本次没有可输出的图形，请检查筛选结果与打印区域',
                'Chart missing from this run. Check filters and print area',
              )
            : c.mode === 'native'
              ? t(
                  'Web / PDF / 打印为图片，Excel 为原生图表',
                  'Web / PDF / print image, native Excel chart',
                )
              : c.mode === 'image'
                ? t('Web / PDF / Excel / 打印为静态图片', 'Web / PDF / Excel / print image')
                : c.mode === 'blocked'
                  ? t('纸面图表超限', 'Paper chart exceeds capacity')
                  : t(
                      '仅运行时交互，PDF / Excel / 打印仅输出报表明细',
                      'Interactive only, PDF / Excel / print use the report body',
                    )}
          {c.reason === 'capacity' &&
            t(' · 请降低查询上限或调整图表高度', ' · Reduce query limit or resize the chart')}
        </p>
      ))}
      {missing.map((m, i) => (
        <p key={i} className="text-red-700">
          {m && m + ' · '}
          {t('合计来源已失效，请重新选择合计列', 'Invalid subtotal source. Select another column.')}
          <button
            type="button"
            className="ml-2 font-medium text-blue-700 underline"
            onClick={(e) => {
              const root = e.currentTarget.closest('main');
              if (root) {
                focusRegion(root, 'subtotal-source');
                moveFocus(root.querySelector<HTMLElement>('[data-testid="subtotal-source"]'));
              }
            }}
          >
            {t('定位合计设置', 'Locate subtotal settings')}
          </button>
        </p>
      ))}
      {blocked && (
        <p role="alert" className="text-red-700">
          {t(
            '输出检查未通过，无法发布。请修正合计来源或纸面图表。',
            'Publication blocked. Check subtotal sources and paper charts.',
          )}
        </p>
      )}
    </section>
  );
}
