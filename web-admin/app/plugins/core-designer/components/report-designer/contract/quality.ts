import { formulaRepair } from './diagnostics';
import { parseDefault } from './panel/defaultFormula';
import type { ReportDocument, CellGridReport, PanelValue } from './report';
import { ruleTarget, type Label, type Target } from './inspection';
import { Coordinates, GridError, address } from './grid/coordinates';
import { localTrial } from './grid/localTrial';
import { parseFormula } from './grid/language';
import { view } from './grid/workbook';
import type { PendingInput } from './draftBackup';
import { dependencies, inputSources, ordered } from './panel/bindings';
import { feedbackRules } from './panel/EventFlow';
import { parentRepair } from './repair';

export type Finding = {
  area: 'formula' | 'binding' | 'event' | 'layout';
  where: string;
  message: string;
  target?: Target;
  code?: string;
  warning?: boolean;
  fix?: {
    manual?: boolean;
    compare?: boolean;
    caption: string;
    change: (copy: ReportDocument) => void;
  };
};
export type Result = {
  sourceId?: string;
  diagnostic?: { code: string; pointer: string };
  steps: number;
  edges: number;
  stages: number;
  digest?: string;
};
export function repair(doc: ReportDocument, items: Finding[]) {
  const copy = structuredClone(doc);
  for (const item of items) item.fix?.change(copy);
  return copy;
}
export function inputFinding(
  doc: ReportDocument,
  input: PendingInput,
  t: Label,
): Finding | undefined {
  if (doc.layout.kind !== 'cellGrid' || !input.text.startsWith('=')) return;
  try {
    const grid = view(doc as CellGridReport, input.position).layout;
    parseFormula(input.text, new Coordinates(grid));
  } catch (e) {
    const at = e instanceof GridError ? e.at + 1 : 1;
    return {
      area: 'formula',
      where: address(input),
      message:
        (e instanceof GridError && ['REF', 'BOUNDS', 'EMPTY', 'ADDRESS'].includes(e.code)
          ? t('引用无效，检查工作表与单元格', 'Check sheet and cell references')
          : t('检查函数、括号和操作数', 'Check function, parentheses and operands')) +
        t(' · 字符 ', ' · Character ') +
        at,
    };
  }
}
export function audit(doc: ReportDocument, t: Label) {
  const out: Finding[] = [];
  const datasets = new Map(
    doc.datasets.map((d) => [d.id, new Map(d.fields.map((f) => [f.id, f]))]),
  );
  const measures = new Set(doc.measures.map((m) => m.id));
  const users = doc.parameters.filter((p) => p.input === 'user');
  const inputs = new Set(users.map((p) => p.id));
  const components = new Set(
    (doc.layout.kind === 'block' ? doc.layout.blocks : doc.layout.cells).map((c) => c.id),
  );
  const charts = new Set(doc.charts?.map((c) => c.id));
  const missing = t(
    '数据绑定失效，请重新选择数据集或字段。',
    'Select an available dataset and field.',
  );
  function fields(ds: string, keys: (string | undefined)[], where: string, target: Target) {
    const source = datasets.get(ds);
    if (!source || keys.some((k) => k !== undefined && !source.has(k)))
      out.push({ area: 'binding', where, target, message: missing });
  }
  if (!doc.title.trim())
    out.push({
      area: 'layout',
      where: t('报表', 'Report'),
      message: t('填写报表标题。', 'Enter a report title.'),
      code: 'TITLE',
      fix: {
        caption: t('使用默认标题', 'Use default title'),
        change: (d) => {
          d.title = t('未命名报表', 'Untitled report');
        },
      },
    });
  for (const [i, m] of doc.measures.entries())
    fields(
      m.dataset,
      m.kind === 'aggregate' ? [m.field] : [],
      m.label || t('指标 ', 'Measure ') + (i + 1),
      { kind: 'model', dataset: m.dataset, measure: m.id },
    );
  doc.charts?.forEach((c, index) => {
    const target: Target = { kind: 'report-chart', index },
      where = t('图表 ', 'Chart ') + (index + 1);
    const numeric = [...Object.values(c.channels ?? {}), c.field].filter((x): x is string => !!x);
    fields(c.dataset, [...c.levels, ...numeric], where, target);
    const source = datasets.get(c.dataset);
    if (
      numeric.some((k) => {
        const f = source?.get(k);
        return f && !['decimal', 'integer'].includes(f.type);
      })
    )
      out.push({
        area: 'binding',
        where,
        target,
        message: t(
          '图表度量和数值通道需要数值字段。',
          'Bind chart measures and numeric channels to numeric fields.',
        ),
      });
    if (!c.title.trim())
      out.push({
        area: 'layout',
        where,
        target,
        message: t('图表缺少标题。', 'Missing chart title.'),
        code: 'CHART_TITLE',
        fix: {
          caption: where,
          change: (d) => {
            d.charts![index].title = where;
          },
        },
      });
  });
  if (doc.layout.kind === 'block') {
    doc.layout.blocks.forEach((b, i) => {
      const target: Target = { kind: 'canvas', id: b.id },
        where = t('区块 ', 'Block ') + (i + 1);
      if ('title' in b && b.title !== undefined && !b.title.trim())
        out.push({
          area: 'layout',
          where,
          target,
          message: t('标题仅含空白。', 'Whitespace-only title.'),
          fix: {
            caption: t('移除空白标题', 'Remove blank title'),
            change: (d) => {
              if (d.layout.kind === 'block') {
                const item = d.layout.blocks[i];
                if ('title' in item) delete item.title;
              }
            },
          },
        });
      if (!('dataset' in b)) return;
      const keys =
        b.kind === 'table'
          ? b.columns.map((x) => x.field)
          : b.kind === 'crossTab'
            ? [...b.rows, ...b.columns]
            : b.kind === 'groupedTable'
              ? b.groups.map((x) => x.field)
              : b.kind === 'chart'
                ? [b.category]
                : [];
      fields(b.dataset, keys, where, target);
      const ids =
        b.kind === 'chart'
          ? b.series.map((s) => s.measure)
          : b.kind === 'table'
            ? b.totals
            : 'measures' in b
              ? b.measures
              : [];
      if (ids.some((id) => !measures.has(id)))
        out.push({
          area: 'binding',
          where,
          target,
          message: t('指标已失效，请重新选择。', 'Select an available measure.'),
        });
      if (b.kind === 'table')
        b.columns.forEach((col, j) => {
          const label = datasets.get(b.dataset)?.get(col.field)?.label;
          if (!col.label.trim())
            out.push({
              area: 'binding',
              where: where + t(' · 列 ', ' · Column ') + (j + 1),
              target,
              message: t('列标题为空。', 'Missing column title.'),
              fix: label?.trim()
                ? {
                    caption: label,
                    change: (d) => {
                      if (d.layout.kind === 'block') {
                        const block = d.layout.blocks[i];
                        if (block.kind === 'table') block.columns[j].label = label;
                      }
                    },
                  }
                : undefined,
            });
        });
    });
  } else {
    const idx = new Coordinates(doc.layout);
    const values = localTrial(doc as CellGridReport, idx).values;
    const seen = new Set<string>();
    for (const sheet of idx.sheets.values()) {
      const g = sheet.grid;
      fields(g.dataset, [], sheet.name, { kind: 'model', dataset: g.dataset });
      for (const cell of g.cells) {
        const target: Target = { kind: 'canvas', id: cell.id },
          where = idx.label(cell.id),
          c = cell.content;
        if (c.kind === 'dimension') fields(g.dataset, [c.field], where, target);
        if (
          (c.kind === 'measure' && !measures.has(c.measure)) ||
          (c.kind === 'parameter' && !doc.parameters.some((p) => p.id === c.param))
        )
          out.push({
            area: 'binding',
            where,
            target,
            message: t('重新绑定参数或指标。', 'Rebind the parameter or measure.'),
          });
        const v = values.get(cell.id);
        if (v?.kind !== 'error' || seen.has(v.origin)) continue;
        seen.add(v.origin);
        const id = idx.owners.has(v.origin) ? v.origin : cell.id;
        const messages: Record<string, string> = {
          DIV_ZERO: t('除数为零，请检查分母或用 IF 保护。', 'Guard the zero divisor with IF.'),
          CYCLE: t('存在循环引用，请断开依赖。', 'Break the circular formula reference.'),
          REF: t('单元格引用失效。', 'Invalid cell reference.'),
          TYPE: t('公式操作数类型不匹配。', 'Incompatible formula operands.'),
          SPILL_REF: t('溢出引用没有对应的数组。', 'Reference a spilling array.'),
          SPILL_BOUNDS: t('数组超出工作表范围。', 'Array extends beyond this sheet.'),
          SPILL_BLOCKED: t('数组溢出区域被占用。', 'Clear the spill range.'),
        };
        const guard = v.code === 'DIV_ZERO' ? formulaRepair(doc, id) : undefined;
        out.push({
          fix: guard
            ? {
                compare: true,
                manual: true,
                caption:
                  t('分母为零时返回 0', 'Return zero for zero divisor') +
                  ' · ' +
                  guard.before +
                  ' → ' +
                  guard.after,
                change: guard.change,
              }
            : undefined,
          area: 'formula',
          where: idx.label(id),
          target: { kind: 'canvas', id },
          message:
            messages[v.code] ??
            t('请在完整试算中复核该公式。', 'Verify the formula in a full trial.'),
          warning: !messages[v.code],
        });
      }
    }
  }
  const panel = doc.panel;
  const parents = new Map(panel?.controls.map((c) => [c.parameter, c.lookup?.dependsOn]));
  const affected = new Set<string>();
  function dependency(p: (typeof users)[number], message: string) {
    const index = panel?.controls.findIndex((c) => c.parameter === p.id) ?? -1;
    out.push({
      area: 'event',
      where: p.label || t('参数', 'Input'),
      target: index >= 0 ? { kind: 'panel-control', index } : undefined,
      message,
    });
    affected.add(p.id);
  }
  for (const p of users) {
    const sources = [...dependencies(p), ...inputSources(p.validWhen), parents.get(p.id)];
    if (sources.some((id) => id !== undefined && !inputs.has(id)))
      dependency(
        p,
        t(
          '默认值、条件或级联引用了已删除的参数。',
          'Default, condition or cascade depends on a missing input.',
        ),
      );
  }
  if (!affected.size) {
    try {
      ordered(doc.parameters, panel);
    } catch (error) {
      const graph = new Map(users.map((p) => [p.id, [...dependencies(p), parents.get(p.id)]]));
      const cycle = error instanceof Error && error.message === 'CYCLE';
      for (const p of users) {
        if (cycle) {
          const seen = new Set(graph.get(p.id));
          for (const id of seen) if (id) for (const next of graph.get(id) ?? []) seen.add(next);
          if (seen.has(p.id))
            dependency(
              p,
              t(
                '参数依赖形成循环，请检查默认值和级联来源。',
                'Break the loop in defaults and cascading inputs.',
              ),
            );
        } else if (p.kind === 'number' && p.defaultFormula !== undefined) {
          try {
            if (
              p.defaultFrom ||
              parseDefault(p.defaultFormula).refs.some(
                (id) => !users.some((u) => u.id === id && u.kind === 'number'),
              )
            )
              throw Error('SOURCE');
          } catch {
            dependency(
              p,
              t(
                '检查默认公式的语法和数值参数。',
                'Check default expression syntax and numeric inputs.',
              ),
            );
          }
        }
      }
      if (!affected.size)
        out.push({
          area: 'event',
          where: t('参数面板', 'Input panel'),
          message: t('检查参数引用和依赖深度。', 'Verify input references and dependency depth.'),
        });
    }
  }
  if (!panel) return out;
  const selectable = new Set([...components, ...charts]);
  if (panel.dashboard && !inputs.has(panel.dashboard.parameter))
    out.push({
      area: 'binding',
      where: t('仪表盘', 'Dashboard'),
      message: t('仪表盘联动参数已移除。', 'Dashboard input no longer exists.'),
    });
  const loops = feedbackRules(panel, doc.parameters);
  panel.controls.forEach((c, index) => {
    const target: Target = { kind: 'panel-control', index },
      where = t('参数控件 ', 'Input ') + (index + 1);
    if (!inputs.has(c.parameter))
      out.push({
        area: 'binding',
        where,
        target,
        message: t('参数已移除。', 'Parameter no longer available.'),
      });
    if (c.span > panel.columns)
      out.push({
        area: 'layout',
        where,
        target,
        message: t('控件超出面板宽度。', 'Control exceeds panel width.'),
        fix: {
          caption: t('收窄至 ', 'Resize to ') + panel.columns,
          change: (d) => {
            d.panel!.controls[index].span = panel.columns;
          },
        },
      });
    const l = c.lookup;
    if (l)
      fields(l.dataset, [l.valueField, l.labelField, l.parentField, l.filterField], where, target);
  });
  panel.rules.forEach((r, index) => {
    const where = t('事件规则 ', 'Event rule ') + (index + 1),
      target: Target = { kind: 'panel-rule', index };
    const choices =
      r.event === 'change'
        ? inputs
        : r.event === 'pick'
          ? selectable
          : ['brush', 'drill'].includes(r.event)
            ? charts
            : undefined;
    if (r.event === 'dashboard' && !panel.dashboard)
      out.push({
        area: 'event',
        where,
        target,
        message: t('请先绑定仪表盘。', 'Connect a dashboard first.'),
        code: 'PANEL_SOURCE',
      });
    if (choices && !choices.has(r.source ?? '')) {
      const id = choices.size === 1 ? [...choices][0] : undefined;
      out.push({
        area: 'event',
        where,
        target,
        code: 'PANEL_SOURCE',
        message: t('事件来源缺失或已删除。', 'Missing event source.'),
        fix: id
          ? {
              caption:
                t('绑定唯一可用来源', 'Bind sole available source') +
                ' · ' +
                (users.find((p) => p.id === id)?.label ??
                  doc.charts?.find((c) => c.id === id)?.title ??
                  t('画布对象', 'Canvas object')),
              change: (d) => {
                d.panel!.rules[index].source = id;
              },
            }
          : undefined,
      });
    }
    if (r.event === 'click' && !r.label?.trim()) {
      const label = r.title?.trim() || t('操作 ', 'Action ') + (index + 1);
      out.push({
        area: 'event',
        where,
        target,
        code: 'PANEL_LABEL',
        message: t('缺少按钮标题。', 'Button needs a label.'),
        fix: {
          caption: label,
          change: (d) => {
            d.panel!.rules[index].label = label;
          },
        },
      });
    }
    if (loops.has(index))
      out.push({
        area: 'event',
        where,
        target,
        warning: true,
        message: t(
          '变更动作可能回写来源，请检查联动回路。',
          'Check feedback into the source parameter.',
        ),
      });
    function bad(field: string, code: string) {
      out.push({
        area: 'event',
        where,
        target: { kind: 'panel-rule', index, field },
        code,
        message: t(
          '条件或动作引用了无效参数。',
          'Condition or action refers to a missing parameter.',
        ),
      });
    }
    function read(v: PanelValue | undefined, field: string) {
      if (v?.fromKind === 'parameter' && !inputs.has(v.parameter ?? ''))
        bad(field, 'PANEL_PARAMETER');
    }
    r.actions.forEach((a, i) => {
      if (a.kind !== 'refresh' && !inputs.has(a.parameter ?? ''))
        bad('actions/' + i, 'PANEL_TARGET');
      read(a.value, 'actions/' + i + '/value');
    });
    r.conditions.forEach((c, i) => {
      read(c.left, 'conditions/' + i + '/left');
      read(c.right, 'conditions/' + i + '/right');
    });
  });
  return out;
}

export function compiledFinding(
  doc: ReportDocument,
  result: Result,
  t: Label,
): Finding | undefined {
  const diag = result.diagnostic;
  if (!diag) return;
  const { pointer, code } = diag,
    id = result.sourceId;
  const rule = ruleTarget(pointer, doc, t);
  let where = rule?.label ?? t('报表结构', 'Report structure'),
    target = rule?.target;
  const m = /^\/(datasets|measures)\/(\d+)/.exec(pointer);
  if (m) {
    const measure = m[1] === 'measures' ? doc.measures[+m[2]] : undefined;
    const dataset = measure?.dataset ?? doc.datasets[+m[2]]?.id;
    if (dataset) {
      target = { kind: 'model', dataset, measure: measure?.id };
      where = measure?.label ?? t('数据集 ', 'Dataset ') + (+m[2] + 1);
    }
  }
  if (id && !target) {
    if (doc.layout.kind === 'cellGrid') {
      const idx = new Coordinates(doc.layout);
      if (idx.owners.has(id)) {
        where = idx.label(id);
        const n = /\/rules\/(\d+)/.exec(pointer);
        target = { kind: 'canvas', id, rule: n ? +n[1] : undefined };
      }
    } else {
      const i = doc.layout.blocks.findIndex((b) => b.id === id);
      if (i >= 0) {
        where = t('区块 ', 'Block ') + (i + 1);
        target = { kind: 'canvas', id };
      }
    }
  }
  const parent = parentRepair(doc, id, code);
  return {
    area: rule ? 'event' : m ? 'binding' : pointer.includes('/content/expr') ? 'formula' : 'layout',
    target,
    where,
    code,
    message: parent
      ? t('父格方向无效。', 'Invalid parent direction.')
      : t('编译未通过，请核对引用和配置。', 'Compilation failed. Check bindings and settings.'),
    fix: parent
      ? {
          caption: t('绑定唯一匹配父格', 'Bind the only matching parent'),
          change: (d) => {
            if (d.layout.kind === 'cellGrid' && parent.updated.layout.kind === 'cellGrid') {
              const cell = d.layout.cells.find((c) => c.id === parent.id);
              if (cell) cell.scope[parent.side] = { mode: 'explicit', cell: parent.to };
            }
          },
        }
      : undefined,
  };
}
