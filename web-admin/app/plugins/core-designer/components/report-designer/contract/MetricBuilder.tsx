import { useState } from 'react';
import { uid } from './grid/commands';
import { inputClass as input, buttonClass as btn, useLabel } from './grid/GridSetup';
import { operands, symbols, numeric, validFormula, formulaText, type Binary } from './modeling';
import type { MetricExpr, Measure, Dataset, ReportDocument } from './report';
const zero: MetricExpr = { kind: 'number', value: '0' };
function Expression({
  expr,
  update,
  metrics,
  condition = false,
  depth = 1,
}: {
  expr: MetricExpr;
  update: (e: MetricExpr) => void;
  metrics: Measure[];
  condition?: boolean;
  depth?: number;
}) {
  const t = useLabel();
  const first: MetricExpr = { kind: 'measure', measure: metrics[0]?.id ?? '' };
  function choose(value: string) {
    if (value.startsWith('ref:')) return update({ kind: 'measure', measure: value.slice(4) });
    if (value === 'number') return update(zero);
    if (value === 'round') return update({ kind: value, value: first, scale: 2 });
    if (value === 'abs') return update({ kind: value, value: first });
    if (value === 'if')
      return update({
        kind: value,
        condition: { kind: 'binary', op: 'gt', left: first, right: zero },
        then: first,
        else: zero,
      });
    update({
      kind: 'binary',
      op: value as Binary,
      left: expr.kind === 'binary' ? expr.left : first,
      right: expr.kind === 'binary' ? expr.right : zero,
    });
  }
  const child = (e: MetricExpr, fn: (e: MetricExpr) => void, test = false) => (
    <Expression expr={e} update={fn} metrics={metrics} depth={depth + 1} condition={test} />
  );
  return (
    <div className="flex flex-wrap items-center gap-1 rounded border border-blue-100 bg-white p-1">
      <select
        className={input + ' max-w-48'}
        aria-label={t('公式节点', 'Formula node')}
        value={
          expr.kind === 'binary'
            ? expr.op
            : expr.kind === 'measure'
              ? 'ref:' + expr.measure
              : expr.kind
        }
        onChange={(e) => choose(e.target.value)}
      >
        {!condition && (
          <>
            <option value="number">{t('常数', 'Constant')}</option>
            {metrics.map((m) => (
              <option key={m.id} value={'ref:' + m.id}>
                {m.label}
              </option>
            ))}
          </>
        )}
        {Object.entries(symbols)
          .filter(([op]) => condition !== ['add', 'sub', 'mul', 'div'].includes(op))
          .map(([op, mark]) => (
            <option key={op} disabled={depth >= 10} value={op}>
              {mark}
            </option>
          ))}
        {!condition && depth < 10 && (
          <>
            <option value="abs">ABS</option>
            <option value="round">ROUND</option>
            {depth < 9 && <option value="if">IF</option>}
          </>
        )}
      </select>
      {expr.kind === 'number' && (
        <input
          className={input + ' w-24'}
          aria-label={t('常数值', 'Constant value')}
          value={expr.value}
          onChange={(e) => update({ ...expr, value: e.target.value })}
        />
      )}
      {expr.kind === 'binary' && (
        <>
          {child(expr.left, (left) => update({ ...expr, left }))}
          {symbols[expr.op]}
          {child(expr.right, (right) => update({ ...expr, right }))}
        </>
      )}
      {expr.kind === 'if' && (
        <>
          {child(expr.condition, (condition) => update({ ...expr, condition }), true)}
          {t('则', 'Then')}
          {child(expr.then, (then) => update({ ...expr, then }))}
          {t('否则', 'Else')}
          {child(expr.else, (v) => update({ ...expr, else: v }))}
        </>
      )}
      {(expr.kind === 'round' || expr.kind === 'abs') &&
        child(expr.value, (value) => update({ ...expr, value }))}
      {expr.kind === 'round' && (
        <input
          className={input + ' w-16'}
          type="number"
          min={0}
          max={12}
          aria-label={t('舍入位数', 'Round scale')}
          value={expr.scale}
          onChange={(e) => update({ ...expr, scale: Number(e.target.value) })}
        />
      )}
    </div>
  );
}
type Op = Extract<Measure, { kind: 'aggregate' }>['op'] | 'countRows' | 'derived';
export function MetricBuilder({
  doc,
  ds,
  existing,
  cancel,
  save,
}: {
  existing?: Measure;
  cancel: () => void;
  doc: ReportDocument;
  ds: Dataset;
  save: (m: Measure) => void;
}) {
  const t = useLabel();
  const metrics = operands(doc, ds.id, existing?.id);
  const [name, label] = useState(existing?.label ?? '');
  const [op, operation] = useState<Op>(
    existing?.kind === 'aggregate'
      ? existing.op
      : existing?.kind === 'derived' || existing?.kind === 'countRows'
        ? existing.kind
        : ds.fields.some(numeric)
          ? 'sum'
          : 'countRows',
  );
  const fields = ds.fields.filter((f) => op === 'count' || numeric(f));
  const [selected, select] = useState(existing?.kind === 'aggregate' ? existing.field : '');
  const field = fields.find((f) => f.id === selected) ?? fields[0];
  const [percent, format] = useState(existing?.format.kind === 'percent');
  const [scale, round] = useState(existing?.format.scale ?? 2);
  const [expr, edit] = useState<MetricExpr>(
    existing?.kind === 'derived'
      ? existing.expr
      : {
          kind: 'binary',
          op: 'div',
          left: { kind: 'measure', measure: metrics[0]?.id ?? '' },
          right: metrics[1]
            ? { kind: 'measure', measure: metrics[1].id }
            : { kind: 'number', value: '1' },
        },
  );
  const duplicate = doc.measures.some(
    (m) => m.dataset === ds.id && m.id !== existing?.id && m.label === name.trim(),
  );
  const ok =
    op === 'derived'
      ? validFormula(expr, { ...doc, measures: metrics }, ds)
      : op === 'countRows' || !!field;
  const ops: Record<Op, string> = {
    sum: t('求和', 'Sum'),
    avg: t('平均', 'Average'),
    min: t('最小', 'Minimum'),
    max: t('最大', 'Maximum'),
    count: t('非空计数', 'Count'),
    countRows: t('记录数', 'Rows'),
    derived: t('派生公式', 'Formula'),
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">
          {t('指标名称', 'Measure name')}
          <input
            className={input}
            maxLength={80}
            value={name}
            onChange={(e) => label(e.target.value)}
          />
        </label>
        <label className="grid gap-1">
          {t('计算方式', 'Calculation')}
          <select className={input} value={op} onChange={(e) => operation(e.target.value as Op)}>
            {Object.entries(ops).map(([k, l]) => (
              <option
                key={k}
                value={k}
                disabled={
                  k === 'derived'
                    ? !metrics.length
                    : !['count', 'countRows'].includes(k) && !ds.fields.some(numeric)
                }
              >
                {l}
              </option>
            ))}
          </select>
        </label>
        {op !== 'derived' && op !== 'countRows' && (
          <label className="grid gap-1">
            {t('来源字段', 'Source field')}
            <select
              className={input}
              value={field?.id ?? ''}
              onChange={(e) => select(e.target.value)}
            >
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="grid gap-1">
          {t('显示格式', 'Display format')}
          <select
            className={input}
            value={percent ? 'percent' : 'number'}
            onChange={(e) => format(e.target.value === 'percent')}
          >
            <option value="number">{t('数字', 'Number')}</option>
            <option value="percent">{t('百分比', 'Percent')}</option>
          </select>
        </label>
        <label className="grid gap-1">
          {t('小数位', 'Decimal places')}
          <input
            className={input + ' w-20'}
            type="number"
            min={0}
            max={12}
            value={scale}
            onChange={(e) => round(Number(e.target.value))}
          />
        </label>
      </div>
      {op === 'derived' && (
        <>
          <Expression expr={expr} update={edit} metrics={metrics} />
          <p className="font-medium break-words text-blue-800">
            {name} = {formulaText(expr, doc)}
          </p>
        </>
      )}
      {duplicate && <p role="alert">{t('当前数据集已有同名指标', 'Measure name in use')}</p>}
      {!ok && (
        <p role="alert">
          {t('请核对指标引用、数字和公式层级', 'Check references, numbers and expression depth')}
        </p>
      )}
      <button
        className={btn}
        disabled={
          !name.trim() ||
          duplicate ||
          !ok ||
          !Number.isInteger(scale) ||
          scale < 0 ||
          scale > 12 ||
          (!existing && doc.measures.length >= 256)
        }
        onClick={() => {
          const common = {
            id: existing?.id ?? uid(),
            rules: existing?.rules,
            dataset: ds.id,
            label: name.trim(),
            format: {
              grouping: true,
              ...existing?.format,
              kind: percent ? ('percent' as const) : ('number' as const),
              scale,
            },
          };
          save(
            op === 'derived'
              ? { ...common, kind: 'derived', expr }
              : op === 'countRows'
                ? { ...common, kind: 'countRows' }
                : { ...common, kind: 'aggregate', field: field.id, op },
          );
        }}
      >
        {existing ? t('更新指标', 'Update measure') : t('添加指标', 'Add measure')}
      </button>
      {existing && (
        <button className={btn + ' ml-2'} onClick={cancel}>
          {t('取消修改', 'Cancel edit')}
        </button>
      )}
    </div>
  );
}
