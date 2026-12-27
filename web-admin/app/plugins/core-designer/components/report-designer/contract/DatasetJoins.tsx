import { useState } from 'react';
import { allowed, parentOf, type Recipe, type Join } from './catalog';
import { inputClass as input, buttonClass as btn, useLabel } from './grid/GridSetup';
import { uid } from './grid/commands';
import type { Dataset, Measure } from './report';
import { numeric } from './modeling';
export function JoinPanel({
  recipe,
  ds,
  change,
}: {
  recipe: Recipe;
  ds: Dataset;
  change: (r: Recipe) => void;
}) {
  const t = useLabel();
  const join = recipe.joins.find((j) => j.dataset === ds.id)!;
  const first = recipe.document.measures.find((m) => m.dataset === ds.id);
  const [field, select] = useState(
    first?.kind === 'aggregate' ? first.field : (ds.fields.find(numeric)?.id ?? ''),
  );
  const [op, operation] = useState<'sum' | 'avg' | 'min' | 'max' | 'countRows'>(
    first?.kind === 'aggregate' && first.op !== 'count'
      ? first.op
      : first?.kind === 'countRows'
        ? 'countRows'
        : field
          ? 'sum'
          : 'countRows',
  );
  const master = parentOf(recipe, join);
  const update = (patch: Partial<Join>) =>
    change({ ...recipe, joins: recipe.joins.map((j) => (j === join ? { ...j, ...patch } : j)) });
  const outputs = recipe.document.measures.filter((m) => m.dataset === ds.id);
  const [target, pickOutput] = useState<string>();
  const output =
    outputs.find((m) => m.id === target) ?? (target === undefined ? outputs[0] : undefined);
  return (
    <div className="space-y-2 border-t pt-3">
      <label>
        {t('上游模型', 'Parent source')}{' '}
        <select
          className={input}
          value={master.id}
          onChange={(e) => {
            const parent = recipe.document.datasets.find((d) => d.id === e.target.value)!;
            update({
              parent: parent.id,
              weightField: undefined,
              keys: parent.grain.map((id) => ({ master: id, detail: '' })),
            });
          }}
        >
          {recipe.document.datasets
            .filter((d) => allowed(recipe, d.id, ds.id))
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.id}
              </option>
            ))}
        </select>
      </label>
      {join.keys.map((k, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <select
            className={input}
            aria-label={t('主表键', 'Master key')}
            value={k.master}
            onChange={(e) =>
              update({
                keys: join.keys.map((x, n) =>
                  i === n ? { master: e.target.value, detail: '' } : x,
                ),
              })
            }
          >
            {master.fields
              .filter((f) => !f.nullable)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </select>
          →{' '}
          <select
            aria-label={t('明细键', 'Detail key')}
            className={input}
            value={k.detail}
            onChange={(e) =>
              update({
                keys: join.keys.map((x, n) => (i === n ? { ...x, detail: e.target.value } : x)),
              })
            }
          >
            <option value="">{t('选择同类型键', 'Match key type')}</option>
            {ds.fields
              .filter(
                (f) => !f.nullable && f.type === master.fields.find((m) => m.id === k.master)?.type,
              )
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </select>
          <button
            className={btn}
            disabled={join.keys.length === 1}
            onClick={() => update({ keys: join.keys.filter((_, n) => i !== n) })}
          >
            −
          </button>
        </div>
      ))}
      <button
        className={btn}
        disabled={join.keys.length >= master.fields.filter((f) => !f.nullable).length}
        onClick={() =>
          update({
            keys: [
              ...join.keys,
              {
                master: master.fields
                  .filter((f) => !f.nullable)
                  .map((f) => f.id)
                  .find((id) => !join.keys.some((k) => k.master === id))!,
                detail: '',
              },
            ],
          })
        }
      >
        {t('增加关联键', 'Add key')}
      </button>
      <div className="flex flex-wrap gap-4">
        <label>
          <input
            type="checkbox"
            checked={!!join.splitEqually}
            onChange={(e) =>
              update({ splitEqually: e.target.checked, unique: false, weightField: undefined })
            }
          />
          {t('桥表均摊', 'Split by bridge')}
        </label>
        <label>
          {t('桥表分摊权重', 'Bridge weight')}{' '}
          <select
            className={input}
            value={join.weightField ?? ''}
            onChange={(e) =>
              update({
                weightField: e.target.value || undefined,
                splitEqually: false,
                unique: false,
              })
            }
          >
            <option value="">{t('不按权重分摊', 'No weighting')}</option>
            {master.fields.filter(numeric).map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        {join.weightField && (
          <p className="basis-full text-xs text-blue-800">
            {t(
              '末级金额按上游权重占比分摊。相同归属只计一次，权重必须一致且非负。尾差优先分给余数最大的归属。',
              'Split leaf sums by parent weight. Duplicate owners count once and must have identical nonnegative weights. Largest remainders receive residual units first.',
            )}
          </p>
        )}
        {join.splitEqually && (
          <p className="basis-full text-xs text-blue-800">
            {t(
              '仅用于末级求和。相同归属只分一次，尾差按主表粒度键的文本顺序分配。',
              'Leaf sums only. Duplicate owners count once. Residuals follow master keys in text order.',
            )}
          </p>
        )}
        {(['unique', 'rejectOrphans', 'fillZero'] as const).map((key, i) => (
          <label key={key}>
            <input
              type="checkbox"
              disabled={key === 'unique' && (!!join.splitEqually || !!join.weightField)}
              checked={join[key]}
              onChange={(e) => update({ [key]: e.target.checked })}
            />{' '}
            {t(
              ['要求一对一', '拒绝孤立明细', '缺失补零'][i],
              ['One to one', 'Reject orphans', 'Zero fill'][i],
            )}
          </label>
        ))}
      </div>
      {ds.source.kind !== 'semantic' && (
        <div className="flex flex-wrap gap-2">
          {outputs.length > 0 && (
            <select
              aria-label={t('输出指标', 'Output measure')}
              value={output?.id ?? ''}
              className={input}
              onChange={(e) => {
                pickOutput(e.target.value);
                const m = outputs.find((x) => x.id === e.target.value);
                if (m?.kind === 'aggregate') {
                  operation(m.op === 'count' ? 'countRows' : m.op);
                  select(m.field);
                } else if (m?.kind === 'countRows') operation('countRows');
              }}
            >
              <option value="">{t('新增汇总', 'New aggregate')}</option>
              {outputs.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
          <select
            className={input}
            aria-label={t('汇总方式', 'Aggregation')}
            value={op}
            onChange={(e) => operation(e.target.value as typeof op)}
          >
            {['sum', 'avg', 'min', 'max', 'countRows'].map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          {op !== 'countRows' && (
            <select
              className={input}
              aria-label={t('汇总字段', 'Aggregate field')}
              value={field}
              onChange={(e) => select(e.target.value)}
            >
              {ds.fields.filter(numeric).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          )}
          <button
            className={btn}
            disabled={!field && op !== 'countRows'}
            onClick={() => {
              const base = {
                id: output?.id ?? uid(),
                dataset: ds.id,
                label:
                  ds.id +
                  ' · ' +
                  (op === 'countRows'
                    ? t('记录数', 'Rows')
                    : ds.fields.find((f) => f.id === field)?.label) +
                  ' ' +
                  op,
                format: { kind: 'number' as const, scale: 2 },
              };
              const metric: Measure =
                op === 'countRows'
                  ? { ...base, kind: op }
                  : { ...base, kind: 'aggregate', op, field };
              pickOutput(metric.id);
              change({
                ...recipe,
                document: {
                  ...recipe.document,
                  measures: [...recipe.document.measures.filter((m) => m.id !== metric.id), metric],
                },
              });
            }}
          >
            {t('设置汇总', 'Set aggregate')}
          </button>
        </div>
      )}
    </div>
  );
}
