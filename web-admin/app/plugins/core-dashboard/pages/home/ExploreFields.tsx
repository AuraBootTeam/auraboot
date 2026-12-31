import { useState } from 'react';
import { MetricBuilder } from '~/plugins/core-designer/components/report-designer/contract/MetricBuilder';
import { uid } from '~/plugins/core-designer/components/report-designer/contract/grid/commands';
import {
  numeric,
  operands,
} from '~/plugins/core-designer/components/report-designer/contract/modeling';
import {
  buttonClass as btn,
  inputClass as input,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import type { Filter } from '~/plugins/core-designer/components/report-designer/contract/report';
import { fieldMeasure, block, dimensions, type Plan } from './exploration';

type Props = { p: Plan; change: (patch: Partial<Plan>) => void };
type Axis = 'rows' | 'columns' | 'measures';
function Filters({ p, change }: Props) {
  const { ds } = p,
    l = useLabel();
  const [id, select] = useState(ds.fields[0].id),
    [op, operator] = useState<Filter['operator']>('eq'),
    [text, set] = useState('');
  const field = ds.fields.find((f) => f.id === id)!;
  const value = numeric(field) ? Number(text) : field.type === 'boolean' ? text === 'true' : text;
  const update = (filters: Filter[]) => change({ ds: { ...ds, filters } });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        className={input + ' max-w-44'}
        aria-label={l('筛选字段', 'Filter field')}
        value={id}
        onChange={(e) => {
          select(e.target.value);
          set('');
        }}
      >
        {ds.fields.map((f) => (
          <option key={f.id} value={f.id}>
            {f.label}
          </option>
        ))}
      </select>
      <select
        className={input}
        aria-label={l('关系', 'Operator')}
        value={op}
        onChange={(e) => operator(e.target.value as Filter['operator'])}
      >
        {Object.entries({ eq: '=', ne: '≠', gt: '>', ge: '≥', lt: '<', le: '≤' }).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      {field.type === 'boolean' ? (
        <select
          className={input}
          aria-label={l('筛选值', 'Filter value')}
          value={text}
          onChange={(e) => set(e.target.value)}
        >
          <option value="">—</option>
          <option value="true">{l('是', 'Yes')}</option>
          <option value="false">{l('否', 'No')}</option>
        </select>
      ) : (
        <input
          className={input + ' w-36'}
          aria-label={l('筛选值', 'Filter value')}
          type={numeric(field) ? 'number' : field.type === 'date' ? 'date' : 'text'}
          value={text}
          onChange={(e) => set(e.target.value)}
        />
      )}
      <button
        className={btn}
        disabled={!text.trim() || (typeof value === 'number' && !Number.isFinite(value))}
        onClick={() => {
          update([
            ...ds.filters,
            { field: id, operator: op, missing: 'reject', value: { kind: 'literal', value } },
          ]);
          set('');
        }}
      >
        {l('添加筛选', 'Add filter')}
      </button>
      {ds.filters.map((f, i) => (
        <button
          key={i}
          className={btn}
          onClick={() => update(ds.filters.filter((_, j) => j !== i))}
        >
          {ds.fields.find((a) => a.id === f.field)?.label}{' '}
          {
            { eq: '=', ne: '≠', gt: '>', ge: '≥', lt: '<', le: '≤', in: '∈', between: '…' }[
              f.operator
            ]
          }{' '}
          {f.value.kind === 'literal' && String(f.value.value)} ×
        </button>
      ))}
    </div>
  );
}

export function ExploreFields({ p, change }: Props) {
  const l = useLabel(),
    { ds, measures } = p;
  const [query, search] = useState(''),
    [edit, set] = useState<string>();
  const axes = {
    rows: l('行', 'Rows'),
    columns: l('列', 'Columns'),
    measures: l('指标', 'Measures'),
  };
  const full = dimensions(p).length + measures.length >= 10;
  function put(axis: Axis, id: string, before?: string) {
    const f = ds.fields.find((a) => a.id === id);
    if (!f) return;
    if (axis === 'measures') {
      if (full || measures.length >= 8) return;
      const m = fieldMeasure(ds, f, uid());
      if (measures.some((a) => a.label === f.label)) {
        set(measures.find((a) => a.label === f.label)!.id);
        return;
      }
      change({ measures: [...measures, m] });
    } else if (!full || dimensions(p).includes(id)) {
      const next = {
        rows: p.rows.filter((x) => x !== id),
        columns: p.columns.filter((x) => x !== id),
      };
      const at = before ? next[axis].indexOf(before) : -1;
      if (before === id) return;
      next[axis].splice(at < 0 ? next[axis].length : at, 0, id);
      change(next);
    }
  }
  const remove = (id: string) => {
    const kept = measures.filter((m) => m.id !== id);
    change({ measures: kept, rank: p.rank === id ? undefined : p.rank });
    set(undefined);
  };
  return (
    <div className="analysis-fields grid grid-cols-1 gap-4 @2xl:grid-cols-[17rem_minmax(0,1fr)]">
      <aside className="space-y-3 rounded-xl bg-slate-50 p-3">
        <h3>
          {l('数据字段', 'Fields')} · {ds.fields.length}
        </h3>
        <input
          type="search"
          className={input + ' w-full'}
          placeholder={l('查找字段', 'Find fields')}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="max-h-80 space-y-2 overflow-y-auto">
          {[false, true].map((num) => (
            <details key={String(num)} open>
              <summary className="cursor-pointer text-xs font-semibold text-slate-500">
                {num ? l('数值', 'Numbers') : l('维度', 'Dimensions')}
              </summary>
              {ds.fields
                .filter(
                  (f) => numeric(f) === num && f.label.toLowerCase().includes(query.toLowerCase()),
                )
                .map((f) => (
                  <div
                    className="mt-1 flex cursor-grab items-center gap-1 rounded border bg-white p-1.5 text-sm"
                    key={f.id}
                    data-testid={'field-' + f.id}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', f.id)}
                  >
                    <span title={f.label} className="min-w-0 flex-1 truncate">
                      {f.label}
                    </span>
                    {(['rows', 'columns', 'measures'] as const).map((a) => (
                      <button
                        key={a}
                        title={axes[a]}
                        aria-label={axes[a]}
                        className="rounded bg-slate-100 px-1 text-xs hover:bg-blue-100"
                        onClick={() => put(a, f.id)}
                      >
                        {a === 'measures' ? '∑' : axes[a]}
                      </button>
                    ))}
                  </div>
                ))}
            </details>
          ))}
        </div>
        {query && !ds.fields.some((f) => f.label.toLowerCase().includes(query.toLowerCase())) && (
          <button type="button" className={btn} onClick={() => search('')}>
            {l('无匹配 · 清除搜索', 'No matches · Clear search')}
          </button>
        )}
      </aside>
      <div className="min-w-0 space-y-3">
        <h3>{l('分组与指标', 'Grouping and measures')}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <label>
            {l('快速分组', 'Quick group')}{' '}
            <select
              className={input}
              disabled={full && !p.rows.length}
              value={p.rows[0] ?? ''}
              onChange={(e) => {
                const id = e.target.value;
                change({
                  rows: [id, ...p.rows.slice(1).filter((k) => k !== id)],
                  columns: p.columns.filter((k) => k !== id),
                });
              }}
            >
              <option disabled value="">
                {l('选择首个行维度', 'Choose first row field')}
              </option>
              {ds.fields
                .filter((f) => !numeric(f) || p.rows.includes(f.id))
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
            </select>
          </label>
          {!dimensions(p).length && (
            <div className="flex flex-wrap gap-2">
              {ds.fields
                .filter((f) => !numeric(f))
                .sort((a, b) => Number(b.type === 'date') - Number(a.type === 'date'))
                .slice(0, 3)
                .map((f) => (
                  <button key={f.id} className={btn} onClick={() => put('rows', f.id)}>
                    {l('推荐分组', 'Suggested')} · {f.label}
                  </button>
                ))}
            </div>
          )}
        </div>
        {(['rows', 'columns', 'measures'] as const).map((a) => (
          <div
            data-testid={'axis-' + a}
            key={a}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              put(a, e.dataTransfer.getData('text/plain'));
            }}
            className="flex min-h-12 flex-wrap items-center gap-2 rounded-lg border border-dashed border-slate-300 p-2 text-sm"
          >
            <strong className="min-w-14">{axes[a]}</strong>
            {!p[a].length && (
              <span className="text-slate-500">{l('拖入字段', 'Drop fields here')}</span>
            )}
            {a === 'measures'
              ? measures.map((m) => (
                  <span className="rounded bg-teal-50 px-2 py-1 text-teal-900" key={m.id}>
                    <button onClick={() => set(m.id)}>
                      {m.label} ·{' '}
                      {m.kind === 'aggregate'
                        ? {
                            sum: l('求和', 'Sum'),
                            avg: l('平均', 'Average'),
                            count: l('计数', 'Count'),
                            min: l('最小', 'Min'),
                            max: l('最大', 'Max'),
                          }[m.op]
                        : m.kind === 'derived'
                          ? 'ƒ'
                          : '#'}
                    </button>{' '}
                    <button
                      aria-label={l('移除', 'Remove') + m.label}
                      disabled={operands(block(p), ds.id, m.id).length < measures.length - 1}
                      onClick={() => remove(m.id)}
                    >
                      ×
                    </button>
                  </span>
                ))
              : p[a].map((id) => (
                  <button
                    className="rounded bg-blue-50 px-2 py-1 text-blue-800"
                    key={id}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', id)}
                    onDrop={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      put(a, e.dataTransfer.getData('text/plain'), id);
                    }}
                    title={l('拖到此处插入，点击移除', 'Drop to insert before, click to remove')}
                    onClick={() => change({ [a]: p[a].filter((k) => k !== id) })}
                  >
                    {ds.fields.find((f) => f.id === id)?.label} ×
                  </button>
                ))}
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <button className={btn} onClick={() => change({ rows: p.columns, columns: p.rows })}>
            {l('交换行列', 'Swap axes')}
          </button>
          <button
            className={btn}
            disabled={full || measures.length >= 8}
            onClick={() => set('new')}
          >
            {l('新增计算指标', 'New calculation')}
          </button>
          <small>
            {l('维度与指标合计最多 10 项，指标最多 8 项', 'Up to 10 fields including 8 measures')}
          </small>
        </div>
        {edit && (
          <MetricBuilder
            key={edit}
            existing={measures.find((m) => m.id === edit)}
            ds={ds}
            doc={block(p)}
            cancel={() => set(undefined)}
            save={(m) => {
              change({
                measures:
                  edit === 'new' ? [...measures, m] : measures.map((a) => (a.id === edit ? m : a)),
              });
              set(undefined);
            }}
          />
        )}
        <Filters p={p} change={change} />
      </div>
    </div>
  );
}
