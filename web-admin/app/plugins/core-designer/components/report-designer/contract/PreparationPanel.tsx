import { SampleProfile } from './SampleProfile';
import { stageChanges } from './stageChanges';
import { FieldTrace, useOperations } from './FieldTracePanel';
import { Operations } from './Operations';
import { useEffect, useRef, useState } from 'react';
import { type Recipe, type Inspection, inspect } from './catalog';
import {
  appended,
  expression,
  kinds,
  move,
  projection,
  validName,
  type Kind,
  type Metric,
  type Stage,
  type Transform,
} from './preparation';
import { buttonClass as btn, inputClass as input, useLabel } from './grid/GridSetup';
import { formulaText } from './grid/language';
import { numeric } from './modeling';
import type { Field } from './report';

export function useNames() {
  const t = useLabel();
  return {
    source: t('画布结果', 'Canvas output'),
    clean: t('清洗', 'Clean'),
    filter: t('筛选', 'Filter'),
    sort: t('排序', 'Sort'),
    dedupe: t('去重', 'Deduplicate'),
    calculate: t('计算字段', 'Calculate'),
    append: t('合并追加', 'Append'),
    group: t('分组汇总', 'Group'),
    pivot: t('透视', 'Pivot'),
    unpivot: t('逆透视', 'Unpivot'),
  };
}
const primary = 'report-action';
type Props = {
  diagnostic: string;
  onEditing: (v: boolean) => void;
  recipe: Recipe;
  result?: Inspection;
  change: (next: Recipe) => void;
};
export function PreparationPanel({ recipe, result, change, diagnostic, onEditing }: Props) {
  const t = useLabel(),
    names = useNames();
  const steps = recipe.steps ?? [];
  const [selected, select] = useState(steps.length);
  const [editing, edit] = useState<{ kind: Kind; at: number }>();
  useEffect(() => {
    onEditing(!!editing);
    return () => onEditing(false);
  }, [onEditing, editing]);
  const [prefix, show] = useState<{ recipe: Recipe; stage?: Stage }>();
  const [loading, wait] = useState(false);
  const [error, fail] = useState('');
  const index = Math.min(steps.length, selected);
  const stages = result?.stages;
  const stage =
    stages?.[index] ??
    (prefix?.recipe === recipe && prefix.stage?.index === index ? prefix.stage : undefined);
  const output =
    stage ?? (result && index === steps.length ? { ...result, output: result.count } : undefined);
  const prior = index > 0 ? stages?.[index - 1] : undefined;
  const delta = prior && stage ? stageChanges(prior, stage) : undefined;
  const fieldName = (id: string, fields: Field[]) =>
    fields.find((f) => f.id === id)?.label ?? t('字段已变化', 'Field changed');
  const summary = (step: Transform, i: number) => {
    const before = stages?.[i - 1]?.fields ?? projection(recipe, i - 1).fields;
    if (step.kind === 'append') return step.dataset;
    if (step.kind === 'calculate' || step.kind === 'unpivot') return step.label;
    if (step.kind === 'pivot') return step.columns.map((c) => c.value).join(' · ');
    if ('keys' in step) return step.keys.map((k) => fieldName(k, before)).join(' · ');
    return fieldName(step.field, before);
  };
  const drag = useRef<number>(-1);
  function apply(next: Transform[], i: number) {
    change({ ...recipe, steps: next });
    edit(undefined);
    select(i);
    show(undefined);
    fail('');
  }
  async function choose(i: number) {
    select(i);
    fail('');
    if (result || loading) return;
    wait(true);
    try {
      const partial = await inspect(recipe, i);
      show({
        recipe,
        stage: partial.stages?.[i] ?? {
          index: i,
          input: partial.count,
          output: partial.count,
          pass: 0,
          kind: 'source',
          ...partial,
        },
      });
    } catch {
      fail(t('此步无法执行，请从前一步检查配置。', 'Check the preceding step and field mappings.'));
    } finally {
      wait(false);
    }
  }
  return (
    <section data-testid="preparation" className="space-y-3 rounded-xl border bg-white p-4 text-sm">
      <Operations />
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-semibold">
          {t('数据加工流水线', 'Data preparation')} · {steps.length}/32
        </h2>
        <label className="flex items-center gap-2 text-sm">
          <input
            data-testid="exchange-toggle"
            type="checkbox"
            checked={!!recipe.distributed}
            disabled={steps.some((s) => s.kind === 'group' && s.scaled)}
            onChange={(e) => change({ ...recipe, distributed: e.target.checked })}
          />
          {t('分布式加工', 'Distributed preparation')}
        </label>
        {stages?.length ? (
          <span
            data-testid="prep-plan"
            className="rounded bg-emerald-50 px-2 py-1 text-emerald-800"
          >
            {steps.length} {t('步骤', 'steps')} → {stages.at(-1)?.pass} {t('执行批次', 'passes')} ·{' '}
            {t('合并扫描', 'Scans saved')} {steps.length - stages.at(-1)!.pass}
          </span>
        ) : null}
      </header>
      {recipe.distributed && (
        <div
          className="rounded border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs leading-6 text-indigo-950"
          data-testid="exchange-plan"
        >
          {t(
            '每次重新授权读取，按内容复用一小时内的加密检查点。',
            'Reauthorize on every read. Reuse encrypted checkpoints by content for one hour.',
          )}
          {result?.exchange && (
            <div className="flex flex-wrap gap-x-5">
              <strong>
                {result.exchange.materialized
                  ? t('命中物化结果', 'Materialized result reused')
                  : t('已刷新', 'Refreshed')}
              </strong>
              <span>
                {t('分区复用', 'Partitions reused')} {result.exchange.reused}/
                {result.exchange.partitions}
              </span>
              <span>
                SQL {result.exchange.sqlOperators} {t('算子', 'operators')} →{' '}
                {result.exchange.sqlStatements} {t('模板', 'templates')}
              </span>
              <span>
                {t('参与节点', 'Contributing nodes')} {result.exchange.workers}
              </span>
              <span>
                {t('重试', 'Retries')} {result.exchange.retries}
              </span>
            </div>
          )}
        </div>
      )}
      {result?.cost && (
        <div
          data-testid="scale-cost"
          className="rounded border border-sky-200 bg-sky-50 p-3 text-xs leading-6 text-sky-950"
        >
          <strong>{t('SQL 分批汇总', 'SQL partial aggregation')}</strong> ·{' '}
          {t('输入上限', 'Row limit')} {result.cost.inputBudget} ·{' '}
          {t('按每列 16 字节估算', 'At 16 bytes per field')}{' '}
          {(result.cost.projectedBytes / 1048576).toFixed(1)} MiB
          <div>
            {t('实际扫描', 'Scanned')} {result.cost.inputRows} → {t('部分结果', 'Partials')}{' '}
            {result.cost.partialRows} → {t('输出组', 'Groups')} {result.count} ·{' '}
            {t('加密溢写', 'Encrypted spills')} {result.cost.spillRuns} ·{' '}
            {(result.cost.spillBytes / 1048576).toFixed(2)} MiB
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {kinds.map((kind) => (
          <button
            key={kind}
            data-testid={'add-' + kind}
            className={btn + ' aria-pressed:bg-blue-100'}
            aria-pressed={editing?.kind === kind}
            disabled={steps.length >= 32 || !!editing}
            onClick={() => edit({ kind, at: steps.length })}
          >
            ＋ {names[kind]}
          </button>
        ))}
      </div>
      {diagnostic && (
        <p role="alert" className="rounded bg-amber-50 p-2 text-amber-900">
          {diagnostic}
        </p>
      )}
      {editing && (
        <StepForm
          key={editing.at + editing.kind}
          recipe={recipe}
          kind={editing.kind}
          at={editing.at}
          close={() => edit(undefined)}
          save={(step) => {
            const next = [...steps];
            next[editing.at] = step;
            apply(next, editing.at + 1);
          }}
        />
      )}
      {!!steps.length && (
        <div className="grid gap-3 lg:grid-cols-[200px_minmax(0,1fr)]">
          <div className="max-h-[650px] space-y-1 overflow-y-auto">
            {Array.from({ length: steps.length + 1 }, (_, i) => {
              const step = steps[i - 1],
                trace = stages?.[i];
              return (
                <button
                  key={i}
                  data-testid={'stage-' + i}
                  draggable={i > 0 && !editing}
                  disabled={!!editing || loading}
                  aria-pressed={index === i}
                  className="block w-full rounded-lg border px-3 py-2 text-left hover:bg-slate-50 aria-pressed:border-blue-500 aria-pressed:bg-blue-50"
                  onClick={() => void choose(i)}
                  onDragStart={(e) => {
                    drag.current = i - 1;
                    e.dataTransfer.setData('text/plain', String(i));
                  }}
                  onDragEnd={() => (drag.current = -1)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (!editing && drag.current >= 0 && i > 0)
                      apply(move(steps, drag.current, i - 1), i);
                  }}
                >
                  <span className="font-medium">
                    {i ? i + ' · ' : ''}
                    {names[step?.kind ?? 'source']}
                  </span>
                  <small className="block truncate text-slate-600">
                    {step && summary(step, i)}
                  </small>
                  {trace && (
                    <small className="block text-blue-700">
                      {trace.input} → {trace.output} {t('行', 'rows')}{' '}
                      {i ? ' · ' + t('批次 ', 'Pass ') + trace.pass : ''}
                    </small>
                  )}
                </button>
              );
            })}
          </div>
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="mr-auto">
                {t('步骤预览', 'Step preview')} · {index}
              </strong>
              {index > 0 && !editing && (
                <>
                  <button
                    className={btn}
                    disabled={index === 1}
                    onClick={() => apply(move(steps, index - 1, index - 2), index - 1)}
                  >
                    {t('上移', 'Up')}
                  </button>
                  <button
                    className={btn}
                    disabled={index === steps.length}
                    onClick={() => apply(move(steps, index - 1, index), index + 1)}
                  >
                    {t('下移', 'Down')}
                  </button>
                  <button
                    className={btn}
                    onClick={() => edit({ kind: steps[index - 1].kind, at: index - 1 })}
                  >
                    {t('编辑步骤', 'Edit step')}
                  </button>
                  <button
                    className={btn}
                    onClick={() =>
                      apply(
                        steps.filter((_, i) => i !== index - 1),
                        index - 1,
                      )
                    }
                  >
                    {t('删除步骤', 'Remove step')}
                  </button>
                </>
              )}
            </div>
            {output ? (
              <div data-testid="stage-preview" className="space-y-2">
                {stage && index > 0 && stage.kind !== 'source' && (
                  <div className="stage-delta" data-testid="step-changes">
                    <strong>
                      {names[stage.kind]} · {stage.input} → {stage.output} {t('行', 'rows')}
                    </strong>
                    {delta && (
                      <>
                        {delta.added.length > 0 && (
                          <span>
                            {t('新增', 'Added')} · {delta.added.join('、')}
                          </span>
                        )}
                        {delta.removed.length > 0 && (
                          <span>
                            {t('移除', 'Removed')} · {delta.removed.join('、')}
                          </span>
                        )}
                        {delta.changed.length > 0 && (
                          <span>
                            {t('字段变化', 'Changed')} · {delta.changed.join('、')}
                          </span>
                        )}
                        {delta.grainChanged && <span>{t('分组粒度已变化', 'Grain changed')}</span>}
                      </>
                    )}
                  </div>
                )}
                <FieldTrace
                  key={index}
                  recipe={recipe}
                  index={index}
                  fields={output.fields}
                  stages={stages}
                  names={names}
                />
                <p className="text-xs text-slate-600">
                  {output.output} {t('行', 'rows')} · {output.fields.length} {t('列', 'columns')} ·{' '}
                  {t('粒度', 'Grain')}{' '}
                  {output.grain.map((k) => fieldName(k, output.fields)).join(' + ')}
                </p>
                <SampleProfile rows={output.sample} fields={output.fields} />
                <div className="max-h-72 overflow-auto rounded border">
                  <table className="w-full text-left text-xs whitespace-nowrap">
                    <thead className="sticky top-0 bg-slate-100">
                      <tr>
                        {output.fields.map((f) => (
                          <th key={f.id} className="p-2">
                            {f.label}
                            <small className="block font-normal text-slate-500">{f.type}</small>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {output.sample.map((row, i) => (
                        <tr key={i} className="border-t">
                          {output.fields.map((f) => (
                            <td key={f.id} className="max-w-64 truncate p-2">
                              {String(row[f.id] ?? '—')}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!output.output && <p className="p-3">{t('无匹配记录', 'No matching rows')}</p>}
                </div>
              </div>
            ) : (
              <p className="text-slate-600">
                {error ||
                  (loading
                    ? t('正在读取…', 'Loading…')
                    : t(
                        '选择步骤查看样本。若后续配置无效，可单独预览前序步骤。',
                        'Select a step to inspect its sample, even if later steps are invalid.',
                      ))}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

const emptyMetric: Metric = { id: '', label: '', op: 'sum', field: '' };
function initial(kind: Kind): Transform {
  switch (kind) {
    case 'clean':
    case 'filter':
      return { kind, field: '', op: kind === 'clean' ? 'trim' : 'eq', find: '', value: '' };
    case 'append':
      return { kind, dataset: '', mapping: {} };
    case 'calculate':
      return { kind, id: '', label: '', expr: { kind: 'number', value: '0' } };
    case 'group':
      return { kind, keys: [], metrics: [emptyMetric] };
    case 'pivot':
      return { kind, keys: [], field: '', op: 'sum', axis: '', columns: [{ id: '', value: '' }] };
    case 'unpivot':
      return {
        kind,
        columns: [],
        axis: 'category',
        id: 'amount',
        label: 'amount',
        dropNull: false,
      };
    case 'sort':
      return { kind, field: '', direction: 'asc' };
    case 'dedupe':
      return { kind, keys: [] };
  }
}

function StepForm({
  recipe,
  kind,
  at,
  save,
  close,
}: {
  recipe: Recipe;
  kind: Kind;
  at: number;
  save: (step: Transform) => void;
  close: () => void;
}) {
  const t = useLabel(),
    names = useNames();
  const { fields, grain } = projection(recipe, at);
  const original = recipe.steps?.[at];
  const [s, set] = useState<Transform>(original ?? initial(kind));
  const [source, write] = useState(
    original?.kind === 'calculate' ? formulaText(original.expr) : '=',
  );
  const area = useRef<HTMLTextAreaElement>(null);
  function insert(value: string) {
    const target = area.current;
    if (!target) return;
    const a = target.selectionStart,
      b = target.selectionEnd;
    write(source.slice(0, a) + value + source.slice(b));
    requestAnimationFrame(() => {
      target.focus();
      target.setSelectionRange(a + value.length, a + value.length);
    });
  }
  const parsed = expression(source, fields);
  const sources = recipe.document.datasets
    .slice(1)
    .filter(
      (d) =>
        (!appended(recipe, d.id) || (original?.kind === 'append' && original.dataset === d.id)) &&
        !recipe.joins.some((j) => j.parent === d.id) &&
        !recipe.document.measures.some((m) => m.dataset === d.id) &&
        !recipe.summaries?.some((x) => x.dataset === d.id) &&
        !recipe.distincts?.some((x) => x.dataset === d.id),
    );
  const { agg, clean, filter } = useOperations();
  const options = (
    label: string,
    value: string,
    choices: Record<string, string>,
    fn: (v: string) => void,
  ) => (
    <label className="grid gap-1">
      {label}
      <select className={input + ' max-w-56'} value={value} onChange={(e) => fn(e.target.value)}>
        <option disabled value="">
          {t('请选择', 'Choose')}
        </option>
        {Object.entries(choices).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  const field = (label: string, value: string, fn: (v: string) => void, list = fields) =>
    options(label, value, Object.fromEntries(list.map((f) => [f.id, f.label])), fn);
  const text = (label: string, value: string, fn: (v: string) => void) => (
    <label className="grid gap-1">
      {label}
      <input
        className={input + ' w-40'}
        value={value}
        maxLength={128}
        onChange={(e) => fn(e.target.value)}
      />
    </label>
  );
  const multi = (
    label: string,
    ids: string[],
    fn: (ids: string[]) => void,
    list: Field[] = fields,
  ) => (
    <fieldset className="flex flex-wrap gap-3">
      <legend className="mb-1 font-medium">{label}</legend>
      {list.map((f) => (
        <label key={f.id} className="flex items-center gap-1">
          <input
            type="checkbox"
            value={f.id}
            checked={ids.includes(f.id)}
            onChange={(e) => fn(e.target.checked ? [...ids, f.id] : ids.filter((x) => x !== f.id))}
          />
          {f.label}
        </label>
      ))}
    </fieldset>
  );
  const measure = (
    m: Pick<Metric, 'field' | 'op'>,
    update: (patch: Partial<Pick<Metric, 'field' | 'op'>>) => void,
  ) => (
    <>
      {options(t('聚合函数', 'Aggregate'), m.op, agg, (op) => update({ op, field: '' }))}
      {field(
        t('值字段', 'Value field'),
        m.field,
        (field) => update({ field }),
        ['count', 'distinct'].includes(m.op) ? fields : fields.filter(numeric),
      )}
    </>
  );
  const out = (
    m: Pick<Metric, 'id' | 'label'>,
    update: (patch: Partial<Pick<Metric, 'id' | 'label'>>) => void,
  ) => (
    <>
      {text(t('输出编码', 'Output code'), m.id, (id) => update({ id }))}
      {text(t('显示名称', 'Display name'), m.label, (label) => update({ label }))}
    </>
  );
  const exists = (id: string) => fields.some((f) => f.id === id);
  const validOutput = (m: Pick<Metric, 'id' | 'label'>) => validName(m.id) && !!m.label.trim();
  const unique = (ids: string[]) => ids.length === new Set(ids).size;
  const valid = () => {
    switch (s.kind) {
      case 'sort':
        return exists(s.field);
      case 'clean':
      case 'filter':
        return exists(s.field) && (s.op !== 'replace' || !!s.find);
      case 'calculate':
        return validOutput(s) && !exists(s.id) && !!parsed.expr;
      case 'dedupe':
        return !!s.keys.length && s.keys.every(exists);
      case 'append':
        return (
          !!s.dataset &&
          fields.every((f) =>
            sources
              .find((d) => d.id === s.dataset)
              ?.fields.some((x) => x.id === s.mapping[f.id] && x.type === f.type),
          )
        );
      case 'group':
        return (
          !!s.keys.length &&
          s.keys.every(exists) &&
          s.metrics.every((m) => validOutput(m) && exists(m.field)) &&
          unique([...s.keys, ...s.metrics.map((m) => m.id)])
        );
      case 'pivot':
        return (
          !!s.keys.length &&
          s.keys.every(exists) &&
          !s.keys.includes(s.axis) &&
          exists(s.axis) &&
          exists(s.field) &&
          s.columns.every((c) => validName(c.id) && !!c.value.trim()) &&
          unique([...s.keys, ...s.columns.map((c) => c.id)]) &&
          unique(s.columns.map((c) => c.value))
        );
      case 'unpivot':
        return (
          validOutput(s) &&
          validName(s.axis) &&
          !!s.columns.length &&
          s.columns.every(
            (id) =>
              exists(id) &&
              !grain.includes(id) &&
              fields.find((f) => f.id === id)?.type ===
                fields.find((f) => f.id === s.columns[0])?.type,
          ) &&
          unique([
            ...fields.filter((f) => !s.columns.includes(f.id)).map((f) => f.id),
            s.axis,
            s.id,
          ])
        );
    }
  };
  const row = 'flex flex-wrap items-end gap-3';
  return (
    <div
      data-testid="step-form"
      className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/40 p-3"
    >
      <strong>
        {at + 1} · {names[kind]}
      </strong>
      {s.kind === 'sort' && (
        <div className={row}>
          {field(t('排序字段', 'Sort field'), s.field, (field) => set({ ...s, field }))}
          {options(
            t('排序方向', 'Direction'),
            s.direction,
            { asc: t('升序', 'Ascending'), desc: t('降序', 'Descending') },
            (d) => set({ ...s, direction: d === 'desc' ? 'desc' : 'asc' }),
          )}
          <small>{t('空值排在最后，同值保留原顺序', 'Nulls last, stable ties')}</small>
        </div>
      )}
      {(s.kind === 'clean' || s.kind === 'filter') && (
        <div className={row}>
          {options(t('处理方式', 'Operation'), s.op, s.kind === 'clean' ? clean : filter, (op) =>
            set({ ...s, op, field: '' }),
          )}
          {field(
            t('处理字段', 'Input field'),
            s.field,
            (field) => set({ ...s, field }),
            ['trim', 'upper', 'lower', 'replace', 'contains'].includes(s.op)
              ? fields.filter((f) => f.type === 'string')
              : fields,
          )}
          {s.op === 'replace' && text(t('查找', 'Find'), s.find, (find) => set({ ...s, find }))}
          {(s.kind === 'filter' || s.op === 'fill' || s.op === 'replace') &&
            text(t('处理值', 'Value'), s.value, (value) => set({ ...s, value }))}
        </div>
      )}
      {s.kind === 'dedupe' &&
        multi(t('按选中列保留首行', 'Keep first by keys'), s.keys, (keys) => set({ ...s, keys }))}
      {s.kind === 'calculate' && (
        <>
          <div className={row}>{out(s, (p) => set({ ...s, ...p }))}</div>
          <div className="flex flex-wrap gap-1">
            {fields.filter(numeric).map((f) => (
              <button
                key={f.id}
                className={btn}
                title={'@' + f.id}
                onClick={() => insert('@' + f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <textarea
            ref={area}
            className={input + ' w-full font-mono'}
            aria-label={t('计算表达式', 'Expression')}
            value={source}
            onChange={(e) => write(e.target.value)}
            maxLength={4096}
          />
          <div className="flex flex-wrap gap-1">
            {['+', '-', '*', '/', 'IF(', 'ABS(', 'ROUND(', ')', ','].map((v) => (
              <button key={v} className={btn} onClick={() => insert(v)}>
                {v}
              </button>
            ))}
          </div>
          <p className="text-xs">
            {parsed.expr
              ? t('依赖字段', 'Dependencies') +
                ' · ' +
                parsed.dependencies?.map((k) => fields.find((f) => f.id === k)?.label).join(', ')
              : source === '='
                ? t(
                    '以 = 开头，点击字段插入引用，例如 =ROUND(@amount*0.9,2)',
                    'Start with = and insert fields, e.g. =ROUND(@amount*0.9,2)',
                  )
                : t('请检查字符位置 ', 'Check position ') +
                  parsed.at +
                  ' · ' +
                  t(
                    '仅支持数值字段、四则运算、比较、IF、ABS 和 ROUND',
                    'Use numeric fields, arithmetic, comparisons, IF, ABS and ROUND',
                  )}
          </p>
        </>
      )}
      {s.kind === 'append' && (
        <>
          <p>
            {t(
              '选择画布中未汇总的叶节点作为追加来源，替代其关联。按列对齐后保留全部行，重复粒度需再去重或汇总。',
              'Append an unaggregated leaf instead of joining it. Resolve duplicate keys in a later step.',
            )}
          </p>
          {options(
            t('追加来源', 'Append source'),
            s.dataset,
            Object.fromEntries(sources.map((d) => [d.id, d.id])),
            (dataset) => {
              const src = sources.find((d) => d.id === dataset)!;
              set({
                ...s,
                dataset,
                mapping: Object.fromEntries(
                  fields.map((f) => [
                    f.id,
                    src.fields.some((x) => x.id === f.id && x.type === f.type) ? f.id : '',
                  ]),
                ),
              });
            },
          )}
          {s.dataset && (
            <div className={row}>
              {fields.map((f) => (
                <div key={f.id}>
                  {field(
                    f.label + ' ←',
                    s.mapping[f.id] ?? '',
                    (v) => set({ ...s, mapping: { ...s.mapping, [f.id]: v } }),
                    sources
                      .find((d) => d.id === s.dataset)
                      ?.fields.filter((x) => x.type === f.type) ?? [],
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {(s.kind === 'group' || s.kind === 'pivot') &&
        multi(t('分组键', 'Group keys'), s.keys, (keys) => set({ ...s, keys }))}
      {s.kind === 'group' && (
        <>
          {(s.scaled ||
            (at === 0 &&
              recipe.document.datasets.length === 1 &&
              recipe.document.datasets[0].source.kind === 'namedQuery')) && (
            <label className="block rounded bg-sky-50 p-2">
              <input
                type="checkbox"
                disabled={recipe.distributed}
                checked={!!s.scaled}
                onChange={(e) => set({ ...s, scaled: e.target.checked })}
              />{' '}
              {t('SQL 分批汇总', 'SQL partial aggregation')}
              <span className="block text-xs text-slate-600">
                {t(
                  '仅一个汇总步骤。查询选三列，整数粒度键、整数组键和小数值。支持求和、计数、平均、最大和最小。',
                  'One group step only. Select an integer grain, an integer group and a decimal value. Supports sum, count, average, max and min.',
                )}
              </span>
            </label>
          )}
          {s.metrics.map((m, i) => {
            const update = (patch: Partial<Metric>) =>
              set({ ...s, metrics: s.metrics.map((x, j) => (i === j ? { ...x, ...patch } : x)) });
            return (
              <div key={i} className={row}>
                {measure(m, update)}
                {out(m, update)}
                <button
                  disabled={s.metrics.length === 1}
                  className={btn}
                  onClick={() => set({ ...s, metrics: s.metrics.filter((_, j) => j !== i) })}
                >
                  −
                </button>
              </div>
            );
          })}
          <button
            className={btn}
            disabled={s.metrics.length >= 64}
            onClick={() => set({ ...s, metrics: [...s.metrics, emptyMetric] })}
          >
            {t('新增聚合列', 'Add measure')}
          </button>
        </>
      )}
      {s.kind === 'pivot' && (
        <>
          <div className={row}>
            {field(t('类别字段', 'Category field'), s.axis, (axis) => set({ ...s, axis }))}
            {measure(s, (p) => set({ ...s, ...p }))}
          </div>
          {s.columns.map((m, i) => {
            const update = (patch: Partial<typeof m>) =>
              set({ ...s, columns: s.columns.map((x, j) => (i === j ? { ...x, ...patch } : x)) });
            return (
              <div key={i} className={row}>
                {text(t('类别值', 'Category value'), m.value, (value) => update({ value }))}
                {text(t('列编码', 'Column code'), m.id, (id) => update({ id }))}
                <button
                  className={btn}
                  disabled={s.columns.length === 1}
                  onClick={() => set({ ...s, columns: s.columns.filter((_, j) => j !== i) })}
                >
                  −
                </button>
              </div>
            );
          })}
          <button
            className={btn}
            disabled={s.columns.length >= 64}
            onClick={() => set({ ...s, columns: [...s.columns, { id: '', value: '' }] })}
          >
            {t('新增透视列', 'Add pivot column')}
          </button>
        </>
      )}
      {s.kind === 'unpivot' && (
        <>
          {multi(
            t('展开同类型列', 'Expand columns of one type'),
            s.columns,
            (columns) => set({ ...s, columns }),
            fields.filter((f) => !grain.includes(f.id)),
          )}
          <div className={row}>
            {text(t('类别编码', 'Category code'), s.axis, (axis) => set({ ...s, axis }))}
            {out(s, (p) => set({ ...s, ...p }))}
            <label>
              <input
                type="checkbox"
                checked={s.dropNull}
                onChange={(e) => set({ ...s, dropNull: e.target.checked })}
              />{' '}
              {t('跳过空值', 'Skip nulls')}
            </label>
          </div>
        </>
      )}
      <div className={row}>
        <button
          className={primary}
          disabled={!valid()}
          onClick={() => save(s.kind === 'calculate' ? { ...s, expr: parsed.expr! } : s)}
        >
          {t('应用步骤', 'Apply step')}
        </button>
        <button className={btn} onClick={close}>
          {t('取消', 'Cancel')}
        </button>
        <small>
          {t(
            '输出编码以字母开头，只含字母、数字与下划线，且不能重复。',
            'Use unique column identifiers starting with a letter.',
          )}
        </small>
      </div>
    </div>
  );
}
