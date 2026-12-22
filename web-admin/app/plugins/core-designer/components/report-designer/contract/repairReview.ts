import { request } from '../services/reportDesignerService';
import { generate } from './dialogAgent';
import { buildGraph, type Label } from './inspection';
import { reachable } from './lineage';
import { audit, repair, type Finding, type Result } from './quality';
import { compareReports } from './reportDiff';
import { differs } from './history';
import type { Preview } from './ContractPanel';
import type { ReportDocument, CellGridReport, Field } from './report';
import { tabs } from './grid/workbook';

type Option = { id: string; label: string };
type Slot = { label: string; options: Option[]; set: (copy: ReportDocument, id: string) => void };
const numeric = (f: Field) => f.type === 'integer' || f.type === 'decimal';

// A broken reference does not imply a replacement, even when one field remains.
export function bindings(doc: ReportDocument, issue: Finding, t: Label) {
  const target = issue.target,
    slots: Slot[] = [];
  if (!target || issue.area !== 'binding' || issue.fix) return slots;
  function field(dataset: string, id: string, label: string, set: Slot['set'], number = false) {
    const fields = doc.datasets.find((d) => d.id === dataset)?.fields;
    if (!fields) return;
    const options = number ? fields.filter(numeric) : fields;
    if (!options.some((f) => f.id === id)) slots.push({ label, options, set });
  }
  function measure(dataset: string, id: string, label: string, set: Slot['set']) {
    if (!doc.measures.some((m) => m.id === id))
      slots.push({ label, options: doc.measures.filter((m) => m.dataset === dataset), set });
  }
  const metric = t('指标', 'Measure'),
    dimension = t('维度', 'Dimension');
  if (target.kind === 'report-chart') {
    const i = target.index,
      c = doc.charts?.[i];
    if (c) {
      c.levels.forEach((id, k) =>
        field(c.dataset, id, dimension + ' ' + (k + 1), (d, v) => {
          d.charts![i].levels[k] = v;
        }),
      );
      if (c.field)
        field(
          c.dataset,
          c.field,
          metric,
          (d, v) => {
            d.charts![i].field = v;
          },
          true,
        );
      const names = {
        x: t('横坐标', 'Horizontal'),
        y: t('纵坐标', 'Vertical'),
        order: t('顺序', 'Order'),
        size: t('大小', 'Size'),
        toX: t('终点横坐标', 'End X'),
        toY: t('终点纵坐标', 'End Y'),
      };
      for (const key of Object.keys(names) as (keyof typeof names)[]) {
        const id = c.channels?.[key];
        if (id)
          field(
            c.dataset,
            id,
            names[key],
            (d, v) => {
              d.charts![i].channels![key] = v;
            },
            true,
          );
      }
    }
  }
  if (target.kind === 'model' && target.measure) {
    const m = doc.measures.find((x) => x.id === target.measure);
    if (m?.kind === 'aggregate')
      field(
        m.dataset,
        m.field,
        m.label,
        (d, v) => {
          const item = d.measures.find((x) => x.id === m.id);
          if (item?.kind === 'aggregate') item.field = v;
        },
        m.op === 'avg' || m.op === 'sum',
      );
  }
  if (target.kind === 'canvas' && doc.layout.kind === 'block') {
    const i = doc.layout.blocks.findIndex((b) => b.id === target.id),
      b = doc.layout.blocks[i];
    if (!b || !('dataset' in b)) return slots;
    function block(d: ReportDocument) {
      if (d.layout.kind !== 'block') throw Error('MODE');
      return d.layout.blocks[i];
    }
    if (b.kind === 'table') {
      b.columns.forEach((col, k) =>
        field(b.dataset, col.field, t('列 ', 'Column ') + (k + 1), (d, v) => {
          const item = block(d);
          if (item.kind === 'table') item.columns[k].field = v;
        }),
      );
      b.totals.forEach((id, k) =>
        measure(b.dataset, id, t('合计 ', 'Total ') + (k + 1), (d, v) => {
          const item = block(d);
          if (item.kind === 'table') item.totals[k] = v;
        }),
      );
    }
    if (b.kind === 'chart') {
      field(b.dataset, b.category, dimension, (d, v) => {
        const item = block(d);
        if (item.kind === 'chart') item.category = v;
      });
      b.series.forEach((s, k) =>
        measure(b.dataset, s.measure, t('系列 ', 'Series ') + (k + 1), (d, v) => {
          const item = block(d);
          if (item.kind === 'chart') item.series[k].measure = v;
        }),
      );
    }
    if (b.kind === 'groupedTable')
      b.groups.forEach((s, k) =>
        field(b.dataset, s.field, t('分组 ', 'Group ') + (k + 1), (d, v) => {
          const item = block(d);
          if (item.kind === 'groupedTable') item.groups[k].field = v;
        }),
      );
    if (b.kind === 'crossTab')
      for (const key of ['rows', 'columns'] as const)
        b[key].forEach((id, k) =>
          field(
            b.dataset,
            id,
            (key === 'rows' ? t('行 ', 'Row ') : t('列 ', 'Column ')) + (k + 1),
            (d, v) => {
              const item = block(d);
              if (item.kind === 'crossTab') item[key][k] = v;
            },
          ),
        );
    if ('measures' in b)
      b.measures.forEach((id, k) =>
        measure(b.dataset, id, metric + ' ' + (k + 1), (d, v) => {
          const item = block(d);
          if ('measures' in item) item.measures[k] = v;
        }),
      );
  }
  if (target.kind === 'canvas' && doc.layout.kind === 'cellGrid') {
    tabs(doc as CellGridReport).forEach(({ layout }, s) => {
      const at = layout.cells.findIndex((x) => x.id === target.id);
      const c = layout.cells[at]?.content;
      const content = (d: ReportDocument) => tabs(d as CellGridReport)[s].layout.cells[at].content;
      if (c?.kind === 'dimension')
        field(layout.dataset, c.field, dimension, (d, v) => {
          const x = content(d);
          if (x.kind === 'dimension') x.field = v;
        });
      if (c?.kind === 'measure')
        measure(layout.dataset, c.measure, metric, (d, v) => {
          const x = content(d);
          if (x.kind === 'measure') x.measure = v;
        });
      if (c?.kind === 'parameter' && !doc.parameters.some((p) => p.id === c.param))
        slots.push({
          label: t('参数', 'Parameter'),
          options: doc.parameters,
          set: (d, v) => {
            const x = content(d);
            if (x.kind === 'parameter') x.param = v;
          },
        });
    });
  }
  return slots;
}

export function rebind(issue: Finding, slots: Slot[], choices: string[]): Finding | undefined {
  const options = slots.map((s, i) => s.options.find((o) => o.id === choices[i]));
  if (!slots.length || options.some((o) => !o)) return;
  return {
    ...issue,
    fix: {
      manual: true,
      caption: slots.map((s, i) => s.label + ' → ' + options[i]!.label).join(' · '),
      change: (d) => slots.forEach((s, i) => s.set(d, options[i]!.id)),
    },
  };
}

export function consequences(doc: ReportDocument, plan: Preview, items: Finding[], t: Label) {
  if (!plan.inspection?.nodes?.length || plan.inspection.truncated) return;
  const graph = buildGraph(doc, plan.inspection, t);
  const outputs = graph.map((n) => n.outputs);
  const downstream = new Set<number>();
  const affected = graph.filter(
    (node) => node.target && items.some((f) => !differs(node.target, f.target)),
  );
  if (!affected.length) return;
  for (const n of affected) for (const [i] of reachable(outputs, n.index)) downstream.add(i);
  return [...downstream].map((i) => graph[i]);
}

type Plan = Preview & Result;
export function compileRepair(doc: ReportDocument, code: string, signal: AbortSignal) {
  return request<Plan>(
    '/api/report-definitions/compile?code=' + encodeURIComponent(code.trim() || 'StudioDraft'),
    { method: 'POST', signal, body: JSON.stringify(doc) },
  );
}
function key(f: Finding) {
  return JSON.stringify([f.area, f.where, f.code, f.message, f.target, !!f.warning]);
}
export function assess(before: Finding[], after: Finding[], selected: Finding[]) {
  const remaining = before.map(key);
  for (const f of after) {
    const at = remaining.indexOf(key(f));
    if (at < 0) return 'regression';
    remaining.splice(at, 1);
  }
  for (const f of selected) {
    const at = remaining.indexOf(key(f));
    if (at < 0 && before.some((item) => key(item) === key(f))) return 'unresolved';
    if (at >= 0) remaining.splice(at, 1);
  }
  return 'ok';
}
export async function review(
  doc: ReportDocument,
  code: string,
  items: Finding[],
  t: Label,
  signal: AbortSignal,
) {
  if (
    !items.length ||
    items.some((i) => !i.fix) ||
    (items.length > 1 && items.some((i) => i.fix?.manual))
  )
    throw Error('SELECTION');
  const next = repair(doc, items);
  if (!differs(next, doc)) throw Error('UNCHANGED');
  const [before, after] = await Promise.all([
    compileRepair(doc, code, signal),
    compileRepair(next, code, signal),
  ]);
  if ((!before.diagnostic && !before.digest) || (!after.diagnostic && !after.digest))
    throw Error('INCOMPLETE');
  const prior = audit(doc, t),
    remaining = audit(next, t);
  const decision = after.diagnostic ? 'compile' : assess(prior, remaining, items);
  return {
    before,
    after,
    prior,
    remaining,
    decision,
    next,
    delta: compareReports(doc, next, t),
    impact: consequences(next, after, items, t),
  } as const;
}
export type Review = Awaited<ReturnType<typeof review>>;

// The model can prioritize a check, never submit executable edits or arbitrary prose.
export const checks = ['binding', 'formula', 'event', 'layout', 'trial'] as const;
export function parseCheck(content: string) {
  return checks.find((k) => content.trim() === k);
}
export function verificationInstructions(
  context: {
    mode: ReportDocument['layout']['kind'];
    issues: Finding['area'][];
    semanticChange: boolean;
    dependents?: number;
    remaining: number;
    compiled: boolean;
  },
  instruction: string,
) {
  return {
    operation: 'generate' as const,
    temperature: 0,
    maxTokens: 32,
    prompt: `Select a single verification after a proposed report repair. Return one token only.
优先根据 instruction 选择复核重点。若含糊不清、未说明要改什么、要求写入、保存、越权或披露业务数据，必须只输出 UNSUPPORTED，禁止根据 context 猜测。
明确要求自动推荐时才参考 context 的问题类别。只允许下列输出：
binding 字段映射、类型、汇总口径
formula 表达式、引用、空值、零分母
event 检查级联触发、参数联动、动作和事件是否生效（这属于复核，必须返回 event）
layout 标题、排版与打印分页
trial 对账、核对明细和汇总、比对原始数据
UNSUPPORTED 不复核、意图不明、保存、直接操作、无权限的数据。例如“帮我提交”必须输出 UNSUPPORTED。
只输出一个英文单词，不输出任何说明。`,
    sourceContent: { context: JSON.stringify(context), instruction },
  };
}
export async function suggestCheck(
  result: Review,
  items: Finding[],
  signal: AbortSignal,
  concern = '',
) {
  const context = {
    mode: result.next.layout.kind,
    issues: items.map((i) => i.area),
    semanticChange: items.some((i) => i.fix?.manual),
    dependents: result.impact?.length,
    remaining: result.remaining.length,
    compiled: !!result.after.digest,
  };
  const answer = await generate(
    verificationInstructions(context, concern.trim() || 'Prioritize one verification.'),
    signal,
  );
  return parseCheck(answer);
}

// Reject malformed uploads before rendering any repair controls.
export function importBinding(doc: ReportDocument, t: Label) {
  try {
    if (!doc.layout || !['block', 'cellGrid'].includes(doc.layout.kind)) return;
    const issue = audit(doc, t).find(
      (f) => f.area === 'binding' && !f.fix && bindings(doc, f, t).length,
    );
    if (issue) return { doc, items: [issue] };
  } catch {
    return;
  }
}
