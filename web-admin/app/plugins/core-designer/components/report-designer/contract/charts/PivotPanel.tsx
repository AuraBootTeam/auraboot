import { useState, useMemo, type DragEvent } from 'react';
import { userPreferenceService } from '~/shared/services/userPreferenceService';
import { useLabel, inputClass, buttonClass } from '../grid/GridSetup';
import type { Chart, Key } from './model';
import {
  accepts,
  defaults,
  ops,
  compare,
  aligned,
  metricKey,
  place,
  restrict,
  type View,
  type Comparison,
} from './pivot';
type Saved = { name: string; view: View };
const token = 'application/x-report-axis';
export function Pivot({ charts, scope }: { charts: Chart[]; scope: string }) {
  const [open, expand] = useState(false);
  const t = useLabel();
  return (
    <details
      data-testid="pivot"
      className="rounded-lg border bg-white p-3 text-sm"
      onToggle={(e) => expand(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {t('自助透视分析', 'Personal pivot')}
      </summary>
      {open && <PivotBody charts={charts} scope={scope} />}
    </details>
  );
}
function PivotBody({ charts, scope }: { charts: Chart[]; scope: string }) {
  const t = useLabel(),
    [view, set] = useState(() => defaults(charts[0])),
    [saved, list] = useState<Saved[]>([]),
    [name, rename] = useState(''),
    [notice, feedback] = useState(''),
    [busy, wait] = useState(false);
  const [start, rowPage] = useState(0),
    [left, colPage] = useState(0),
    [filter, choose] = useState(0);
  const chart = charts.find((c) => c.spec.id === view.source) ?? charts[0];
  const v = accepts(chart, view, charts) ? view : defaults(chart);
  const matrix = useMemo(() => compare(charts, v), [charts, v]);
  const key = 'report.pivot.' + scope;
  const label = (x: Key) => (x === null ? t('空值', 'Null') : x === '' ? t('空文本', 'Empty') : x);
  const caption = (keys: Key[]) => keys.map(label).join(' / ') || t('全部', 'All');
  const change = (next: View) => {
    if (next.source === chart.spec.id && !accepts(chart, next, charts)) {
      feedback(
        t(
          '该维度无法关联，请先移除跨表指标。',
          'Remove cross-dataset metrics before using this dimension.',
        ),
      );
      return;
    }
    rowPage(0);
    colPage(0);
    set(next);
    feedback('');
  };
  const source = (id: string) => {
    const next = charts.find((c) => c.spec.id === id);
    if (next) {
      change(defaults(next));
      choose(0);
    }
  };
  const names = {
    sum: t('合计', 'Sum'),
    min: t('最小', 'Minimum'),
    max: t('最大', 'Maximum'),
    avg: t('均值', 'Average'),
    count: t('有效计数', 'Non-null count'),
  };
  const extras = v.comparisons ?? [];
  const peers = charts.filter((c) => aligned(chart, c, v));
  const title = (metric: Comparison) => {
    if (metric.kind === 'distinct')
      return chart.labels[metric.dim] + ' · ' + t('去重计数', 'Distinct count');
    const peer = peers.find((c) => c.spec.id === metric.source)!;
    const label = peer.spec.title + ' · ' + names[metric.op];
    return metric.kind === 'ratio' ? chart.spec.title + ' (' + names[v.op] + ') ÷ ' + label : label;
  };
  const options: Comparison[] = [
    ...peers.flatMap((c) =>
      ops(c).map((op) => ({ kind: 'measure' as const, source: c.spec.id, op })),
    ),
    ...chart.labels.map((_, dim) => ({ kind: 'distinct' as const, dim })),
    ...peers.flatMap((c) =>
      ops(c).map((op) => ({ kind: 'ratio' as const, source: c.spec.id, op })),
    ),
  ];
  const selected = new Set(extras.map(metricKey));
  selected.add(metricKey({ kind: 'measure', source: v.source, op: v.op }));
  const add = (item: Comparison) => {
    const next = { ...v, comparisons: [...extras, item] };
    if (!selected.has(metricKey(item)) && accepts(chart, next, charts)) change(next);
    else
      feedback(
        t(
          '请选择可按维度或完整关联键对齐的不同指标，最多添加七项。',
          'Choose a different metric with matching dimensions or complete relation keys. Add up to seven.',
        ),
      );
  };
  const unique = [...new Set(chart.leaves.map((l) => l.path[filter]))];
  const drop = (e: DragEvent, slot: 'rows' | 'columns' | 'metric' | 'compare') => {
    e.preventDefault();
    const value = e.dataTransfer.getData(token);
    if (slot === 'compare') {
      const peer = charts.find((c) => value === 'm:' + c.spec.id);
      if (peer) add({ kind: 'measure', source: peer.spec.id, op: peer.spec.aggregate });
      return;
    }
    if (slot === 'metric' && value.startsWith('m:')) source(value.slice(2));
    if (slot !== 'metric' && value.startsWith('d:')) {
      const index = Number(value.slice(2));
      if (Number.isInteger(index) && index >= 0 && index < chart.labels.length)
        change(place(v, index, slot));
    }
  };
  async function persist(action: 'load' | 'save' | 'delete', title = name.trim()) {
    wait(true);
    feedback('');
    try {
      const entries = (await userPreferenceService.get<Saved[]>(key)) ?? [];
      if (!Array.isArray(entries)) throw Error();
      const recent = entries
        .filter(
          (item) =>
            item &&
            typeof item.name === 'string' &&
            charts.some((c) => accepts(c, item.view, charts)),
        )
        .slice(0, 20);
      const next = recent.filter((item) => item.name !== title);
      if (action === 'save') next.unshift({ name: title, view: v });
      if (action !== 'load') {
        if (next.length > 20) throw Error();
        await userPreferenceService.set(key, next);
        rename('');
      }
      list(action === 'load' ? recent : next);
      feedback(
        action === 'load' ? t('已读取方案', 'Views loaded') : t('方案已更新', 'Views saved'),
      );
    } catch {
      feedback(t('请检查权限和方案数量，最多 20 份。', 'Check permissions and the 20-view limit.'));
    } finally {
      wait(false);
    }
  }
  const first = Math.min(start, Math.max(0, Math.floor((matrix.rows.length - 1) / 50) * 50));
  const col = Math.min(left, Math.max(0, Math.floor((matrix.columns.length - 1) / 12) * 12));
  const rows = matrix.rows.slice(first, first + 50),
    cols = matrix.columns.slice(col, col + 12);
  function drill(keys: Key[], indices: number[], slot: 'rows' | 'columns') {
    let next = restrict(v, indices, keys);
    const unused = chart.labels.findIndex(
      (_, i) =>
        !v.rows.includes(i) && !v.columns.includes(i) && !next.filters.some((f) => f.dim === i),
    );
    if (unused >= 0) next = { ...next, [slot]: [unused] };
    change(next);
  }
  function metricRows(row: string, heading: React.ReactNode) {
    return [matrix.value, ...matrix.metrics].map((value, i) => (
      <tr
        key={JSON.stringify([row, i])}
        className={i === extras.length ? 'border-b border-slate-200' : 'border-b border-slate-50'}
        data-metric={i}
      >
        {i === 0 && (
          <th scope="rowgroup" rowSpan={extras.length + 1} className="p-2 text-left">
            {heading}
          </th>
        )}
        {extras.length > 0 && (
          <th scope="row" className="p-2 text-left font-normal text-slate-600">
            {i === 0 ? chart.spec.title + ' · ' + names[v.op] : title(extras[i - 1])}
          </th>
        )}
        {cols.map(([c]) => (
          <td className="p-2" key={c}>
            {value(row, c) ?? '—'}
          </td>
        ))}
        <td
          className="bg-blue-50/60 p-2 font-medium"
          data-testid={row ? undefined : i === 0 ? 'pivot-total' : 'comparison-total'}
        >
          {value(row) ?? '—'}
        </td>
      </tr>
    ));
  }
  const chip = 'rounded-md border bg-white px-2 py-1 text-blue-800';
  return (
    <div className="mt-3 min-w-0 space-y-3">
      <p>
        {t(
          '使用当前授权图表的分组数据。拖动指标切换数据源，拖动维度到行或列。点击表头可下钻。',
          'Use authorized chart groups. Drag a measure to switch source or a dimension to rows or columns. Select a header to drill.',
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {charts.map((c) => (
          <button
            key={c.spec.id}
            className={
              chip +
              ' aria-pressed:border-blue-600 aria-pressed:bg-blue-50 aria-pressed:font-medium'
            }
            draggable
            onDragStart={(e) => e.dataTransfer.setData(token, 'm:' + c.spec.id)}
            aria-pressed={chart === c}
            onClick={() => source(c.spec.id)}
          >
            {c.spec.title}
          </button>
        ))}
      </div>
      <div
        className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 p-2"
        data-drop="metric"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => drop(e, 'metric')}
      >
        <b>
          {t('指标', 'Measure')} · {chart.spec.title}
        </b>
        <select
          className={inputClass}
          aria-label={t('透视聚合', 'Aggregation')}
          value={v.op}
          onChange={(e) => {
            const op = e.target.value as View['op'];
            change({
              ...v,
              op,
              comparisons: extras.filter(
                (m) => m.kind !== 'measure' || m.source !== v.source || m.op !== op,
              ),
            });
          }}
        >
          {ops(chart).map((op) => (
            <option key={op} value={op}>
              {names[op]}
            </option>
          ))}
        </select>
        <button
          className={buttonClass}
          onClick={() => change({ ...v, rows: v.columns, columns: v.rows })}
        >
          {t('交换行列', 'Swap axes')}
        </button>
        <button className={buttonClass} onClick={() => change(defaults(chart))}>
          {t('重置透视', 'Reset pivot')}
        </button>
      </div>
      <div
        data-drop="compare"
        className="space-y-2 rounded-lg border border-dashed border-blue-200 bg-blue-50/40 p-2"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => drop(e, 'compare')}
      >
        <label className="flex flex-wrap items-center gap-2 font-medium">
          {t('对比指标', 'Compare measures')}
          <select
            className={inputClass + ' max-w-full'}
            data-testid="pivot-add"
            value=""
            disabled={extras.length >= 7}
            onChange={(e) => add(options[Number(e.target.value)])}
          >
            <option value="" disabled>
              {t('拖入图表指标或选择计算方式', 'Drop a measure or select a calculation')}
            </option>
            {(
              [
                ['measure', t('图表指标', 'Measures')],
                ['distinct', t('维度去重', 'Distinct members')],
                ['ratio', t('主指标除以', 'Primary metric divided by')],
              ] as const
            ).map(([kind, label]) => (
              <optgroup key={kind} label={label}>
                {options.map(
                  (m, i) =>
                    m.kind === kind && (
                      <option key={metricKey(m)} value={i} disabled={selected.has(metricKey(m))}>
                        {title(m)}
                      </option>
                    ),
                )}
              </optgroup>
            ))}
          </select>
        </label>
        {extras.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {extras.map((m) => (
              <button
                key={metricKey(m)}
                type="button"
                className={chip}
                onClick={() => change({ ...v, comparisons: extras.filter((x) => x !== m) })}
              >
                {title(m)} ×
              </button>
            ))}
          </div>
        )}
        <p className="text-xs text-slate-600">
          {t(
            '跨表仅按完整关联键对齐，以主指标为准，缺失显示 —。去重忽略空值，比值按各级汇总重算，分母为零显示 —。',
            'Cross-dataset comparisons use complete keys in the primary scope. Missing values show —. Distinct counts ignore nulls. Ratios use each subtotal and show — for zero divisors.',
          )}
        </p>
        {Array.from(matrix.coverage, ([id, c]) => (
          <p key={id} data-testid="pivot-coverage">
            {peers.find((x) => x.spec.id === id)?.spec.title} ·{' '}
            {t('主表未匹配键', 'Unmatched primary keys')} {c.missing}/{c.total} ·{' '}
            {t('已排除对比表独有键', 'Excluded peer-only keys')} {c.excluded}
          </p>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {chart.labels.map((d, i) => (
          <div key={i} className="flex items-center gap-2 rounded border p-1">
            <span
              className="cursor-grab px-2 py-1 select-none"
              draggable
              data-dim={i}
              onDragStart={(e) => e.dataTransfer.setData(token, 'd:' + i)}
            >
              ⠿ {d}
            </span>
            <select
              className="p-1"
              aria-label={d + t('位置', ' axis')}
              value={v.rows.includes(i) ? 'rows' : v.columns.includes(i) ? 'columns' : 'remove'}
              onChange={(e) => change(place(v, i, e.target.value as 'rows' | 'columns' | 'remove'))}
            >
              <option value="rows">{t('行', 'Rows')}</option>
              <option value="columns">{t('列', 'Columns')}</option>
              <option value="remove">{t('未使用', 'Unused')}</option>
            </select>
          </div>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {(['rows', 'columns'] as const).map((slot) => (
          <div
            key={slot}
            data-drop={slot}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => drop(e, slot)}
            className="flex min-h-10 flex-wrap items-center gap-1 rounded-md border border-dashed p-2"
          >
            {slot === 'rows' ? t('行', 'Rows') : t('列', 'Columns')}
            {v[slot].map((i) => (
              <button className={chip} key={i} onClick={() => change(place(v, i, 'remove'))}>
                {chart.labels[i]} ×
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <select
          className={inputClass}
          aria-label={t('筛选维度', 'Filter dimension')}
          value={filter}
          onChange={(e) => choose(+e.target.value)}
        >
          {chart.labels.map((d, i) => (
            <option key={i} value={i}>
              {d}
            </option>
          ))}
        </select>
        <select
          className={inputClass + ' max-w-full'}
          aria-label={t('筛选成员', 'Filter member')}
          value=""
          onChange={(e) => change(restrict(v, [filter], [unique[+e.target.value]]))}
        >
          <option value="" disabled>
            {t('选择成员', 'Select member')}
          </option>
          {unique.map((x, i) => (
            <option key={i} value={i}>
              {label(x)}
            </option>
          ))}
        </select>
        {v.filters.map((f) => (
          <button
            key={f.dim}
            className={chip}
            onClick={() => change({ ...v, filters: v.filters.filter((a) => a !== f) })}
          >
            {chart.labels[f.dim]} ·{' '}
            {chart.leaves.some((l) => l.path[f.dim] === f.key)
              ? label(f.key)
              : t('不可用', 'Unavailable')}{' '}
            ×
          </button>
        ))}
      </div>
      <div className="max-h-[min(65vh,42rem)] overflow-auto">
        <table className="w-full text-right text-xs tabular-nums" data-testid="pivot-grid">
          <thead className="sticky top-0 bg-slate-100">
            <tr>
              <th className="p-2 text-left">
                {v.rows.map((i) => chart.labels[i]).join(' / ') || t('全部', 'All')}
              </th>
              {extras.length > 0 && <th className="p-2 text-left">{t('指标', 'Measure')}</th>}
              {cols.map(([k, keys]) => (
                <th key={k} className="p-2">
                  <button onClick={() => drill(keys, v.columns, 'columns')}>{caption(keys)}</button>
                </th>
              ))}
              <th className="p-2">{t('总计', 'Total')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([r, keys]) =>
              metricRows(
                r,
                <button className="text-blue-800" onClick={() => drill(keys, v.rows, 'rows')}>
                  {caption(keys)}
                </button>,
              ),
            )}
          </tbody>
          <tfoot className="bg-slate-100 font-bold">{metricRows('', t('总计', 'Total'))}</tfoot>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span>
          {matrix.rows.length} × {matrix.columns.length}
        </span>
        {matrix.rows.length > 50 && (
          <>
            <button disabled={!first} onClick={() => rowPage(first - 50)}>
              {t('上页', 'Previous')}
            </button>
            <button disabled={first + 50 >= matrix.rows.length} onClick={() => rowPage(first + 50)}>
              {t('下页', 'Next')}
            </button>
          </>
        )}
        {matrix.columns.length > 12 && (
          <>
            <button disabled={!col} onClick={() => colPage(col - 12)}>
              {t('前列', 'Previous columns')}
            </button>
            <button disabled={col + 12 >= matrix.columns.length} onClick={() => colPage(col + 12)}>
              {t('后列', 'Next columns')}
            </button>
          </>
        )}
      </div>
      <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-center gap-2">
        <input
          className={inputClass}
          aria-label={t('透视方案名', 'View name')}
          placeholder={t('透视方案名', 'View name')}
          value={name}
          maxLength={60}
          onChange={(e) => rename(e.target.value)}
        />
        <button
          disabled={!name.trim()}
          className={buttonClass}
          onClick={() => void persist('save')}
        >
          {t('保存透视', 'Save pivot')}
        </button>
        <button className={buttonClass} onClick={() => void persist('load')}>
          {t('读取方案', 'Load views')}
        </button>
        {saved.map((item) => (
          <span key={item.name}>
            <button
              className={chip}
              onClick={() => {
                change(item.view);
                choose(0);
              }}
            >
              {item.name}
            </button>
            <button
              aria-label={t('删除方案', 'Delete view') + item.name}
              onClick={() => void persist('delete', item.name)}
            >
              {' '}
              ×
            </button>
          </span>
        ))}
        <span role="status">{notice}</span>
      </fieldset>
    </div>
  );
}
