import {
  Continuity,
  scopeFilters,
  Surface,
} from '~/plugins/core-designer/components/report-designer/contract/Continuity';
import { useEffect, useState, useContext } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import { numeric } from '~/plugins/core-designer/components/report-designer/contract/modeling';
import {
  buttonClass as btn,
  inputClass,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { BusinessCatalog } from './BusinessCatalog';
import { RecordActions } from './AnalysisActions';
import { run, Results } from './ExploreWidget';
import { drill, type Plan, type Result, type Group } from './exploration';

// Readers select a published dataset independently. Never infer source access from a title.
export function reviewPlan(p: Plan, axis: string, field: string): Plan {
  const metric = p.ds.fields.find((f) => f.id === field && numeric(f));
  if (
    p.ds.source.kind !== 'shared' ||
    !metric ||
    !p.ds.fields.some((f) => f.id === axis && !numeric(f))
  )
    throw Error('REVIEW_FIELDS');
  return {
    ...p,
    rows: [axis],
    columns: [],
    measures: [
      {
        id: 'checked',
        dataset: p.ds.id,
        kind: 'aggregate',
        op: 'sum',
        field,
        label: metric.label,
        format: { kind: 'number', scale: 2 },
      },
    ],
  };
}

export function ReaderReview() {
  const t = useLabel();
  const { hasPermission } = useAuth();
  const manage = hasPermission('report.definition.manage');
  const conditions = useContext(Continuity)?.conditions ?? [];
  const [open, toggle] = useState(false);
  if (!manage && !hasPermission('report.analysis.explore')) return null;
  return (
    <section
      data-testid="reader-review"
      className="space-y-3 rounded-xl border bg-white p-3 text-sm"
    >
      <button type="button" className={btn} aria-expanded={open} onClick={() => toggle(!open)}>
        {open ? t('收起核对', 'Close review') : t('核对数据与跟进', 'Reconcile and follow up')}
      </button>
      {open && (
        <Surface
          title={t('核对数据与跟进', 'Reconcile and follow up')}
          onClose={() => toggle(false)}
        >
          <p className="mb-3 text-sm">
            {t(
              '选择共享数据，按当前权限实时核对。请确认来源、批次与筛选范围。',
              'Select shared data for a live check. Verify source, batch and filters.',
            )}
          </p>
          <ReviewSlot key={JSON.stringify(conditions)} manage={manage} />
        </Surface>
      )}
    </section>
  );
}

function ReviewSlot({ manage, detail = false }: { manage: boolean; detail?: boolean }) {
  const [source, choose] = useState<Plan>();
  return (
    <div className="space-y-2" data-testid={detail ? 'review-detail' : 'review-source'}>
      {source ? (
        <Query source={source} manage={manage} detail={detail} reset={() => choose(undefined)} />
      ) : (
        <BusinessCatalog manage={manage} quick={false} open={choose} />
      )}
    </div>
  );
}
function Query({
  source,
  manage,
  detail,
  reset,
}: {
  source: Plan;
  manage: boolean;
  detail: boolean;
  reset: () => void;
}) {
  const t = useLabel(),
    fields = source.ds.fields;
  const axes = fields.filter((f) => !numeric(f)),
    measures = fields.filter(numeric);
  const conditions = useContext(Continuity)?.conditions ?? [];
  const [mapping, map] = useState<Record<number, string>>({});
  const scoped = scopeFilters(conditions, source.ds, mapping);
  const [independent, separate] = useState(false);
  const [axis, setAxis] = useState(axes.length === 1 ? axes[0].id : '');
  const [field, setField] = useState(measures.length === 1 ? measures[0].id : '');
  const [query, submit] = useState<Plan>();
  const [result, show] = useState<Result>();
  const [failed, fail] = useState(false);
  const [picked, pick] = useState<Group>();
  const [details, expand] = useState(false);
  useEffect(() => {
    function mask() {
      if (document.hidden || !navigator.onLine) clear();
    }
    document.addEventListener('visibilitychange', mask);
    window.addEventListener('offline', mask);
    return () => {
      document.removeEventListener('visibilitychange', mask);
      window.removeEventListener('offline', mask);
    };
  }, []);
  useEffect(() => {
    if (!query) return;
    const c = new AbortController();
    run(query, c.signal, !manage)
      .then((data) => {
        if (!c.signal.aborted) show(data);
      })
      .catch(() => {
        if (!c.signal.aborted) fail(true);
      });
    return () => c.abort();
  }, [query, manage]);
  function clear() {
    expand(false);
    submit(undefined);
    pick(undefined);
    show(undefined);
    fail(false);
  }
  const busy = !!query && !result && !failed;
  const ref = source.ds.source;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <strong>
          {source.title} · {ref.kind === 'shared' && ref.code + ' v' + ref.version}
        </strong>
        <button className={btn} onClick={reset}>
          {t('更换数据源', 'Change source')}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label>
          {t('分组', 'Group by')}{' '}
          <select
            aria-label={t('分组', 'Group by')}
            className={inputClass}
            value={axis}
            onChange={(e) => {
              clear();
              setAxis(e.target.value);
            }}
          >
            <option value="">{t('选择分组', 'Choose a group')}</option>
            {axes.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('核对指标（求和）', 'Check measure (sum)')}{' '}
          <select
            className={inputClass}
            value={field}
            onChange={(e) => {
              clear();
              setField(e.target.value);
            }}
          >
            <option value="">{t('选择指标', 'Choose a measure')}</option>
            {measures.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <button
          className={btn}
          disabled={busy || !axis || !field || (!independent && scoped.missing.length > 0)}
          onClick={() => {
            clear();
            submit(
              reviewPlan(
                independent
                  ? source
                  : {
                      ...source,
                      buckets: [...(source.buckets ?? []), ...scoped.buckets],
                      ds: { ...source.ds, filters: [...source.ds.filters, ...scoped.filters] },
                    },
                axis,
                field,
              ),
            );
          }}
        >
          {busy ? t('正在核对…', 'Checking…') : t('查询并核对', 'Run check')}
        </button>
      </div>
      {!!conditions.length && (
        <section className="rounded-lg bg-slate-50 p-3" data-testid="review-conditions">
          <strong>{t('沿用条件', 'Inherited filters')}</strong>
          {conditions.map(({ label, value }, i) => (
            <label className="my-2 flex flex-wrap items-center gap-2" key={i}>
              {label} ·{' '}
              {value === null
                ? t('复杂选择', 'Complex selection')
                : typeof value === 'string'
                  ? value
                  : Array.isArray(value)
                    ? value.join(' / ')
                    : value.start + ' – ' + value.end}
              <select
                className={inputClass}
                disabled={independent}
                value={scoped.ids[i]}
                onChange={(e) => {
                  clear();
                  map({ ...mapping, [i]: e.target.value });
                }}
              >
                <option value="">{t('选择对应字段', 'Map field')}</option>
                {(conditions[i].amount ? measures : axes).map((f) => (
                  <option value={f.id} key={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              {scoped.missing.includes(i) && (
                <span className="text-amber-800">
                  {t('未匹配或无法转换', 'Unmapped or incompatible')}
                </span>
              )}
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={independent}
              onChange={(e) => {
                clear();
                separate(e.target.checked);
              }}
            />{' '}
            {t('独立核对，不沿用以上条件', 'Run independently without these filters')}
          </label>
        </section>
      )}
      {(!axes.length || !measures.length) && (
        <p>
          {t(
            '请选择含分组和数值字段的数据源。',
            'Choose a source with a dimension and numeric field.',
          )}
        </p>
      )}
      {failed && (
        <p role="alert">
          {t(
            '请检查来源版本、权限和分组后重查。',
            'Check version, access and grouping, then retry.',
          )}
        </p>
      )}
      {query && result && (
        <>
          <p>
            {t(
              '点分组数值查看来源。若显示差额，按所选指标减另一指标计算。',
              'Select a group value to trace it. The other measure is subtracted from the selected one.',
            )}
          </p>
          <Results
            p={query}
            data={result}
            onDrill={(g) => {
              if (g.key[0] !== picked?.key[0]) expand(false);
              pick(g);
            }}
          />
          {picked && (
            <div key={JSON.stringify(picked.key)} className="space-y-2">
              <strong>
                {picked.key.join(' / ')} · {query.measures[0].label}
              </strong>
              <RecordActions
                dataset={drill(query, picked).ds}
                manage={manage}
                metric={{ field, op: 'sum' }}
                inline
              />
              {!detail && (
                <details
                  onToggle={(e) => expand(e.currentTarget.open)}
                  className="rounded border p-3"
                >
                  <summary className="cursor-pointer text-blue-700">
                    {t(
                      '保留核对结果，选择单一来源跟进',
                      'Keep comparison and review a single source',
                    )}
                  </summary>
                  <p>
                    {t(
                      '请选择同批次的明细来源，并核实分组和值。多来源结果只读。',
                      'Select details from the same batch. Verify the group and amount. Multiple origins are read-only.',
                    )}
                  </p>
                  {details && <ReviewSlot manage={manage} detail />}
                </details>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
