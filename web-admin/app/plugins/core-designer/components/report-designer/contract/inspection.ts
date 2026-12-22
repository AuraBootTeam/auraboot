import { createContext } from 'react';
import type { components } from '~/generated/internal-api/schema';
import type { ReportDocument, CellGridReport } from './report';
import { Coordinates } from './grid/coordinates';
import { tabs } from './grid/workbook';

export type Inspection = components['schemas']['ReportPlanInspection'];
export type Target =
  | { kind: 'canvas'; id: string; rule?: number }
  | { kind: 'model'; dataset: string; measure?: string }
  | { kind: 'panel-rule' | 'panel-control' | 'report-chart'; index: number; field?: string };
export type Label = (zh: string, en: string) => string;

export function buildGraph(doc: ReportDocument, info: Inspection, t: Label) {
  if (info.truncated) return [];
  const sheets = doc.layout.kind === 'cellGrid' ? tabs(doc as CellGridReport) : [];
  const cells = sheets.flatMap((s) => s.layout.cells);
  const coordinates = doc.layout.kind === 'cellGrid' ? new Coordinates(doc.layout) : undefined;
  const blocks = doc.layout.kind === 'block' ? doc.layout.blocks : [];
  const labels: Record<string, string> = {
    READ: t('数据集', 'Dataset'),
    MEASURE: t('指标', 'Measure'),
    GROUP: t('关联', 'Relation'),
    AXIS: t('动态轴', 'Axis'),
    BAND: t('重复带', 'Band'),
    CELL: t('单元格', 'Cell'),
    CHILD: t('子报表', 'Subreport'),
    WINDOW: t('窗口计算', 'Window'),
    BLOCK: t('区块', 'Block'),
    LAYOUT: t('布局输出', 'Layout'),
  };
  const nodes = (info.nodes ?? []).map((node, index) => {
    const op = node.operation ?? '';
    const at = node.sourceIndex ?? -1;
    let target: Target | undefined;
    let name = at < 0 ? '' : String(at + 1);
    if (['CELL', 'WINDOW', 'CHILD'].includes(op) && cells[at] && coordinates) {
      const id = cells[at].id;
      name = coordinates.label(id);
      target = { kind: 'canvas', id };
    } else if (op === 'BLOCK' && blocks[at]) {
      const block = blocks[at];
      if ('title' in block && block.title) name += ' · ' + block.title;
      target = { kind: 'canvas', id: block.id };
    } else if (op === 'READ' && doc.datasets[at]) {
      const ds = doc.datasets[at];
      name += ' · ' + ds.fields.length + t(' 个字段', ' fields');
      target = { kind: 'model', dataset: ds.id };
    } else if (op === 'MEASURE' && doc.measures[at]) {
      const m = doc.measures[at];
      name = m.label;
      target = { kind: 'model', dataset: m.dataset, measure: m.id };
    }
    return {
      index,
      op,
      label: ((labels[op] ?? t('步骤', 'Step')) + ' ' + name).trim(),
      target,
      stage: node.stage ?? 0,
      inputs: node.inputs ?? [],
      outputs: [] as number[],
    };
  });
  for (const node of nodes) for (const input of node.inputs) nodes[input]?.outputs.push(node.index);
  return nodes;
}

export function ruleTarget(
  pointer: string,
  doc: ReportDocument,
  t: Label,
): { label: string; target: Target } | undefined {
  const match = /^\/(panel\/rules|panel\/controls|charts|parameters)\/(\d+)(?:\/|$)/.exec(pointer);
  if (!match) return;
  const index = Number(match[2]);
  switch (match[1]) {
    case 'panel/rules':
      if (doc.panel?.rules[index]) {
        const nested =
          /^\/panel\/rules\/\d+\/(actions|conditions)\/(\d+)\/(?:(left|right|value)\/)?(parameter|operand|kind)$/.exec(
            pointer,
          );
        const label = t('事件规则', 'Event rule') + ' ' + (index + 1);
        if (!nested) return { label, target: { kind: 'panel-rule', index } };
        const [, group, at, side] = nested;
        const part = group === 'actions' ? t('动作', 'Action') : t('条件', 'Condition');
        return {
          label: label + ' · ' + part + ' ' + (Number(at) + 1),
          target: { kind: 'panel-rule', index, field: [group, at, side].filter(Boolean).join('/') },
        };
      }
      break;
    case 'charts':
      if (doc.charts?.[index])
        return {
          label: t('图表', 'Chart') + ' ' + (index + 1),
          target: { kind: 'report-chart', index },
        };
      break;
    default: {
      const controls = doc.panel?.controls ?? [];
      const at =
        match[1] === 'parameters'
          ? controls.findIndex((c) => c.parameter === doc.parameters[index]?.id)
          : index;
      if (controls[at])
        return {
          label: t('参数控件', 'Input') + ' ' + (at + 1),
          target: { kind: 'panel-control', index: at },
        };
    }
  }
}

export const ModelFocus = createContext<Extract<Target, { kind: 'model' }> | undefined>(undefined);
