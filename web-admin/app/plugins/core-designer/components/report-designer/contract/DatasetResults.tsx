import { SampleProfile } from './SampleProfile';
import { parentOf, type Inspection, type Recipe } from './catalog';
import { useLabel } from './grid/GridSetup';
export function Lineage({ recipe }: { recipe: Recipe }) {
  const t = useLabel();
  const field = (ds: string, id: string) =>
    ds +
    ' · ' +
    (recipe.document.datasets.find((d) => d.id === ds)?.fields.find((f) => f.id === id)?.label ??
      t('字段已移除', 'Removed field'));
  function allocation(dataset: string) {
    const join = recipe.joins.find((j) => j.dataset === dataset);
    if (join?.weightField)
      return (
        t(' · 按权重分摊：', ' · Weighted by ') + field(parentOf(recipe, join).id, join.weightField)
      );
    return join?.splitEqually ? t(' · 按归属均摊', ' · Equal share by owner') : '';
  }
  const definitions = new Map<string, { title: string; description: string }>();
  for (const d of recipe.document.datasets)
    for (const f of d.fields)
      if (d === recipe.document.datasets[0])
        definitions.set(f.id, { title: f.label, description: field(d.id, f.id) });
  for (const m of recipe.document.measures)
    definitions.set(m.id, {
      title: m.label,
      description:
        m.kind === 'aggregate'
          ? m.op.toUpperCase() + ' (' + field(m.dataset, m.field) + ')' + allocation(m.dataset)
          : m.kind === 'metric'
            ? m.metricCode + ' · ' + m.version
            : m.dataset +
              ' · ' +
              (m.kind === 'countRows'
                ? t('记录数', 'Row count')
                : t('派生指标', 'Derived measure')),
    });
  for (const m of recipe.distincts ?? [])
    definitions.set(m.id, {
      title: m.label,
      description: t('去重计数', 'Distinct count') + ' · ' + field(m.dataset, m.field),
    });
  for (const m of recipe.summaries ?? [])
    definitions.set(m.id, {
      title: m.label,
      description:
        (m.op === 'weighted'
          ? t('加权均值', 'Weighted average')
          : m.op === 'opening'
            ? t('最早有效日期合计', 'Sum on first valid date')
            : t('最晚有效日期合计', 'Sum on last valid date')) +
        ' · ' +
        field(m.dataset, m.field) +
        ' / ' +
        field(m.dataset, m.basis),
    });
  for (const m of recipe.ratios ?? [])
    definitions.set(m.id, {
      title: m.label,
      description: [m.numerator, m.denominator]
        .map((k) => definitions.get(k)?.description ?? t('来源已变化', 'Source changed'))
        .join(' ÷ '),
    });
  return (
    <details className="rounded border p-2" data-testid="measure-lineage">
      <summary>
        {t('加工前字段血缘与口径', 'Source fields and definitions before processing')}
      </summary>
      <dl className="grid grid-cols-[minmax(7rem,1fr)_3fr] gap-2 text-sm">
        {[...definitions].map(([key, d]) => (
          <div className="contents" key={key}>
            <dt className="font-medium">{d.title}</dt>
            <dd>{d.description}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function Results({ result: r, recipe }: { result: Inspection; recipe?: Recipe | null }) {
  const t = useLabel();
  function operation(dataset: string, index: number) {
    const join = recipe?.joins.find((j) => j.dataset === dataset);
    if (recipe && join?.weightField) {
      const label = parentOf(recipe, join).fields.find((f) => f.id === join.weightField)?.label;
      return (
        t('归属去重与加权分摊', 'Deduplicate and allocate by weight') + (label ? ' · ' + label : '')
      );
    }
    if (join?.splitEqually) return t('归属去重与均摊', 'Deduplicate and split');
    return index ? t('哈希匹配与归组', 'Hash match and group') : t('主表扫描', 'Root scan');
  }
  return (
    <section data-testid="quality" className="space-y-3 rounded-xl border bg-white p-4">
      <strong>
        {r.issues.length ? t('未通过', 'Failed') : t('预检通过', 'Passed')} · {r.count}{' '}
        {t('行', 'rows')}
      </strong>
      {r.issues.length > 0 && (
        <p role="alert" className="text-red-700">
          {r.issues
            .map((issue) =>
              issue === 'MASTER_DUPLICATE'
                ? t('主表关联键重复，请补齐关联字段。', 'Duplicate master key. Add key fields.')
                : issue.endsWith('/CARDINALITY')
                  ? issue.split('/')[0] +
                    t(
                      ' 存在重复明细键，请核对一对一关系。',
                      ' has duplicate detail keys. Check cardinality.',
                    )
                  : issue.split('/')[0] + t(' 存在未匹配主表的明细。', ' has orphan details.'),
            )
            .join(' · ')}
        </p>
      )}
      {recipe && <Lineage recipe={recipe} />}
      <div data-testid="execution-plan" className="space-y-2">
        <h3 className="font-semibold">{t('执行计划', 'Execution plan')}</h3>
        {r.plan?.map((step, i) => (
          <div
            key={step.dataset}
            className="flex flex-wrap items-center gap-3 rounded-lg border border-blue-100 p-3"
          >
            <span className="rounded bg-blue-50 px-2 text-blue-800">
              {i + 1} · {operation(step.dataset, i)}
            </span>
            <strong>
              {step.parent && step.parent + ' → '}
              {step.dataset}
            </strong>
            <span>{step.keys.map((k) => k.master + ' = ' + k.detail).join(' + ')}</span>
            <span className="ml-auto">
              {step.input} {t('行', 'rows')} → {step.linked} {t('归属', 'linked')} → {step.groups}{' '}
              {t('组', 'groups')}
            </span>
            <small className="w-full text-slate-600">
              {step.outputs
                .map(
                  (id) => (r.stages?.[0]?.fields ?? r.fields).find((f) => f.id === id)?.label ?? id,
                )
                .join(' · ')}
            </small>
          </div>
        ))}
      </div>
      {r.quality.map((q) => (
        <div key={q.dataset} className="rounded bg-slate-50 p-3">
          {q.dataset} · {q.cardinality} · {t('明细', 'Details')} {q.rows}　{t('匹配', 'Matched')}{' '}
          {q.matched}　{t('缺失', 'Missing')} {q.missing}　{t('孤立', 'Orphans')} {q.orphans}　
          {t('重复键', 'Duplicates')} {q.duplicateKeys}
        </div>
      ))}
      <SampleProfile rows={r.sample} fields={r.fields} />
      <div className="overflow-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              {r.fields.map((f) => (
                <th className="bg-blue-50 p-2" key={f.id}>
                  {f.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.sample.map((row, i) => (
              <tr key={i}>
                {r.fields.map((f) => (
                  <td className="border-b p-2" key={f.id}>
                    {String(row[f.id] ?? '—')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
