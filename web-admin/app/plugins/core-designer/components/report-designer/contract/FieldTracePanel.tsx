import { useState } from 'react';
import { fieldTrace, type TraceNode } from './fieldTrace';
import { inputClass, useLabel } from './grid/GridSetup';
import type { Recipe } from './catalog';
import type { Stage } from './preparation';
import type { Field } from './report';

export function useOperations() {
  const t = useLabel();
  const agg = {
    sum: t('求和', 'Sum'),
    avg: t('平均', 'Average'),
    min: t('最小', 'Min'),
    max: t('最大', 'Max'),
    count: t('非空数', 'Count'),
    distinct: t('去重数', 'Distinct'),
  };
  const clean = {
    trim: t('去首尾空格', 'Trim'),
    upper: t('转大写', 'Uppercase'),
    lower: t('转小写', 'Lowercase'),
    replace: t('文本替换', 'Replace'),
    fill: t('填补空值', 'Fill blanks'),
    dropBlank: t('移除空值行', 'Drop blanks'),
  };
  const filter = {
    eq: '=',
    ne: '≠',
    gt: '>',
    ge: '≥',
    lt: '<',
    le: '≤',
    contains: t('包含', 'Contains'),
  };
  return { agg, clean, filter };
}

export function FieldTrace({
  fixed,
  recipe,
  index,
  fields,
  stages,
  names,
}: {
  fixed?: boolean;
  recipe: Recipe;
  index: number;
  fields: Field[];
  stages?: Stage[];
  names: Record<Stage['kind'], string>;
}) {
  const t = useLabel();
  const [open, setOpen] = useState(!!fixed);
  const [id, select] = useState('');
  const selected = fields.find((f) => f.id === id) ?? fields[0];
  const trace = open && selected ? fieldTrace(recipe, index, selected.id) : undefined;
  const { agg, clean, filter } = useOperations();
  const operations: Record<string, string> = {
    ...agg,
    ...clean,
    ...filter,
    asc: t('升序', 'Ascending'),
    desc: t('降序', 'Descending'),
    keys: t('分组键', 'Group keys'),
    columnNames: t('来自列名', 'From column names'),
    opening: t('期初', 'Opening'),
    closing: t('期末', 'Closing'),
    weighted: t('加权均值', 'Weighted average'),
    ratio: t('比率', 'Ratio'),
    countRows: t('行数', 'Row count'),
    metric: t('语义指标', 'Semantic metric'),
    calculate: names.calculate,
    between: t('区间', 'Between'),
    in: t('属于', 'In'),
  };
  const labels = {
    ...names,
    join: t('关联键', 'Join keys'),
    scope: t('来源筛选', 'Source filter'),
    missing: t('字段已变化', 'Field changed'),
  };
  function list(nodes: TraceNode[], title: string, testId: string) {
    if (!nodes.length) return null;
    return (
      <div data-testid={testId} className="min-w-0">
        <h4 className="mb-2 font-medium text-slate-700">{title}</h4>
        <ol className="space-y-2 border-l border-slate-300 pl-3">
          {nodes.map((node, i) => {
            const pass = stages?.[node.index]?.pass;
            return (
              <li key={i} className="rounded border bg-white p-2 break-words">
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-600">
                  <span>
                    {node.index > 0 && node.index + ' · '}
                    {labels[node.kind]} {node.operation && operations[node.operation]}
                  </span>
                  {pass != null && pass > 0 && (
                    <span>
                      {t('执行批次', 'Pass')} {pass}
                    </span>
                  )}
                </div>
                <div className="font-medium">
                  {node.dataset && node.dataset + ' · '}
                  {node.label}
                </div>
                {node.inputs.length > 0 && (
                  <div className="text-xs text-slate-600">
                    {t('输入', 'Inputs')} ·{' '}
                    {node.inputs
                      .map((n) => (n.dataset ? n.dataset + ' · ' + n.label : n.label))
                      .join(node.operation === 'ratio' ? ' ÷ ' : ' / ')}
                  </div>
                )}
                {node.detail && (
                  <div className="mt-1 font-mono text-xs break-all">{node.detail}</div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    );
  }
  if (!selected) return null;
  return (
    <details
      open={fixed || undefined}
      data-testid="field-trace"
      className="rounded-md border bg-slate-50 p-2 text-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {t('追溯字段来源', 'Trace field lineage')}
      </summary>
      {trace && (
        <>
          <label className="my-2 grid gap-1">
            {t('追溯输出字段', 'Trace output field')}
            <select
              className={inputClass}
              value={selected.id}
              onChange={(e) => select(e.target.value)}
            >
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <div className="grid max-h-96 gap-3 overflow-auto md:grid-cols-2">
            {list(trace.values, t('数值与字段来源', 'Value sources'), 'trace-values')}
            {list(
              trace.context,
              t('行范围、分组与顺序', 'Row scope, grouping and order'),
              'trace-context',
            )}
          </div>
        </>
      )}
    </details>
  );
}
