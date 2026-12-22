import { useEffect, useState } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import { ResultLineage } from '~/plugins/core-designer/components/report-designer/contract/ResultLineage';
import { Plot } from '~/plugins/core-designer/components/report-designer/contract/charts/Plot';
import {
  buttonClass as button,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import {
  ranked,
  block,
  pivot,
  plan,
  dimensions,
  type Plan,
  type Result,
  type Group,
} from './exploration';

export function run(p: Plan, signal?: AbortSignal) {
  return request<Result>('/api/report-definitions/trial', {
    method: 'POST',
    signal,
    body: JSON.stringify({ code: 'Explore', dsl: block(p), parameters: {} }),
  });
}
const colors = [
  '#2563eb',
  '#0d9488',
  '#d97706',
  '#be185d',
  '#6d28d9',
  '#475569',
  '#0891b2',
  '#65a30d',
];
export function recommendation(p: Plan) {
  return p.ds.fields.some((f) => f.type === 'date' && dimensions(p)[0] === f.id) ? 'line' : 'bar';
}
export function Results({
  p,
  data,
  onDrill,
}: {
  p: Plan;
  data: Result;
  onDrill?: (g: Group) => void;
}) {
  const l = useLabel();
  const [page, setPage] = useState(0),
    [column, setColumn] = useState(0);
  const groups = ranked(p, data.groups);
  const names = (ids: string[]) =>
    ids.map((id) => p.ds.fields.find((f) => f.id === id)?.label).join(' / ');
  const text = (key: Group['key']) => key.map((k) => k ?? l('空值', 'Null')).join(' / ');
  const { rows, cols, cells } = pivot(groups, p.rows.length || p.columns.length);
  const visible = cols.slice(column, column + 12);
  const chart = p.view !== 'table',
    limit = chart ? 20 : 40,
    size = chart ? groups.length : rows.length;
  const slice = groups.slice(page, page + limit);
  function pager(index: number, n: number, step: number, change: (i: number) => void) {
    return (
      n > step && (
        <div className="inline-flex items-center gap-2">
          <button className={button} disabled={!index} onClick={() => change(index - step)}>
            ←
          </button>
          {index + 1}–{Math.min(n, index + step)} / {n}
          <button
            className={button}
            disabled={index + step >= n}
            onClick={() => change(index + step)}
          >
            →
          </button>
        </div>
      )
    );
  }
  function pick(g: Group) {
    if (!g.key.includes(null)) onDrill?.(g);
  }
  const formats = p.measures.map(
    (m) =>
      new Intl.NumberFormat(undefined, {
        style: m.format.kind === 'percent' ? 'percent' : 'decimal',
        maximumFractionDigits: m.format.scale ?? 2,
      }),
  );
  const value = (v: Group['values'], i: number) => {
    const n = v[p.measures[i].id];
    return n == null ? '—' : formats[i].format(n);
  };
  return (
    <section data-testid="explore-result" className="space-y-3 overflow-auto text-sm">
      <ResultLineage doc={block(p)} totals={data.totals} sources={data.sources} />
      <div className="flex flex-wrap items-center gap-3 text-slate-600">
        <strong>{l('筛选后总计', 'Filtered totals')}</strong>
        {p.measures.map((m, i) => (
          <span key={m.id}>
            {m.label} <b className="text-blue-800">{value(data.totals, i)}</b>
          </span>
        ))}
        <span>
          {groups.length} / {data.groups.length} {l('组', 'groups')}
        </span>
      </div>
      {pager(page, size, limit, setPage)}
      {!chart && pager(column, cols.length, 12, setColumn)}
      {!groups.length ? (
        <p>{l('没有符合条件的数据', 'No matching rows')}</p>
      ) : chart ? (
        <div className="h-72">
          <Plot
            shape={p.view}
            labels={slice.map((g) => text(g.key))}
            legend
            onPick={onDrill ? (i) => pick(slice[i]) : undefined}
            series={p.measures.map((m, i) => ({
              mark: p.view,
              label: m.label,
              color: colors[i],
              values: slice.map((g) => (g.values[m.id] == null ? null : String(g.values[m.id]))),
            }))}
          />
        </div>
      ) : (
        <div className="overflow-auto">
          <table className="w-full text-right whitespace-nowrap tabular-nums">
            <thead className="bg-slate-100 text-slate-700">
              <tr>
                <th className="p-3 text-left">
                  {names(p.rows.length ? p.rows : p.columns)}
                  {p.rows.length && p.columns.length ? ' × ' + names(p.columns) : ''}
                </th>
                {visible.map(([c, key]) => (
                  <th key={c} colSpan={p.measures.length} className="px-3">
                    {text(key)}
                  </th>
                ))}
              </tr>
              <tr>
                <th className="p-2 text-left text-xs">
                  {onDrill && l('点击数值查看明细', 'Select a value for detail')}
                </th>
                {visible.flatMap(([c]) =>
                  p.measures.map((m) => (
                    <th className="px-3" key={c + m.id}>
                      {m.label}
                    </th>
                  )),
                )}
              </tr>
            </thead>
            <tbody>
              {rows.slice(page, page + limit).map(([r, key]) => (
                <tr className="border-b hover:bg-blue-50" key={r}>
                  <th className="p-3 text-left">{text(key)}</th>
                  {visible.flatMap(([c]) => {
                    const g = cells.get(r)?.get(c);
                    return p.measures.map((m, i) => (
                      <td key={c + m.id} className="px-3">
                        {!g ? (
                          '—'
                        ) : onDrill && !g.key.includes(null) ? (
                          <button
                            className="py-2 text-blue-700 hover:underline"
                            onClick={() => pick(g)}
                          >
                            {value(g.values, i)}
                          </button>
                        ) : (
                          value(g.values, i)
                        )}
                      </td>
                    ));
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function ExploreWidget({ exploration }: { exploration?: unknown }) {
  const { user, hasPermission, impersonation } = useAuth();
  const allowed =
    user &&
    !impersonation &&
    hasPermission('report.definition.manage') &&
    hasPermission('report.definition.view');
  const l = useLabel();
  return allowed ? (
    <Live
      key={JSON.stringify([user.tenantId, user.pid ?? user.id, exploration])}
      source={exploration}
    />
  ) : (
    <p>{l('需要报表设计权限', 'Report design access required')}</p>
  );
}
function Live({ source }: { source: unknown }) {
  const [result, set] = useState<{ p: Plan; data: Result } | null>();
  const [revision, refresh] = useState(0);
  const l = useLabel();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const p = plan(source),
          data = await run(p, controller.signal);
        if (!controller.signal.aborted) set({ p, data });
      } catch {
        if (!controller.signal.aborted) set(null);
      }
    }
    void load();
    return () => controller.abort();
  }, [source, revision]);
  return (
    <div className="h-full overflow-auto p-3">
      <button
        className={button}
        disabled={result === undefined}
        onClick={() => {
          set(undefined);
          refresh(revision + 1);
        }}
      >
        {l('刷新分析', 'Refresh analysis')}
      </button>
      {result ? (
        <Results key={revision} {...result} />
      ) : result === null ? (
        l('请检查数据版本和权限', 'Check dataset version and access')
      ) : (
        l('查询中…', 'Querying…')
      )}
    </div>
  );
}
