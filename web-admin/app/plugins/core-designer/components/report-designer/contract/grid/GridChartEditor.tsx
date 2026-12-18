import { useState } from 'react';
import type { GridChart, GridSeries } from '../report';
import { address, type Point, Coordinates } from './coordinates';
import { mountChart } from './gridChart';
import type { Edit } from './commands';
import { buttonClass, inputClass, useLabel } from './GridSetup';

type Props = { p: Point; idx: Coordinates; run: (edit: Edit) => boolean };
export function GridChartEditor({ p, idx, run }: Props) {
  const t = useLabel(),
    cell = idx.get(p),
    chart = cell?.chart;
  function description(id: string) {
    const c = idx.byId(id).content;
    return c.kind === 'text'
      ? c.text.slice(0, 30)
      : c.kind === 'number'
        ? c.value
        : c.kind === 'formula'
          ? t('公式', 'Formula')
          : t('绑定值', 'Binding');
  }
  const ids = Array.from(idx.owners.keys());
  const series = (i: number): GridSeries => ({
    source: ids[i + 1] ?? ids[0],
    label: t('系列', 'Series ') + (i + 1),
    mark: i ? 'line' : 'bar',
    axis: i ? 'right' : 'left',
    color: ['#2563eb', '#0d9488', '#d97706', '#9333ea'][i % 4],
  });
  const [draft, set] = useState<GridChart>(
    () => chart ?? { category: ids[0], series: [series(0)] },
  );
  const patch = (v: Partial<GridChart>) => set({ ...draft, ...v });
  const f = draft.floating;
  const decimal = /^-?(0|[1-9][0-9]*)([.][0-9]+)?$/;
  const invalidLimit = [draft.threshold, draft.rightThreshold].some(
    (v) => v != null && !decimal.test(v),
  );
  function select(
    name: string,
    value: string | undefined,
    change: (id: string | undefined) => void,
    optional = false,
  ) {
    return (
      <label>
        {name}
        <select
          className={inputClass}
          value={value ?? ''}
          onChange={(e) => change(e.target.value || undefined)}
        >
          {optional && <option value="">—</option>}
          {ids.map((id) => (
            <option key={id} value={id}>
              {idx.label(id)} · {description(id)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <details data-testid="grid-chart-editor" className="border-b p-2 text-xs">
      <summary className="cursor-pointer font-semibold text-blue-800">
        {t('格内与浮动图表', 'Cell and floating charts')} · {address(p)} {chart?.title}
      </summary>
      {!ids.length ? (
        <p>{t('先在表格中输入分类与数值', 'Enter categories and values first')}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 py-2">
            <label>
              {t('标题', 'Title')}
              <input
                className={inputClass}
                maxLength={60}
                value={draft.title ?? ''}
                onChange={(e) => patch({ title: e.target.value || undefined })}
              />
            </label>
            {select(
              t('标题引用', 'Title cell'),
              draft.titleCell,
              (titleCell) => patch({ titleCell }),
              true,
            )}
            {select(t('分类起点', 'Category start'), draft.category, (category) =>
              patch({ category: category! }),
            )}
            {select(
              t('分类终点', 'Category end'),
              draft.categoryEnd,
              (categoryEnd) => patch({ categoryEnd }),
              true,
            )}
            <label>
              {t('堆叠', 'Stack')}
              <select
                className={inputClass}
                value={draft.stack ?? 'none'}
                onChange={(e) => patch({ stack: e.target.value as GridChart['stack'] })}
              >
                <option value="none">{t('并列', 'Grouped')}</option>
                <option value="stacked">{t('堆叠', 'Stacked')}</option>
                <option value="percent">100%</option>
              </select>
            </label>
            {(['threshold', 'rightThreshold'] as const).map((key, i) => (
              <label key={key} className="flex items-center gap-1">
                <span className={i ? 'text-purple-700' : 'text-rose-700'}>
                  {i ? t('右轴预警线', 'Right threshold') : t('左轴预警线', 'Left threshold')}
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  className={inputClass + ' w-24'}
                  maxLength={48}
                  aria-invalid={!!draft[key] && !decimal.test(draft[key])}
                  placeholder={t('不显示', 'Off')}
                  value={draft[key] ?? ''}
                  onChange={(e) => patch({ [key]: e.target.value || undefined })}
                />
              </label>
            ))}
            {invalidLimit && (
              <span role="alert" className="text-rose-700">
                {t('请输入整数或小数，例如 -12.5', 'Enter a decimal such as -12.5')}
              </span>
            )}
            <label>
              <input
                type="checkbox"
                checked={!!draft.labels}
                onChange={(e) => patch({ labels: e.target.checked })}
              />
              {t('数据标签', 'Data labels')}
            </label>
          </div>
          {draft.series.map((s, i) => {
            const update = (v: Partial<GridSeries>) =>
              patch({
                series: draft.series.map((item, j) => (i === j ? { ...item, ...v } : item)),
              });
            return (
              <div
                data-testid="grid-series"
                key={i}
                className="flex flex-wrap items-center gap-2 py-1"
              >
                <input
                  aria-label={t('系列名', 'Series name')}
                  className={inputClass}
                  maxLength={60}
                  value={s.label}
                  onChange={(e) => update({ label: e.target.value })}
                />
                {select(t('取值起点', 'Value start'), s.source, (source) =>
                  update({ source: source! }),
                )}
                {select(t('取值终点', 'Value end'), s.end, (end) => update({ end }), true)}
                <select
                  className={inputClass}
                  aria-label={t('图形', 'Mark')}
                  value={s.mark}
                  onChange={(e) => update({ mark: e.target.value as GridSeries['mark'] })}
                >
                  <option value="bar">{t('柱形', 'Bar')}</option>
                  <option value="line">{t('折线', 'Line')}</option>
                </select>
                <select
                  className={inputClass}
                  aria-label={t('坐标轴', 'Axis')}
                  value={s.axis}
                  onChange={(e) => update({ axis: e.target.value as GridSeries['axis'] })}
                >
                  <option value="left">{t('左轴', 'Left')}</option>
                  <option value="right">{t('右轴', 'Right')}</option>
                </select>
                <input
                  type="color"
                  aria-label={t('颜色', 'Color')}
                  value={s.color}
                  onChange={(e) => update({ color: e.target.value })}
                />
                <button
                  type="button"
                  className={buttonClass}
                  disabled={draft.series.length === 1}
                  onClick={() => patch({ series: draft.series.filter((_, j) => i !== j) })}
                >
                  {t('移除', 'Remove')}
                </button>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-2 py-2">
            <button
              type="button"
              className={buttonClass}
              disabled={draft.series.length >= 12}
              onClick={() => patch({ series: [...draft.series, series(draft.series.length)] })}
            >
              {t('追加系列', 'Add series')}
            </button>
            <label>
              <input
                type="checkbox"
                checked={!!f}
                onChange={(e) =>
                  patch({
                    floating: e.target.checked
                      ? {
                          rows: Math.min(5, idx.grid.rows.length - p.r),
                          columns: Math.min(3, idx.grid.columns.length - p.c),
                          layer: 1,
                        }
                      : undefined,
                  })
                }
              />
              {t('浮动', 'Float')}
            </label>
            {f &&
              (['rows', 'columns', 'layer'] as const).map((k, i) => (
                <label key={k}>
                  {[t('跨行', 'Rows'), t('跨列', 'Columns'), t('图层', 'Layer')][i]}
                  <input
                    type="number"
                    min={1}
                    max={i === 2 ? 99 : 64}
                    className="w-14 rounded border"
                    value={f[k]}
                    onChange={(e) =>
                      patch({
                        floating: {
                          ...f,
                          [k]: Math.min(
                            i === 2 ? 99 : 64,
                            Math.max(1, Math.floor(+e.target.value)),
                          ),
                        },
                      })
                    }
                  />
                </label>
              ))}
            <button
              type="button"
              data-testid="apply-grid-chart"
              className={buttonClass}
              disabled={
                invalidLimit ||
                !draft.category ||
                draft.series.some((s) => !s.label.trim() || !s.source)
              }
              onClick={() => run((d) => mountChart(d.layout, p, draft))}
            >
              {t('应用图表', 'Apply chart')}
            </button>
            {chart && (
              <button
                type="button"
                className={buttonClass}
                onClick={() =>
                  run((d) => {
                    delete new Coordinates(d.layout).byId(cell!.id).chart;
                  })
                }
              >
                {t('移除图表', 'Remove chart')}
              </button>
            )}
          </div>
        </>
      )}
    </details>
  );
}
