import { datasetCaption } from './datasetCaption';
import { SharedPicker, UpgradeBinding } from './SharedPicker';
import { shared } from './catalog';
import { address, type Point } from './grid/coordinates';
import { useState, useLayoutEffect, useContext, useRef } from 'react';
import { ModelFocus } from './inspection';
import { moveFocus } from './workbenchKeys';
import { inputClass as input, buttonClass as btn, useLabel, ModelSetup } from './grid/GridSetup';
import { uid, write, type Edit } from './grid/commands';
import { MetricBuilder } from './MetricBuilder';
import { formulaText, parameterKind, validDefault } from './modeling';
import type {
  ReportDocument,
  Dataset,
  Parameter,
  Filter,
  CellGridReport,
  DetailRelation,
  Field,
} from './report';
type Model = Pick<ReportDocument, 'datasets' | 'measures' | 'parameters'>;
export function DataModel({
  doc,
  apply,
}: {
  doc: ReportDocument;
  apply: (patch: Partial<Model>) => void;
}) {
  const t = useLabel();
  const [editing, edit] = useState('');
  const [selected, select] = useState('');
  const [mode, set] = useState<'metric' | 'filter' | 'model'>('metric');
  const [open, toggle] = useState(false);
  const ds = doc.datasets.find((d) => d.id === selected) ?? doc.datasets[0];
  const focus = useContext(ModelFocus);
  const region = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    if (!focus || !region.current) return;
    region.current.open = true;
    toggle(true);
    edit('');
    select(focus.dataset);
    set('metric');
    const frame = requestAnimationFrame(() => {
      const metric = Array.from(
        region.current?.querySelectorAll<HTMLElement>('[data-metric]') ?? [],
      ).find((el) => el.dataset.metric === focus.measure);
      moveFocus(metric ?? region.current?.querySelector('[data-dataset-selector]'));
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  if (!ds) return null;
  const update = (filters: Filter[]) =>
    doc.datasets.map((d) => (d === ds ? { ...ds, filters } : d));
  const metrics = doc.measures.filter((m) => m.dataset === ds.id);
  const existing = metrics.find((m) => m.id === editing);
  const tabs = {
    metric: t('计算指标', 'Measures'),
    filter: t('参数筛选', 'Filters'),
    model: t('追加业务模型', 'Add model'),
  };
  return (
    <details
      ref={region}
      data-testid="data-model"
      className="border-b bg-slate-50 text-sm text-slate-700"
      onToggle={(e) => toggle(e.currentTarget.open)}
    >
      <summary className="cursor-pointer p-3 font-medium">
        {t('数据与指标', 'Data and measures')}　
        <span className="text-xs text-slate-500">
          {doc.datasets.length} {t('个数据集', 'datasets')} · {doc.measures.length}{' '}
          {t('个指标', 'measures')} · {doc.parameters.length} {t('个参数', 'parameters')}
        </span>
      </summary>
      {open && (
        <div className="space-y-3 px-4 pb-4">
          {ds.source.kind === 'shared' && (
            <UpgradeBinding
              key={ds.id + ds.source.code + ds.source.version}
              dataset={ds}
              apply={(next) => apply({ datasets: doc.datasets.map((d) => (d === ds ? next : d)) })}
            />
          )}
          {doc.datasets.length < 32 && (
            <SharedPicker
              append
              choose={(v, result) => {
                const next = shared(
                  v,
                  result,
                  doc.datasets.some((d) => d.id === v.code) ? uid() : v.code,
                );
                apply({ datasets: [...doc.datasets, next] });
                edit('');
                select(next.id);
                set('metric');
              }}
            />
          )}
          <div className="flex flex-wrap items-center gap-3">
            <label>
              {t('当前数据集', 'Current dataset')}　
              <select
                className={input}
                data-dataset-selector=""
                value={ds.id}
                onChange={(e) => {
                  edit('');
                  select(e.target.value);
                  set('metric');
                }}
              >
                {doc.datasets.map((d, i) => (
                  <option key={d.id} value={d.id}>
                    {datasetCaption(d, i, t)}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-xs">
              {t('粒度键', 'Grain')} ·{' '}
              {ds.grain.map((id) => ds.fields.find((f) => f.id === id)?.label).join(' / ')}
            </span>
            <div className="ml-auto flex gap-1">
              {(Object.keys(tabs) as (keyof typeof tabs)[]).map((k) => (
                <button
                  key={k}
                  className={btn + ' aria-pressed:bg-blue-100'}
                  aria-pressed={mode === k}
                  disabled={k === 'model' && doc.datasets.length >= 64}
                  onClick={() => set(k)}
                >
                  {tabs[k]}
                </button>
              ))}
            </div>
          </div>
          {mode === 'model' ? (
            <ModelSetup
              datasetIds={doc.datasets.map((d) => d.id)}
              cancel={() => set('metric')}
              create={(grid) => {
                const id = grid.title;
                apply({ datasets: [...doc.datasets, { ...grid.datasets[0], id }] });
                edit('');
                select(id);
                set('metric');
              }}
            />
          ) : mode === 'metric' ? (
            <>
              <div className="flex max-h-36 flex-wrap gap-2 overflow-auto">
                {metrics.map((m) => (
                  <div
                    className="flex flex-wrap items-center gap-2 rounded-md border bg-white px-3 py-2 text-xs"
                    data-metric={m.id}
                    tabIndex={-1}
                    key={m.id}
                  >
                    <strong>{m.label}</strong>　
                    {m.kind === 'aggregate'
                      ? m.op.toUpperCase() +
                        '(' +
                        ds.fields.find((f) => f.id === m.field)?.label +
                        ')'
                      : m.kind === 'derived'
                        ? formulaText(m.expr, doc)
                        : m.kind === 'metric'
                          ? m.metricCode
                          : 'COUNT(*)'}
                    {m.kind !== 'metric' && ['number', 'percent'].includes(m.format.kind) && (
                      <button
                        className="ml-2 text-blue-700"
                        aria-label={t('编辑指标', 'Edit measure') + ' ' + m.label}
                        onClick={() => edit(m.id)}
                      >
                        {t('编辑', 'Edit')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <MetricBuilder
                key={ds.id + '-' + doc.measures.length + '-' + JSON.stringify(existing)}
                existing={existing}
                cancel={() => edit('')}
                ds={ds}
                doc={doc}
                save={(m) => {
                  apply({
                    measures: existing
                      ? doc.measures.map((x) => (x === existing ? m : x))
                      : [...doc.measures, m],
                  });
                  edit('');
                }}
              />
            </>
          ) : (
            <>
              {ds.filters.map((f, i) => (
                <div
                  className="flex flex-wrap items-center gap-2 rounded border bg-white p-2"
                  key={i}
                >
                  <span>
                    {ds.fields.find((x) => x.id === f.field)?.label} {f.operator}{' '}
                    {f.value.kind === 'param'
                      ? doc.parameters.find(
                          (p) => p.id === ('param' in f.value ? f.value.param : ''),
                        )?.label
                      : String(f.value.value)}
                  </span>
                  <button
                    className={btn + ' ml-auto'}
                    onClick={() =>
                      apply({ datasets: update(ds.filters.filter((_, index) => index !== i)) })
                    }
                  >
                    {t('解除筛选', 'Remove filter')}
                  </button>
                </div>
              ))}
              <FilterBuilder
                key={ds.id + '-' + ds.filters.length}
                ds={ds}
                doc={doc}
                save={(filter, param) =>
                  apply({
                    datasets: update([...ds.filters, filter]),
                    ...(param ? { parameters: [...doc.parameters, param] } : {}),
                  })
                }
              />
            </>
          )}
        </div>
      )}
    </details>
  );
}

function FilterBuilder({
  doc,
  ds,
  save,
}: {
  doc: ReportDocument;
  ds: Dataset;
  save: (f: Filter, p?: Parameter) => void;
}) {
  const t = useLabel();
  const [field, select] = useState(
    ds.fields.find((x) => x.type !== 'boolean')?.id ?? ds.fields[0].id,
  );
  const [operator, op] = useState<Filter['operator']>('eq');
  const [link, bind] = useState('');
  const [label, name] = useState('');
  const [start, from] = useState('');
  const [end, to] = useState('');
  const [required, requireValue] = useState(true);
  const f = ds.fields.find((f) => f.id === field)!;
  const kind = parameterKind(f, operator === 'between');
  const options = doc.parameters.filter(
    (p) => p.kind === kind || (p.kind === 'select' && kind === 'text'),
  );
  const existing = options.find((p) => p.id === link);
  function clear() {
    from('');
    to('');
    bind('');
  }
  const common = { label: label.trim(), id: '', required, input: 'user' as const };
  const param: Parameter =
    kind === 'dateRange'
      ? { ...common, kind, default: start || end ? { start, end } : undefined }
      : { ...common, kind, default: start || undefined };
  const duplicate = doc.parameters.some((p) => p.label === common.label);
  if (f.type === 'boolean')
    return <p>{t('布尔字段不支持参数筛选', 'Boolean fields cannot use parameter filters')}</p>;
  const invalidValue =
    !validDefault(param) || (f.type === 'integer' && !!start && !/^-?[0-9]+$/.test(start));
  const valid =
    !!existing || (!duplicate && !!param.label && !invalidValue && doc.parameters.length < 128);
  const ops: Record<Filter['operator'], string> = {
    eq: '=',
    ne: '≠',
    gt: '>',
    ge: '≥',
    lt: '<',
    le: '≤',
    in: t('多选', 'Multiple'),
    between: t('日期区间', 'Date range'),
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">
          {t('条件字段', 'Condition field')}
          <select
            className={input}
            value={field}
            onChange={(e) => {
              select(e.target.value);
              op('eq');
              clear();
            }}
          >
            {ds.fields
              .filter((x) => x.type !== 'boolean')
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
          </select>
        </label>
        <label className="grid gap-1">
          {t('比较方式', 'Comparison')}
          <select
            className={input}
            value={operator}
            onChange={(e) => {
              op(e.target.value as Filter['operator']);
              clear();
            }}
          >
            {Object.entries(ops)
              .filter(([key]) => key !== 'in' && (key !== 'between' || f.type === 'date'))
              .map(([key, text]) => (
                <option key={key} value={key}>
                  {text}
                </option>
              ))}
          </select>
        </label>
        <label className="grid gap-1">
          {t('参数来源', 'Parameter source')}
          <select className={input} value={link} onChange={(e) => bind(e.target.value)}>
            <option value="">{t('新建参数', 'New parameter')}</option>
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {!existing && (
          <>
            <label className="grid gap-1">
              {t('参数名称', 'Parameter name')}
              <input
                className={input}
                maxLength={64}
                value={label}
                onChange={(e) => name(e.target.value)}
              />
            </label>
            <label className="grid gap-1">
              {kind === 'dateRange'
                ? t('默认开始', 'Default start')
                : t('参数默认值', 'Default value')}
              <input
                className={input}
                type={f.type === 'date' ? 'date' : 'text'}
                maxLength={128}
                value={start}
                onChange={(e) => from(e.target.value)}
              />
            </label>
            {kind === 'dateRange' && (
              <label className="grid gap-1">
                {t('默认结束', 'Default end')}
                <input
                  className={input}
                  type="date"
                  value={end}
                  onChange={(e) => to(e.target.value)}
                />
              </label>
            )}
            <label>
              <input
                type="checkbox"
                checked={required}
                onChange={(e) => requireValue(e.target.checked)}
              />{' '}
              {t('必填', 'Required')}
            </label>
          </>
        )}
      </div>
      {!existing && (invalidValue || duplicate) && (
        <p role="alert">
          {duplicate
            ? t('参数名称重复', 'Duplicate parameter name')
            : t('请核对数字或日期区间', 'Check numeric value or date range')}
        </p>
      )}
      <p className="text-xs text-slate-500">
        {t(
          '多个条件同时生效。解除筛选会保留参数，可在其他条件中复用。',
          'All filters apply together. Removing a filter keeps its parameter for reuse.',
        )}
      </p>
      <button
        className={btn}
        disabled={!valid || ds.filters.length >= 256}
        onClick={() => {
          const p = existing ?? { ...param, id: uid() };
          save(
            {
              field,
              operator,
              missing: p.required ? 'reject' : 'omit',
              value: { kind: 'param', param: p.id },
            },
            existing ? undefined : p,
          );
        }}
      >
        {t('应用筛选', 'Apply filter')}
      </button>
    </div>
  );
}

export function DetailBinding({
  doc,
  point,
  run,
}: {
  doc: CellGridReport;
  point: Point;
  run: (edit: Edit) => void;
}) {
  const t = useLabel();
  const grid = doc.layout;
  const analytics = grid.analytics;
  const [selection, select] = useState('');
  const [choices, set] = useState<Record<string, string>>({});
  const [unique, one] = useState(false);
  const [ignore, skip] = useState(false);
  const [zeroValue, zero] = useState(true);
  const measures = doc.measures.filter((m) => m.dataset !== grid.dataset && m.kind !== 'derived');
  const m = measures.find((x) => x.id === selection) ?? measures[0];
  if (!m || !analytics) return null;
  const source = doc.datasets.find((d) => d.id === m.dataset)!;
  const master = doc.datasets.find((d) => d.id === grid.dataset)!;
  const row = (id: string) => grid.rows.findIndex((r) => r.id === id);
  const inScope = analytics.bands.flatMap((b) => {
    if (b.relation || row(b.firstRow) > point.r || row(b.lastRow) < point.r) return [];
    const c = grid.cells.find((x) => x.id === b.anchor)?.content;
    return c?.kind === 'bandMember' ? [c.field] : [];
  });
  if (!inScope.length) return null;
  const saved = analytics.relations.find((r) => r.dataset === source.id);
  const required = analytics.relations[0]?.keys.map((k) => k.master) ?? inScope;
  const fields = required
    .map((key) => master.fields.find((f) => f.id === key))
    .filter((f): f is Field => !!f);
  const candidates = (f: Field) => source.fields.filter((x) => !x.nullable && x.type === f.type);
  const keys =
    saved?.keys ??
    fields.map((f) => ({
      master: f.id,
      detail: choices[f.id] ?? candidates(f).find((x) => x.id === f.id)?.id ?? '',
    }));
  const right = new Set(keys.map((k) => k.detail));
  const compatible =
    keys.length > 0 &&
    keys.length === right.size &&
    keys.every(
      (k) =>
        inScope.includes(k.master) &&
        source.fields.some(
          (f) =>
            f.id === k.detail &&
            !f.nullable &&
            f.type === master.fields.find((a) => a.id === k.master)?.type,
        ),
    );
  const canBeUnique = source.grain.every((key) => right.has(key));
  const bind = () =>
    run((d) => {
      const rel: DetailRelation = saved ?? {
        id: uid(),
        dataset: source.id,
        keys,
        cardinality: unique && canBeUnique ? 'oneToOne' : 'oneToMany',
        orphans: ignore ? 'ignore' : 'reject',
        empty: zeroValue ? 'zero' : 'null',
      };
      if (!saved) d.layout.analytics!.relations.push(rel);
      const cell = write(d.layout, point, {
        kind: 'detailAggregate',
        relation: rel.id,
        measure: m.id,
      });
      cell.scope = { left: { mode: 'none' }, top: { mode: 'none' } };
    });
  return (
    <div
      className="flex flex-wrap items-center gap-3 border-b bg-blue-50 p-3 text-sm"
      data-testid="relation-binding"
    >
      <strong>
        {t('明细关联', 'Detail relation')} · {address(point)}
      </strong>
      <select
        className={input}
        aria-label={t('明细指标', 'Detail measure')}
        value={m.id}
        onChange={(e) => {
          select(e.target.value);
          set({});
          one(false);
        }}
      >
        {measures.map((x) => (
          <option key={x.id} value={x.id}>
            {t('数据集', 'Dataset')} {doc.datasets.findIndex((d) => d.id === x.dataset) + 1} ·{' '}
            {x.label}
          </option>
        ))}
      </select>
      {fields.map((f, i) => (
        <label key={f.id}>
          {f.label} →{' '}
          <select
            className={input}
            value={keys[i]?.detail ?? ''}
            disabled={!!saved}
            onChange={(e) => set({ ...choices, [f.id]: e.target.value })}
          >
            <option value="">{t('选择关联键', 'Choose key')}</option>
            {candidates(f).map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      {saved ? (
        <span>{t('复用已有关系', 'Existing relation')}</span>
      ) : (
        <>
          <label>
            <input
              type="checkbox"
              disabled={!canBeUnique}
              checked={unique && canBeUnique}
              onChange={(e) => one(e.target.checked)}
            />{' '}
            {t('一对一', 'One to one')}
          </label>
          <label>
            <input type="checkbox" checked={ignore} onChange={(e) => skip(e.target.checked)} />{' '}
            {t('忽略孤立明细', 'Ignore orphans')}
          </label>
          <label>
            <input type="checkbox" checked={zeroValue} onChange={(e) => zero(e.target.checked)} />{' '}
            {t('缺失补零', 'Zero when missing')}
          </label>
        </>
      )}
      {!compatible && (
        <span>
          {t(
            '请选择同类型、不重复的非空键，并核对分组层级',
            'Check group scope and distinct non-null keys of matching type',
          )}
        </span>
      )}
      <button className={btn} disabled={!compatible} onClick={bind}>
        {t('绑定明细汇总', 'Bind detail total')}
      </button>
    </div>
  );
}
