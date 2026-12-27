import { InstanceReview } from './InstanceReview';
import { InstanceTrail } from './InstanceTrail';
import { ReviewImpact, type Impact } from './ReviewImpact';
import { type ReactNode, useCallback, useRef, useEffect, useState, useMemo } from 'react';
import { request } from '../services/reportDesignerService';
import { api, type Recipe } from './catalog';
import { useLabel, inputClass, buttonClass } from './grid/GridSetup';
import { PaperPick, type PickHandler } from './grid/paperPick';
import type { Plan } from './grid/PaperPanel';
import { FieldTrace, useOperations } from './FieldTracePanel';
import { useNames } from './PreparationPanel';
import type { ReportDocument } from './report';
import { edges, reachable, expression, type Graph, type Node } from './lineage';

type Props = {
  register?: (handler?: () => PickHandler) => void;
  pid?: string;
  doc?: ReportDocument;
  runId?: string;
  page?: Plan['pages'][number];
  totals?: Record<string, number | null>;
  sources?: { id: string; strategy: string; rows: number }[];
};

function Processing({ node }: { node: Node }) {
  const t = useLabel(),
    names = useNames();
  const [recipe, set] = useState<Recipe | null>();
  useEffect(() => {
    const controller = new AbortController();
    request<Recipe>(api + '/' + encodeURIComponent(node.shared!) + '/' + node.version, {
      signal: controller.signal,
    })
      .then((r) => {
        if (!controller.signal.aborted) set(r);
      })
      .catch(() => {
        if (!controller.signal.aborted) set(null);
      });
    return () => controller.abort();
  }, [node.shared, node.version]);
  if (!recipe)
    return (
      <p role="status">
        {recipe === null
          ? t('无法访问该版本的加工步骤', 'Processing steps unavailable for this version')
          : t('加载中…', 'Loading…')}
      </p>
    );
  return (
    <FieldTrace
      fixed
      recipe={recipe}
      names={names}
      fields={[{ id: node.field!, label: node.label!, type: 'string', nullable: true }]}
      index={recipe.steps?.length ?? 0}
    />
  );
}

export function ResultLineage({ children, ...props }: Props & { children?: ReactNode }) {
  const [handler, register] = useState<PickHandler>();
  const t = useLabel();
  const [open, set] = useState(false);
  return (
    <>
      {' '}
      <details
        data-testid="result-lineage"
        className="min-w-0 rounded-lg border bg-white p-3 text-sm text-slate-800 print:hidden"
        onToggle={(e) => set(e.currentTarget.open)}
      >
        <summary className="cursor-pointer font-semibold text-blue-800">
          {t('结果溯源与变更影响', 'Result lineage and impact')}
        </summary>
        {open && (
          <Load
            {...props}
            register={children ? register : undefined}
            key={props.runId ?? JSON.stringify(props.doc)}
          />
        )}
      </details>
      <PaperPick.Provider value={handler}>{children}</PaperPick.Provider>
    </>
  );
}

function Load(props: Props) {
  const t = useLabel();
  const [data, set] = useState<Graph | null>();
  const body = props.runId ? undefined : JSON.stringify(props.doc);
  const id = props.runId;
  useEffect(() => {
    const controller = new AbortController();
    request<Graph>(
      id
        ? '/api/report-runs/' + encodeURIComponent(id) + '/lineage'
        : '/api/report-definitions/lineage',
      {
        method: id ? 'GET' : 'POST',
        body,
        signal: controller.signal,
        cache: 'no-store',
      },
    )
      .then((r) => {
        if (!controller.signal.aborted) set(r);
      })
      .catch(() => {
        if (!controller.signal.aborted) set(null);
      });
    return () => controller.abort();
  }, [body, id]);
  if (!data?.nodes?.length)
    return (
      <p role="status">
        {data === undefined
          ? t('加载依赖…', 'Loading dependencies…')
          : t(
              '溯源不可用，请检查版本和访问权限后重新打开',
              'Lineage unavailable. Check version and permissions, then reopen.',
            )}
      </p>
    );
  return <Inspector {...props} graph={data} nodes={data.nodes} />;
}

function Inspector({
  nodes,
  register,
  graph,
  doc,
  page,
  totals,
  sources,
  runId,
  pid,
}: Props & { graph: Graph; nodes: Node[] }) {
  const t = useLabel();
  const { agg, filter } = useOperations();
  const kinds: Record<string, string> = {
    READ: t('来源', 'Source'),
    FILTER: t('筛选条件', 'Filter'),
    FIELD: t('字段', 'Field'),
    GRID_CHART: t('单元格图表', 'Cell chart'),
    CHART: t('图表', 'Chart'),
    MEASURE: t('指标', 'Measure'),
    BLOCK: t('区块', 'Block'),
    CELL: t('单元格', 'Cell'),
    WINDOW: t('窗口', 'Window'),
    CHILD: t('子报表', 'Subreport'),
    GROUP: t('关联', 'Join'),
    BAND: t('扩展区', 'Band'),
    AXIS: t('日历轴', 'Calendar'),
  };
  const ops: Record<string, string> = {
    ...agg,
    ...filter,
    bandMember: t('分组成员', 'Band member'),
    axisMember: t('日历成员', 'Calendar member'),
    detailAggregate: t('明细汇总', 'Detail aggregate'),
    detailField: t('明细字段', 'Detail field'),
    parameter: t('参数', 'Parameter'),
    subreport: t('子报表', 'Subreport'),
    count_distinct: t('去重数', 'Distinct'),
    between: t('区间', 'Between'),
    in: t('属于', 'In'),
    timeRange: t('时间范围', 'Time range'),
    oneToOne: t('一对一', 'One to one'),
    oneToMany: t('一对多', 'One to many'),
    nth: t('第 N 项', 'Nth'),
    lag: t('前期值', 'Lag'),
    growth: t('增长率', 'Growth'),
    runningSum: t('累计', 'Running sum'),
    rank: t('排名', 'Rank'),
    movingAverage: t('移动平均', 'Moving average'),
    yearToDate: t('年累计', 'Year to date'),
    richText: t('富文本', 'Rich text'),
    cards: t('指标卡', 'Cards'),
    number: t('数值', 'Number'),
    aggregate: t('聚合', 'Aggregate'),
    dataset: t('数据集', 'Dataset'),
    SOURCE_GROUP: t('源端分组', 'Source groups'),
    SEMANTIC_GROUP: t('语义分组', 'Semantic groups'),
    SEALED_BATCH: t('封存批次', 'Sealed batch'),
    model: t('业务模型', 'Business model'),
    analysis: t('智能问数', 'Agent analysis'),
    shared: t('共享数据集', 'Shared dataset'),
    semantic: t('语义模型', 'Semantic model'),
    namedQuery: t('命名查询', 'Named query'),
    metric: t('语义指标', 'Semantic metric'),
    chart: t('图表', 'Chart'),
    measure: t('指标值', 'Metric value'),
    countRows: t('行数', 'Row count'),
    dimension: t('维度', 'Dimension'),
    formula: t('公式', 'Formula'),
    derived: t('派生', 'Derived'),
    mul: '×',
    add: '+',
    sub: '−',
    div: '÷',
    groupedTable: t('分组表', 'Grouped table'),
    crossTab: t('交叉表', 'Cross tab'),
    table: t('明细表', 'Table'),
    text: t('文本', 'Text'),
  };
  const adj = useMemo(() => edges(nodes), [nodes]);
  const [current, select] = useState(() =>
    Math.max(
      0,
      nodes.findIndex((n) =>
        totals ? n.kind === 'MEASURE' : ['BLOCK', 'CHART', 'CELL', 'WINDOW'].includes(n.kind ?? ''),
      ),
    ),
  );
  const [picking, pick] = useState(false);
  const [instance, mark] = useState<{ page: Props['page']; value: string; position?: string }>();
  const root = useRef<HTMLDivElement>(null);
  const [limit, more] = useState(30);
  const focus = useCallback((i: number) => {
    mark(undefined);
    select(i);
    more(30);
    pick(false);
  }, []);
  useEffect(() => {
    if (!picking || !register) return;
    register(() => (id, value, artwork, position) => {
      const index = nodes.findIndex(
        (n) =>
          n.target === id &&
          (artwork
            ? n.kind === 'GRID_CHART'
            : ['CELL', 'WINDOW', 'CHILD', 'BLOCK'].includes(n.kind ?? '')),
      );
      if (index < 0) return;
      focus(index);
      if (position || value) mark({ page, value: value ?? '', position });
      root.current?.scrollIntoView({ block: 'nearest' });
    });
    return () => register();
  }, [nodes, picking, page, focus, register]);
  const values = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const line of page?.lines ?? [])
      for (const box of line.boxes ?? []) {
        if (!box.ink?.text) continue;
        const list = map.get(box.id) ?? [];
        if (list.length < 6) list.push(box.ink.text);
        map.set(box.id, list);
      }
    return map;
  }, [page]);
  function name(i: number) {
    const n = nodes[i];
    const v =
      n.target &&
      (n.kind === 'MEASURE'
        ? totals?.[n.target]
        : ['CELL', 'WINDOW', 'BLOCK'].includes(n.kind ?? '')
          ? values.get(n.target)?.join(' / ')
          : undefined);
    return [
      kinds[n.kind ?? ''],
      n.label || '#' + (i + 1),
      n.operation
        ?.split(' · ')
        .map((op) => ops[op] ?? op)
        .join(' '),
      v,
    ]
      .filter((x) => x !== null && x !== undefined && x !== '')
      .join(' · ');
  }
  const active = nodes[current],
    formula = expression(doc, active);
  const upstream = reachable(adj.inputs, current),
    downstream = reachable(adj.outputs, current);
  const shared = [current, ...upstream.map(([i]) => i)].filter((i) => nodes[i].shared);
  function list(rows: number[][], title: string, id: string) {
    return (
      <section data-testid={id} className="min-w-0 rounded-md border bg-slate-50 p-3">
        <h4 className="font-semibold">
          {title} · {rows.length}
        </h4>
        <ol className="mt-1 max-h-64 overflow-auto">
          {rows.slice(0, limit).map(([i, d]) => (
            <li key={i}>
              <button
                type="button"
                data-kind={nodes[i].kind}
                onClick={() => focus(i)}
                className="w-full rounded px-1 py-1.5 text-left break-words hover:bg-blue-100"
              >
                <span className="mr-2 text-xs text-slate-500">
                  {d === 1 ? t('直接', 'Direct') : t(d + ' 级', 'Level ' + d)}
                </span>
                {name(i)}
              </button>
            </li>
          ))}
        </ol>
        {rows.length > limit && (
          <button type="button" className={buttonClass} onClick={() => more(limit + 50)}>
            {t('查看更多', 'Show more')}
          </button>
        )}
      </section>
    );
  }
  return (
    <div ref={root} className="mt-3 space-y-3">
      {register && (doc || graph.detailed) && page && (
        <button
          type="button"
          aria-pressed={picking}
          className={buttonClass}
          onClick={() => pick(!picking)}
        >
          {picking ? t('取消点选', 'Cancel picking') : t('在纸面点选结果', 'Pick a printed result')}
        </button>
      )}
      <label className="grid gap-1">
        {t('选择结果或依赖', 'Select result or dependency')}
        <select
          className={inputClass + ' w-full min-w-0'}
          value={current}
          onChange={(e) => focus(Number(e.target.value))}
        >
          {nodes.map((n, i) => (
            <option key={i} value={i} data-kind={n.kind}>
              {name(i)}
            </option>
          ))}
        </select>
      </label>
      <div className="rounded-md bg-blue-50 p-3 break-words" data-testid="lineage-focus">
        <strong>{name(current)}</strong>
        {instance && instance.page === page && (
          <p data-testid="lineage-instance">
            {t('选中值', 'Selected value')} · {instance.value}
          </p>
        )}
        {graph.detailed && runId && page && shared.length > 0 && active.target && (
          <InstanceReview
            key={JSON.stringify([current, page.number, instance?.position])}
            run={runId}
            page={page}
            target={active.target}
            position={instance?.page === page ? instance.position : undefined}
          />
        )}
        {graph.detailed &&
          graph.instances &&
          active.target &&
          (['CELL', 'CHILD', 'WINDOW'].includes(active.kind ?? '') ||
            (active.kind === 'BLOCK' &&
              (graph.instances.truncated ||
                graph.instances.instances?.some((v) => v.target === active.target)))) && (
            <InstanceTrail
              key={JSON.stringify([current, instance?.position, page?.number])}
              graph={graph}
              current={current}
              position={instance?.page === page ? instance?.position : undefined}
            />
          )}
        {upstream.some(([i]) => nodes[i].operation === 'analysis') && (
          <p>
            {t(
              '先按问数口径聚合，再按结果行取值。',
              'BI aggregates first. The report reads each result row.',
            )}
          </p>
        )}
        {formula && <code className="ml-3">{formula}</code>}
        <p className="mt-1 text-xs">
          {graph.instances
            ? t('模板可能依赖', 'Possible template inputs')
            : t('直接输入', 'Direct inputs')}{' '}
          ·{' '}
          {adj.inputs[current].slice(0, 12).map(name).join(' · ') +
            (adj.inputs[current].length > 12 ? ' …' : '') || '—'}
        </p>
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        {list(upstream, t('上游计算与范围', 'Upstream calculation and scope'), 'lineage-inputs')}
        {list(
          downstream,
          t('本报表内可能受影响', 'Potential impact in this report'),
          'lineage-impact',
        )}
      </div>
      {pid && graph.detailed && <ExternalImpact pid={pid} />}
      {shared.slice(0, limit).map((i) => (
        <Processing key={i} node={nodes[i]} />
      ))}
      {shared.length > limit && (
        <button type="button" className={buttonClass} onClick={() => more(limit + 10)}>
          {t('更多加工步骤', 'More processing details')}
        </button>
      )}
      <section
        className="border-t pt-2 text-xs leading-5 text-slate-600"
        data-testid="lineage-access"
      >
        <strong>{t('权限与筛选范围', 'Access and filter scope')}</strong>
        <p>
          {runId
            ? t(
                '已复核运行有效期、成员权限范围与来源版本',
                'Run expiry, membership scope and source revision verified',
              ) +
              ' · v' +
              graph.revision +
              (graph.publication ? ' · ' + t('发布版', 'Release') + ' ' + graph.publication : '')
            : t(
                '按当前草稿解释，试算受当前账号数据权限限制。',
                'Draft definition. Trial data is limited by the current account permissions.',
              )}
        </p>
        {!graph.detailed && (
          <p>
            {t(
              '阅读权限仅显示结构，已隐藏字段与公式内容。',
              'Reader view hides field names and formula contents.',
            )}
          </p>
        )}
        <p>
          {runId
            ? t(
                '显示解析参数后保留的筛选条件。行权限与脱敏由数据源执行，不推算隐藏行数。',
                'Filters reflect resolved parameters. Source policies govern rows and masking. Hidden rows are not estimated.',
              )
            : t(
                '筛选节点表示配置条件，可能随参数生效。行权限与字段脱敏由数据源执行，不推算隐藏行数。',
                'Filters depend on parameters. Source policies govern rows and masking. Hidden rows are not estimated.',
              )}
        </p>
        {sources?.map((s) => (
          <p key={s.id}>
            {ops[s.strategy] ?? t('明细', 'Details')} · {s.rows} {t('读取行', 'rows read')}
          </p>
        ))}
      </section>
    </div>
  );
}

function ExternalImpact({ pid }: { pid: string }) {
  const t = useLabel();
  const [data, set] = useState<Impact | null>();
  useEffect(() => {
    const controller = new AbortController();
    request<{ impact?: Impact }>('/api/report-reviews/' + encodeURIComponent(pid), {
      signal: controller.signal,
    })
      .then((r) => {
        if (!controller.signal.aborted) set(r.impact ?? null);
      })
      .catch(() => {
        if (!controller.signal.aborted) set(null);
      });
    return () => controller.abort();
  }, [pid]);
  // Keep the paper at the same position while references arrive during a click.
  return (
    <section aria-busy={data === undefined}>
      <p>
        {t(
          '当前报表的最新引用，不限定到所选字段',
          'Current references to the whole report, across fields',
        )}
      </p>
      {data ? (
        <ReviewImpact impact={data} />
      ) : (
        <p role="status" className="rounded-md border bg-white p-3 font-medium">
          {data === null
            ? t('跨报表影响不可用', 'External impact unavailable')
            : t('正在加载下游影响…', 'Loading downstream impact…')}
        </p>
      )}
    </section>
  );
}
