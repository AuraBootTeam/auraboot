import { DrillPath } from './DrillPath';
import { request } from '../services/reportDesignerService';
import { useState } from 'react';
import { post, type Recipe } from './catalog';
import { buttonClass, useLabel } from './grid/GridSetup';
import type { Dataset } from './report';

type Step = { field: string; value: string };
type Level = {
  modelRef?: string;
  labels?: Record<string, string>;
  dimensions?: Record<string, Record<string, string>>;
  metricLabel?: Record<string, string>;
  components?: { measure: string; aggregation: string; field?: string }[];
  filtered?: boolean;
  available: string[];
  expandable: boolean;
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

export function RunExplorers({ runId }: { runId: string }) {
  const t = useLabel();
  const [metrics, setMetrics] = useState<{ id: string; label: string }[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = '/api/report-runs/' + runId + '/metrics';
  async function toggle() {
    if (metrics) {
      setMetrics(undefined);
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      setMetrics(await request<{ id: string; label: string }[]>(url));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2" data-testid="run-metrics">
      <button
        type="button"
        className={buttonClass}
        aria-expanded={!!metrics}
        disabled={busy}
        onClick={toggle}
      >
        {metrics
          ? t('收起实时指标', 'Hide live metrics')
          : t('实时指标下钻', 'Explore live metrics')}
      </button>
      {failed && (
        <p role="alert">
          {t(
            '无法读取指标，请检查运行状态和权限。',
            'Cannot load metrics. Check run status and access.',
          )}
        </p>
      )}
      {metrics &&
        (metrics.length === 0 ? (
          <p>
            {t(
              '当前版面没有可下钻的语义指标。',
              'No semantic metrics are available in this layout.',
            )}
          </p>
        ) : (
          <>
            <p className="text-xs text-slate-600">
              {t(
                '沿用运行参数和筛选，按当前权限实时查询。派生指标在各层分别计算，跨数据集只显示共同关联维度。结果可能与封存预览不同。',
                'Live queries preserve the original filters and parameters with current permissions. Calculations run at each level using shared join dimensions. Values may differ from the sealed preview.',
              )}
            </p>
            {metrics.map((m) => (
              <Explorer key={m.id} runUrl={url} metric={m.id} label={m.label} />
            ))}
          </>
        ))}
    </section>
  );
}

type Source = { metric: string; label: string } & (
  | { runUrl: string; dataset?: never; model?: never; version?: never; metricVersion?: never }
  | { runUrl?: never; dataset: Dataset; model: string; version: string; metricVersion: string }
);
function Explorer({ dataset, model, version, metric, metricVersion, label, runUrl }: Source) {
  const t = useLabel();
  const [level, setLevel] = useState<Level>();
  const [path, setPath] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scope = dataset ? fixedScope(dataset.filters) : {};
  const grains: Record<string, string> = {
    year: t('年', 'Year'),
    quarter: t('季度', 'Quarter'),
    month: t('月', 'Month'),
    week: t('周', 'Week'),
    day: t('日', 'Day'),
  };
  const field = (key: string) => {
    const [base, grain] = key.split('__');
    const name = level?.labels?.[base] ?? dataset?.fields.find((f) => f.id === base)?.label;
    const title = name && name !== base ? name : businessName(level?.dimensions?.[base], base, t);
    return grains[grain] ? title + ' · ' + grains[grain] : title;
  };
  const member = (key: string, value: string) => {
    const grain = key.split('__')[1];
    if (grain === 'year') return value.slice(0, 4);
    if (grain === 'month') return value.slice(0, 7);
    if (grain === 'quarter')
      return value.slice(0, 4) + ' Q' + Math.ceil(Number(value.slice(5, 7)) / 3);
    if (grain === 'week') return t('周起始日 ', 'Week of ') + value;
    return value;
  };
  const title = label !== metric ? label : businessName(level?.metricLabel, label, t);
  async function load(next: Step[], dimension?: string) {
    if (!scope || busy) return;
    setBusy(true);
    setLevel(undefined);
    setError('');
    try {
      const filters = { ...scope, ...Object.fromEntries(next.map((s) => [s.field, s.value])) };
      const result = runUrl
        ? await request<Level>(runUrl + '/drill', {
            method: 'POST',
            body: JSON.stringify({ measure: metric, filters, dimension }),
          })
        : await post<Level>('/semantic/drill', {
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
        /DRILL_ALIGNMENT/.test(code)
          ? t(
              '各数据集的分组成员不一致，无法计算派生指标。请核对关联键与筛选条件。',
              'Group members differ across datasets. Check the join keys and filters before drilling into this calculation.',
            )
          : /INCOMPLETE_AGGREGATE/.test(code)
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
          {!runUrl && level.components && (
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
                    {level.components?.length === 2
                      ? i === 0
                        ? t('分子', 'Numerator')
                        : t('分母', 'Denominator')
                      : t('度量', 'Measure')}{' '}
                    · {c.measure} = {c.aggregation}(
                    {c.field ? level.modelRef + '.' + c.field : t('计算字段', 'Expression')})
                  </p>
                ))}
                {level.components?.length === 2 && (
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
          )}
          <div className="flex flex-wrap items-center gap-2">
            {Object.entries(scope ?? {}).map(([k, v]) => (
              <span key={k}>
                {field(k)} = {v}
              </span>
            ))}
            <DrillPath
              root={t('返回全部分组', 'Back to all groups')}
              steps={path.map((s) => field(s.field) + ' · ' + member(s.field, s.value))}
              current={level.dimension ? field(level.dimension) : t('指标汇总', 'Metric total')}
              onGo={(i) => void load(path.slice(0, i), path[i].field)}
            />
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
                      level.expandable &&
                      Object.keys(scope ?? {}).length + path.length < 16 ? (
                        <button
                          className={buttonClass}
                          onClick={() =>
                            load([...path, { field: level.dimension!, value: g.member! }])
                          }
                        >
                          {t('下钻', 'Drill into')} · {member(level.dimension!, g.member)}
                        </button>
                      ) : g.member?.trim() ? (
                        member(level.dimension!, g.member)
                      ) : (
                        t('空值', 'Empty')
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
          {!level.expandable && (
            <p>
              {t(
                '没有更多可下钻的维度，不提供原始明细。',
                'No further dimensions. Raw detail is unavailable.',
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
