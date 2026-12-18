import { useState } from 'react';
import { post, type Recipe } from './catalog';
import { buttonClass, useLabel } from './grid/GridSetup';
import type { Dataset } from './report';

type Step = { field: string; value: string };
type Level = {
  modelRef: string;
  dimensions?: Record<string, Record<string, string>>;
  metricLabel?: Record<string, string>;
  components: { measure: string; aggregation: string; field?: string }[];
  filtered: boolean;
  available: string[];
  dimension?: string;
  total: string | null;
  groups: { member: string | null; value: string | null }[];
};

export function businessName(
  labels: Record<string, string> | undefined,
  fallback: string,
  t: (zh: string, en: string) => string,
) {
  const zh = labels?.['zh-CN'] || labels?.zh;
  const en = labels?.['en-US'] || labels?.en;
  return t(zh || en || fallback, en || zh || fallback);
}

export function fixedScope(filters: Dataset['filters']) {
  const scope = new Map<string, string>();
  for (const f of filters) {
    if (
      f.operator !== 'eq' ||
      f.value.kind !== 'literal' ||
      typeof f.value.value !== 'string' ||
      !f.value.value.trim() ||
      scope.has(f.field)
    )
      return null;
    scope.set(f.field, f.value.value);
  }
  return Object.fromEntries(scope);
}

export function SemanticExplorers({ recipe }: { recipe: Recipe }) {
  return recipe.document.measures.map((m) => {
    if (m.kind !== 'metric') return null;
    const ds = recipe.document.datasets.find((d) => d.id === m.dataset);
    if (!ds || ds.source.kind !== 'semantic') return null;
    return (
      <Explorer
        key={JSON.stringify([ds, m])}
        dataset={ds}
        model={ds.source.modelCode}
        version={ds.source.version}
        metric={m.metricCode}
        metricVersion={m.version}
        label={m.label}
      />
    );
  });
}

function Explorer({
  dataset,
  model,
  version,
  metric,
  metricVersion,
  label,
}: {
  dataset: Dataset;
  model: string;
  version: string;
  metric: string;
  metricVersion: string;
  label: string;
}) {
  const t = useLabel();
  const [level, setLevel] = useState<Level>();
  const [path, setPath] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scope = fixedScope(dataset.filters);
  const field = (key: string) => {
    const name = dataset.fields.find((f) => f.id === key)?.label;
    return name && name !== key ? name : businessName(level?.dimensions?.[key], key, t);
  };
  const title = label !== metric ? label : businessName(level?.metricLabel, label, t);
  async function load(next: Step[], dimension?: string) {
    if (!scope || busy) return;
    setBusy(true);
    setLevel(undefined);
    setError('');
    try {
      const filters = { ...scope, ...Object.fromEntries(next.map((s) => [s.field, s.value])) };
      const result = await post<Level>('/semantic/drill', {
        model,
        version,
        metric,
        metricVersion,
        filters,
        dimension,
      });
      setPath(next);
      setLevel(result);
    } catch (e) {
      const code = e instanceof Error ? e.name + ' ' + e.message : '';
      setError(
        /INCOMPLETE_AGGREGATE/.test(code)
          ? t('分组数量达到上限，请缩小筛选范围。', 'Too many groups. Narrow the filters.')
          : /REVISION/.test(code)
            ? t('指标版本已变化，请重新绑定。', 'The metric revision changed. Rebind the source.')
            : t(
                '无法下钻，请检查语义权限、版本和维度筛选。',
                'Cannot drill. Check access, versions and dimension filters.',
              ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      data-testid="semantic-explorer"
      className="space-y-2 rounded border p-3 text-sm"
      aria-busy={busy}
    >
      <button
        type="button"
        className={buttonClass}
        disabled={busy || !scope}
        onClick={() => load([])}
      >
        {t('语义下钻', 'Explore metric')} · {title}
      </button>
      {!scope && (
        <p>
          {t(
            '仅支持固定单值等值条件，无法保留当前筛选。',
            'Only literal equality filters can be preserved.',
          )}
        </p>
      )}
      {busy && <p role="status">{t('正在重新聚合…', 'Recomputing…')}</p>}
      {error && <p role="alert">{error}</p>}
      {level && (
        <>
          <details className="rounded bg-white p-2">
            <summary className="cursor-pointer">
              {t('指标口径与字段血缘', 'Definition and source fields')}
            </summary>
            <p className="mt-2 break-all">
              {t('加工前指标', 'Source metric')} · {model} v{version} / {metric} v{metricVersion}
            </p>
            <div data-testid="semantic-definition" className="grid gap-1 break-all">
              {level.components.map((c, i) => (
                <p key={i}>
                  {level.components.length === 2
                    ? i === 0
                      ? t('分子', 'Numerator')
                      : t('分母', 'Denominator')
                    : t('度量', 'Measure')}{' '}
                  · {c.measure} = {c.aggregation}(
                  {c.field ? level.modelRef + '.' + c.field : t('计算字段', 'Expression')})
                </p>
              ))}
              {level.components.length === 2 && (
                <p>
                  {t(
                    '分子除以分母，分母为零时返回空值。',
                    'Divide the numerator by the denominator. Zero denominators return null.',
                  )}
                </p>
              )}
              {level.filtered && <p>{t('含指标筛选', 'Filtered metric')}</p>}
            </div>
          </details>
          <div className="flex flex-wrap items-center gap-2">
            {Object.entries(scope ?? {}).map(([k, v]) => (
              <span key={k}>
                {field(k)} = {v}
              </span>
            ))}
            {path.map((s, i) => (
              <button
                key={s.field}
                className={buttonClass}
                onClick={() => load(path.slice(0, i), s.field)}
              >
                {t('返回', 'Back to')} {field(s.field)} · {s.value}
              </button>
            ))}
          </div>
          <strong data-testid="semantic-total">
            {t('当前合计', 'Scope total')} {level.total ?? '—'}
          </strong>
          <div className="flex flex-wrap items-center gap-2">
            {level.available.map((d) => (
              <button
                key={d}
                className={buttonClass}
                aria-pressed={d === level.dimension}
                onClick={() => load(path, d)}
              >
                {t('按维度查看', 'Group by')} · {field(d)}
              </button>
            ))}
          </div>
          <p className="text-xs text-slate-600">
            {level.dimension
              ? t(
                  '聚合下推 · 合计与分组分别计算',
                  'Source aggregation · Independent total and groups',
                )
              : t('聚合下推 · 当前筛选合计', 'Source aggregation · Filtered total')}
          </p>
          {level.dimension && (
            <table className="w-full text-right tabular-nums">
              <thead>
                <tr>
                  <th className="text-left">{field(level.dimension)}</th>
                  <th>{title}</th>
                </tr>
              </thead>
              <tbody>
                {level.groups.map((g, i) => (
                  <tr key={i} className="border-t">
                    <td className="text-left">
                      {g.member?.trim() &&
                      level.available.length > 1 &&
                      Object.keys(scope ?? {}).length + path.length < 16 ? (
                        <button
                          className={buttonClass}
                          onClick={() =>
                            load([...path, { field: level.dimension!, value: g.member! }])
                          }
                        >
                          {t('下钻', 'Drill into')} · {g.member}
                        </button>
                      ) : (
                        g.member || t('空值', 'Empty')
                      )}
                    </td>
                    <td>{g.value ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {level.dimension && !level.groups.length && (
            <p>{t('当前范围无数据。', 'No data in this scope.')}</p>
          )}
          {level.available.length <= (level.dimension ? 1 : 0) && (
            <p>
              {t(
                '没有更多可下钻的分类维度，不提供原始明细。',
                'No further categorical dimensions. Raw detail is unavailable.',
              )}
            </p>
          )}
          {Object.keys(scope ?? {}).length + path.length >= 16 && (
            <p>{t('已达到筛选层级上限。', 'Filter depth limit reached.')}</p>
          )}
        </>
      )}
    </section>
  );
}
