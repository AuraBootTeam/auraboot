import { useState } from 'react';
import type { PanelRule, Parameter, ParameterPanel } from '../report';
import type { State } from './engine';
import { dependencies } from './bindings';
import { buttonClass as button, useLabel } from '../grid/GridSetup';

type Props = {
  panel: ParameterPanel;
  parameters: Parameter[];
  sources: [string, string][];
  focus: (index: number) => void;
};
type Edge = {
  from: string;
  to: string;
  via: 'lookup' | 'derived' | 'rule' | 'dashboard' | 'refresh';
  rule?: number;
  active: boolean;
};
export function eventEdges(panel: ParameterPanel, parameters: Parameter[]) {
  const edges: Edge[] = [];
  for (const p of parameters)
    for (const from of new Set(dependencies(p)))
      edges.push({ from, to: p.id, via: 'derived', active: true });
  for (const c of panel.controls)
    if (c.lookup?.dependsOn)
      edges.push({ from: c.lookup.dependsOn, to: c.parameter, via: 'lookup', active: true });
  if (panel.dashboard)
    edges.push({
      from: '@dashboard',
      to: panel.dashboard.parameter,
      via: 'dashboard',
      active: true,
    });
  panel.rules.forEach((rule, i) => {
    const from = rule.event === 'click' ? '@' + i : (rule.source ?? '@' + rule.event);
    const sources = new Set([from]);
    for (const c of rule.conditions)
      for (const v of [c.left, c.right])
        if (v.fromKind === 'parameter' && v.parameter) sources.add(v.parameter);
    for (const a of rule.actions) {
      const inputs = new Set(sources);
      if (a.value?.fromKind === 'parameter' && a.value.parameter) inputs.add(a.value.parameter);
      for (const source of inputs) {
        const to = a.kind === 'refresh' ? '@refresh' : a.parameter;
        if (to)
          edges.push({
            from: source,
            to,
            via: a.kind === 'refresh' ? 'refresh' : 'rule',
            rule: i,
            active: rule.enabled !== false,
          });
      }
    }
  });
  return edges;
}
export function feedbackRules(panel: ParameterPanel, parameters: Parameter[]) {
  const links = new Map<string, Set<string>>();
  function link(a: string, b: string) {
    const targets = links.get(a) ?? new Set<string>();
    targets.add(b);
    links.set(a, targets);
  }
  for (const e of eventEdges(panel, parameters))
    if (e.via === 'lookup' || e.via === 'derived') link(e.from, e.to);
  const writes: { from: string; to: string; index: number }[] = [];
  panel.rules.forEach((r, index) => {
    if (r.event !== 'change' || !r.source || r.enabled === false) return;
    for (const a of r.actions)
      if (a.parameter && ['set', 'clear', 'reset'].includes(a.kind)) {
        link(r.source, a.parameter);
        writes.push({ from: r.source, to: a.parameter, index });
      }
  });
  const loops = new Set<number>();
  for (const edge of writes) {
    const seen = new Set([edge.to]);
    for (const id of seen) for (const next of links.get(id) ?? []) seen.add(next);
    if (seen.has(edge.from)) loops.add(edge.index);
  }
  return loops;
}
function useNames() {
  const t = useLabel();
  return {
    events: {
      load: t('初始化', 'Load'),
      pick: t('点选', 'Pick'),
      brush: t('框选', 'Brush'),
      drill: t('下钻', 'Drill'),
      click: t('按钮', 'Button'),
      change: t('改变', 'Change'),
      dashboard: t('仪表盘', 'Dashboard'),
    },
    actions: {
      set: t('赋值', 'Set'),
      refresh: t('运行并封存', 'Run and seal'),
      clear: t('清空', 'Clear'),
      reset: t('还原', 'Reset'),
      hide: t('隐藏', 'Hide'),
      show: t('显示', 'Show'),
      disable: t('禁用', 'Disable'),
      enable: t('启用', 'Enable'),
    },
  };
}
export function EventFlow({ panel, parameters, sources, focus }: Props) {
  const t = useLabel(),
    { events, actions } = useNames(),
    [selected, select] = useState('');
  const labels = new Map([
    ...sources,
    ...parameters.map((p) => [p.id, p.label] as [string, string]),
  ]);
  const edges = eventEdges(panel, parameters),
    loops = feedbackRules(panel, parameters);
  const display = (id: string) =>
    labels.get(id) ??
    (id === '@refresh'
      ? actions.refresh
      : id === '@dashboard'
        ? events.dashboard
        : t('事件', 'Event'));
  const visible = edges.filter((e) => !selected || e.from === selected || e.to === selected);
  return (
    <details className="rounded-lg border bg-white p-3 text-xs" data-testid="event-flow">
      <summary className="cursor-pointer font-semibold text-blue-800">
        {t('事件依赖图', 'Event graph')} · {edges.length}
      </summary>
      <div className="my-2 flex flex-wrap gap-1">
        <button type="button" className={button} onClick={() => select('')}>
          {t('全部节点', 'All nodes')}
        </button>
        {[...labels]
          .filter(([id]) => edges.some((e) => e.from === id || e.to === id))
          .map(([id, name]) => (
            <button
              type="button"
              className={button}
              key={id}
              aria-pressed={selected === id}
              onClick={() => select(id)}
            >
              {name}
            </button>
          ))}
      </div>
      {loops.size > 0 && (
        <p role="status" className="mb-2 text-amber-800">
          {t('可能循环写入，请核对规则', 'Possible feedback in rules')}{' '}
          {[...loops].map((i) => '#' + (i + 1)).join(' · ')}
        </p>
      )}
      <div className="max-h-80 space-y-1 overflow-auto">
        {visible.map((e, i) => {
          const r = e.rule === undefined ? undefined : panel.rules[e.rule];
          const via = r
            ? '#' + (e.rule! + 1) + ' ' + (r.title || r.label || events[r.event])
            : e.via === 'lookup'
              ? t('候选级联', 'Cascade')
              : e.via === 'dashboard'
                ? events.dashboard
                : t('属性依赖', 'Derived');
          return (
            <button
              type="button"
              key={i}
              disabled={!r}
              onClick={() => focus(e.rule!)}
              className={
                'flex w-full items-center gap-2 rounded p-1 text-left ' +
                (r ? 'hover:bg-blue-50 ' : '') +
                (e.active ? '' : 'opacity-50')
              }
            >
              <span className="flex-1 rounded bg-slate-100 p-2">
                {e.from.startsWith('@') && r ? events[r.event] : display(e.from)}
              </span>
              <span>→</span>
              <span className="flex-1 rounded border border-blue-200 bg-blue-50 p-2 text-blue-900">
                {via}
                {!e.active && t(' · 已停用', ' · Off')}
              </span>
              <span>→</span>
              <span className="flex-1 rounded bg-teal-50 p-2 text-teal-900">{display(e.to)}</span>
            </button>
          );
        })}
      </div>
    </details>
  );
}
export function EventDebug({
  state,
  parameters,
  rules,
}: {
  state: State;
  parameters: Parameter[];
  rules: PanelRule[];
}) {
  const t = useLabel(),
    { events, actions } = useNames();
  const names = new Map(parameters.map((p) => [p.id, p.label]));
  const statuses = {
    disabled: t('已停用', 'Disabled'),
    skipped: t('条件未满足', 'Skipped'),
    failed: t('失败', 'Failed'),
    executed: t('命中', 'Matched'),
    stopped: t('已阻断', 'Stopped'),
  };
  if (!state.steps?.length && !state.error) return null;
  return (
    <details data-testid="event-debugger" className="basis-full rounded border p-2 text-xs">
      <summary className="cursor-pointer font-medium">
        {t('调试事件', 'Debug events')} · {state.steps?.length ?? 0}
      </summary>
      {state.error && <strong className="text-red-800">{t('操作已回滚', 'Rolled back')}</strong>}
      <ol className="max-h-72 divide-y overflow-auto">
        {state.steps?.map((s, i) => (
          <li key={i} className="flex flex-wrap gap-2 py-2">
            <span>
              {events[s.event]} {names.get(s.source ?? '')} → {t('规则', 'Rule')} {s.rule}{' '}
              {rules[s.rule - 1]?.title}
            </span>
            <span>
              {statuses[s.status]} {s.checks?.map((v) => (v ? '✓' : '×')).join(' ')}
            </span>
            {s.kind && (
              <>
                <strong>
                  {s.action}. {actions[s.kind]} {names.get(s.target ?? '')}
                </strong>
                <code className="break-all">
                  {JSON.stringify(s.before ?? null)} →{' '}
                  {s.status === 'failed' ? '—' : JSON.stringify(s.after ?? null)}
                </code>
              </>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}
