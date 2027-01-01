import { ShareBar } from '~/plugins/core-designer/components/report-designer/contract/ShareBar';
import type { FilterConfig } from '~/framework/smart/types/chart';
import type { LinkageConfig } from '../../types';
import { useEffect, useState } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import { ResultLineage } from '~/plugins/core-designer/components/report-designer/contract/ResultLineage';
import { DrillPath } from '~/plugins/core-designer/components/report-designer/contract/DrillPath';
import { RecordActions } from './AnalysisActions';
import { Plot } from '~/plugins/core-designer/components/report-designer/contract/charts/Plot';
import {
  buttonClass as button,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import {
  drill,
  ranked,
  execution,
  pivot,
  plan,
  dimensions,
  type DisplayPlan,
  type Plan,
  type Result,
  type Group,
} from './exploration';

export function run(p: Plan, signal?: AbortSignal, exploreOnly = false) {
  return request<Result>(
    exploreOnly ? '/api/report-datasets/explore' : '/api/report-definitions/trial',
    {
      method: 'POST',
      signal,
      body: JSON.stringify({ code: 'Explore', dsl: execution(p), parameters: {} }),
    },
  );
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
  exclude,
  onKeep,
  onDrill,
  linkMode,
  shares,
  summary,
}: {
  p: DisplayPlan | Plan;
  data: Result;
  exclude?: (g: Group) => void;
  onKeep?: (g: Group) => void;
  onDrill?: (g: Group, measure?: string) => void;
  linkMode?: boolean;
  shares?: boolean;
  summary?: boolean;
}) {
  const l = useLabel();
  const { hasPermission } = useAuth();
  const [page, setPage] = useState(0),
    [column, setColumn] = useState(0);
  const groups = ranked(p, data.groups);
  const names = (ids: string[]) =>
    ids.map((id) => p.ds.fields.find((f) => f.id === id)?.label).join(' / ');
  const text = (key: Group['key']) => key.map((k) => k ?? l('空值', 'Null')).join(' / ');
  const { rows, cols, cells } = pivot(groups, p.rows.length || p.columns.length);
  const metric = p.rank ?? p.measures[0]?.id;
  const compare =
    shares &&
    !!metric &&
    p.rows.length === 1 &&
    !p.columns.length &&
    Number(data.totals[metric]) > 0 &&
    data.groups.every((g) => g.values[metric] != null && g.values[metric]! >= 0);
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
  function pick(g: Group, measure?: string) {
    if (!g.key.includes(null)) onDrill?.(g, measure);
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
      {hasPermission('report.definition.manage') && 'title' in p && (
        <ResultLineage doc={execution(p)} totals={data.totals} sources={data.sources} />
      )}
      <div
        className={
          'flex flex-wrap items-center gap-3 text-slate-600 ' + (summary ? 'quick-receipt' : '')
        }
      >
        <strong>{l('筛选后总计', 'Filtered totals')}</strong>
        {p.top > 0 && <span>{l('含排名外分组', 'Includes groups outside Top N')}</span>}
        {data.digest && (
          <span className="text-xs break-all" title={data.digest}>
            {l('计算凭据', 'Calculation receipt')} · {data.digest.slice(0, 12)}
          </span>
        )}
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
            onPick={onDrill ? (i, j) => pick(slice[i], p.measures[j]?.id) : undefined}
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
                    {summary ? p.measures[0].label : text(key)}
                  </th>
                ))}
                {compare && (
                  <th rowSpan={summary ? 1 : 2} className="px-3">
                    {p.measures.length > 1
                      ? p.measures.find((m) => m.id === metric)?.label + ' · '
                      : ''}
                    {l('占全部合计', 'Share of total')}
                  </th>
                )}
              </tr>
              {!summary && (
                <tr>
                  <th className="p-2 text-left text-xs">
                    {onDrill &&
                      (linkMode
                        ? l('点击数值联动筛选', 'Select a value to filter')
                        : l('点击数值查看明细', 'Select a value for detail'))}
                  </th>
                  {visible.flatMap(([c]) =>
                    p.measures.map((m) => (
                      <th className="px-3" key={c + m.id}>
                        {m.label}
                      </th>
                    )),
                  )}
                </tr>
              )}
            </thead>
            <tbody>
              {rows.slice(page, page + limit).map(([r, key]) => (
                <tr className="border-b hover:bg-blue-50" key={r}>
                  <th className="p-3 text-left">{text(key)}</th>
                  {visible.flatMap(([c]) => {
                    const g = cells.get(r)?.get(c);
                    return p.measures.map((m, i) => (
                      <td key={c + m.id} className="px-3">
                        {g && onKeep && !i && !g.key.includes(null) && (
                          <button
                            className="mr-2 rounded border px-1 text-xs"
                            title={l('只看', 'Keep') + ' ' + text(g.key)}
                            onClick={() => onKeep(g)}
                          >
                            {l('只看', 'Keep')}
                          </button>
                        )}
                        {g && exclude && !i && g.key.length === 1 && g.key[0] != null && (
                          <button
                            className="mr-2 rounded border px-1 text-xs"
                            onClick={() => exclude(g)}
                            title={l('排除', 'Exclude') + ' ' + text(g.key)}
                          >
                            {l('排除', 'Exclude')}
                          </button>
                        )}
                        {!g ? (
                          '—'
                        ) : onDrill && !g.key.includes(null) ? (
                          <button
                            className={
                              linkMode ? 'py-2 text-blue-700 hover:underline' : 'drill-value py-2'
                            }
                            title={
                              linkMode
                                ? l('联动筛选', 'Filter related charts')
                                : l('下钻查看', 'Drill into group')
                            }
                            onClick={() => pick(g, m.id)}
                          >
                            {value(g.values, i)}
                          </button>
                        ) : (
                          value(g.values, i)
                        )}
                      </td>
                    ));
                  })}
                  {compare && (
                    <td className="px-3">
                      <ShareBar
                        value={cells.get(r)?.get(visible[0][0])?.values[metric]}
                        total={data.totals[metric]}
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            {summary && (
              <tfoot>
                <tr>
                  <th className="text-left">
                    {p.top ? l('全部合计', 'All groups') : l('合计', 'Total')}
                  </th>
                  <td>{value(data.totals, 0)}</td>
                  {compare && <td>100%</td>}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </section>
  );
}

type LinkProps = {
  linkage?: LinkageConfig;
  linkageFilters?: FilterConfig[];
  onLinkageEmit?: (filters: FilterConfig[]) => void;
};
export default function ExploreWidget({
  exploration,
  ...link
}: { exploration?: unknown } & LinkProps) {
  const { user, hasPermission, impersonation } = useAuth();
  const allowed =
    user &&
    !impersonation &&
    ((hasPermission('report.definition.manage') && hasPermission('report.definition.view')) ||
      hasPermission('report.analysis.explore'));
  const l = useLabel();
  return allowed ? (
    <Live
      key={JSON.stringify([user.tenantId, user.pid ?? user.id, exploration, link.linkageFilters])}
      source={exploration}
      linkage={link.linkage}
      linkageFilters={link.linkageFilters}
      onLinkageEmit={link.onLinkageEmit}
    />
  ) : (
    <p>{l('需要报表设计权限', 'Report design access required')}</p>
  );
}
function Live({ source, linkage, linkageFilters, onLinkageEmit }: { source: unknown } & LinkProps) {
  const [result, set] = useState<{ p: Plan; data: Result } | null>();
  const [revision, refresh] = useState(0);
  const l = useLabel();
  const { hasPermission } = useAuth();
  const exploreOnly = !hasPermission('report.definition.manage');
  const [history, remember] = useState<{ plan: Plan; name: string }[]>([]);
  const [drilling, enable] = useState(false);
  const [error, fail] = useState(false);
  const current = history.at(-1)?.plan;
  const signature = JSON.stringify([current ?? source, linkageFilters]);
  const linked = !!(
    onLinkageEmit &&
    linkage?.emitField &&
    result &&
    dimensions(result.p).includes(linkage.emitField)
  );
  const terminal =
    !!current &&
    !(history.length === 1 ? plan(source) : history[history.length - 2].plan).levels?.length;
  function navigate(next: typeof history) {
    fail(false);
    set(undefined);
    remember(next);
    enable(false);
  }
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const [raw, filters] = JSON.parse(signature) as [unknown, FilterConfig[] | null];
        const p = plan(raw);
        const dsl = execution(p);
        const parameters: Record<string, string[]> = {};
        for (const f of filters ?? []) {
          if (!p.ds.fields.some((col) => col.id === f.field)) throw Error('LINK_FIELD');
          if (f.operator === 'eq' && typeof f.value === 'string')
            dsl.datasets[0].filters.push({
              field: f.field,
              operator: 'eq',
              value: { kind: 'literal', value: f.value },
              missing: 'reject',
            });
          else if (
            f.operator === 'in' &&
            Array.isArray(f.value) &&
            f.value.every((x) => typeof x === 'string')
          ) {
            const selected = f.value;
            if (!selected.length) throw Error('LINK_VALUE');
            const id = 'screenSelection' + Object.keys(parameters).length;
            parameters[id] = selected;
            dsl.parameters.push({
              kind: 'text',
              id,
              label: f.field,
              input: 'user',
              multiple: true,
              required: true,
            });
            dsl.datasets[0].filters.push({
              field: f.field,
              operator: 'in',
              value: { kind: 'param', param: id },
              missing: 'reject',
            });
          } else throw Error('LINK_OPERATOR');
        }
        const data = filters?.length
          ? await request<Result>(
              exploreOnly ? '/api/report-datasets/explore' : '/api/report-definitions/trial',
              {
                method: 'POST',
                signal: controller.signal,
                body: JSON.stringify({ code: 'Explore', dsl, parameters }),
              },
            )
          : await run(p, controller.signal, exploreOnly);
        if (!controller.signal.aborted) set({ p, data });
      } catch {
        if (!controller.signal.aborted) set(null);
      }
    }
    void load();
    return () => controller.abort();
  }, [signature, revision, exploreOnly]);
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
      {linked && !terminal && (
        <button className={button} aria-pressed={drilling} onClick={() => enable(!drilling)}>
          {drilling ? l('取消下钻', 'Cancel drill') : l('下钻', 'Drill down')}
        </button>
      )}
      {(result || history.length > 0) && (
        <DrillPath
          root={l('返回汇总', 'Back to summary')}
          steps={history.map((h) => h.name)}
          current={
            terminal
              ? l('明细', 'Details')
              : linked && !drilling
                ? l('联动筛选', 'Linked filters')
                : l('点击数值下钻', 'Select a value to drill')
          }
          onGo={(i) => navigate(history.slice(0, i))}
        />
      )}
      {error && (
        <p role="alert">
          {l('请先取消合并其他，再选择可下钻的分组。', 'Disable Other and select a group.')}
        </p>
      )}
      {result ? (
        <>
          <Results
            linkMode={linked && !drilling}
            key={revision}
            {...result}
            onDrill={
              !drilling &&
              onLinkageEmit &&
              linkage?.emitField &&
              dimensions(result.p).includes(linkage.emitField)
                ? (g) => {
                    const field = linkage.emitField!;
                    const value = String(g.key[dimensions(result.p).indexOf(field)]);
                    onLinkageEmit(
                      linkageFilters?.some((f) => f.field === field && f.value === value)
                        ? []
                        : [{ field, operator: 'eq', value }],
                    );
                  }
                : terminal
                  ? undefined
                  : (g) => {
                      try {
                        navigate([
                          ...history,
                          { name: g.key.join(' / '), plan: drill(result.p, g) },
                        ]);
                      } catch {
                        fail(true);
                      }
                    }
            }
          />
          {terminal && (linkageFilters?.length || result.p.buckets?.some((rule) => !rule.label)) ? (
            <p role="status">
              {l(
                '仅展示当前筛选的明细。请在自助分析中用字段筛选核对原单。',
                'Filtered details only. Use field filters in Explore to verify source documents.',
              )}
            </p>
          ) : (
            terminal && <RecordActions dataset={result.p.ds} manage={!exploreOnly} />
          )}
        </>
      ) : result === null ? (
        l('请检查数据版本和权限', 'Check dataset version and access')
      ) : (
        l('查询中…', 'Querying…')
      )}
    </div>
  );
}
