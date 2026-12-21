import { EventFlow } from './EventFlow';
import { parseDefault } from './defaultFormula';
import { InputConditions } from './InputConditions';
import { predicates, dependencies } from './bindings';
import { periodDefault } from './period';
import { useRef, useState } from 'react';
import { dashboardService } from '~/plugins/core-dashboard/services/dashboardService';
import type {
  PeriodUnit,
  ReportPeriod,
  ReportDocument,
  ParameterPanel,
  PanelValue,
  Parameter,
  PanelAction,
  PanelRule,
  PanelControl,
  Filter,
} from '../report';
import { inputClass as input, buttonClass as button, useLabel } from '../grid/GridSetup';
import { uid } from '../grid/commands';
import { Coordinates } from '../grid/coordinates';

type Patch = Partial<Pick<ReportDocument, 'panel' | 'datasets' | 'parameters'>>;
const auto = (parameter: string): PanelControl => ({ parameter, widget: 'auto', span: 1 });
function choose<T extends string>(
  name: string,
  v: T,
  options: [T, string][],
  change: (v: T) => void,
  diagnostic?: string,
) {
  return (
    <label className="grid min-w-0 gap-1 text-xs">
      {name}
      <select
        aria-label={name}
        data-diagnostic={diagnostic}
        className={input + ' w-full min-w-0'}
        value={v}
        onChange={(e) => change(e.target.value as T)}
      >
        {options.map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}
function field(
  name: string,
  v: string | undefined,
  change: (v: string) => void,
  diagnostic?: string,
) {
  return (
    <label className="grid min-w-0 gap-1 text-xs">
      {name}
      <input
        aria-label={name}
        data-diagnostic={diagnostic}
        className={input + ' w-full min-w-0'}
        value={v ?? ''}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
const row = 'flex flex-wrap items-end gap-2';
export function PanelDesigner({ doc, apply }: { doc: ReportDocument; apply: (p: Patch) => void }) {
  const t = useLabel();
  const cards = useRef(new Map<number, HTMLElement>());
  function focusRule(i: number) {
    const card = cards.current.get(i);
    card?.scrollIntoView({ block: 'center' });
    card?.focus({ preventScroll: true });
  }
  const [current, select] = useState(''),
    [kind, setKind] = useState<'text' | 'number' | 'date' | 'dateRange'>('text');
  const [dashboards, list] = useState<[string, string][]>([]),
    [error, fail] = useState(false);
  const users = doc.parameters.filter((p) => p.input === 'user');
  const params: [string, string][] = users.map((p) => [p.id, p.label]);
  const first = users[0]?.id;
  const panel: ParameterPanel = structuredClone(
    doc.panel ?? { columns: 2, controls: [], rules: [] },
  );
  panel.controls = panel.controls.filter((c) => users.some((p) => p.id === c.parameter));
  for (const p of users)
    if (!panel.controls.some((c) => c.parameter === p.id)) panel.controls.push(auto(p.id));
  const save = () => apply({ panel });
  const c = panel.controls.find((x) => x.parameter === current) ?? panel.controls[0];
  const p = users.find((x) => x.id === c?.parameter);
  const excluded = new Set([p?.id]);
  for (let i = 0; i < users.length; i++) {
    const previous = excluded.size;
    for (const candidate of users)
      if (dependencies(candidate).some((key) => excluded.has(key))) excluded.add(candidate.id);
    if (excluded.size === previous) break;
  }
  const inputSources = users.filter((x) => !excluded.has(x.id));
  // Keep stable DSL symbols out of the authoring surface. Include the ordinal
  // so repeated or renamed labels cannot silently rebind an existing reference.
  const aliases = users.map((x, i) => ({
    id: x.id,
    name: '$[' + (i + 1) + ' · ' + x.label.replaceAll(']', '］') + ']',
  }));
  const displayFormula = (raw: string) =>
    raw.replace(
      /\$([A-Za-z][A-Za-z0-9_]*)/g,
      (_, id) => aliases.find((a) => a.id === id)?.name ?? '$[?]',
    );
  const saveFormula = (text: string) =>
    text.replace(/\$\[[^\]]+\]/g, (name) => {
      const alias = aliases.find((a) => a.name === name);
      return alias ? '$' + alias.id : name;
    });
  const defaults = inputSources.filter(
    (x) =>
      p &&
      !(x.kind === 'text' && x.multiple) &&
      !(p.kind === 'text' && p.multiple) &&
      p.kind !== 'select' &&
      (p.kind === 'dateRange' && p.period ? x.kind === 'date' : x.kind === p.kind),
  );
  const preview = p?.kind === 'dateRange' && p.period ? periodDefault(p.period) : undefined;
  function move(i: number, j: number) {
    if (i < 0 || j < 0 || j >= panel.controls.length) return;
    const [x] = panel.controls.splice(i, 1);
    panel.controls.splice(j, 0, x);
    select(x.parameter);
    save();
  }
  function updateParam(next: Parameter) {
    apply({ parameters: doc.parameters.map((item) => (item === p ? next : item)) });
  }
  function updatePeriod(period: ReportPeriod | undefined) {
    if (p?.kind === 'dateRange')
      updateParam({
        ...p,
        period,
        defaultFrom: !!period === !!p.period ? p.defaultFrom : undefined,
        default: undefined,
        readOnly: period?.anchor ? p.readOnly : false,
      });
  }
  const dsOptions = doc.datasets.map(
    (d, i) => [d.id, t('数据集', 'Dataset') + ' ' + (i + 1)] as [string, string],
  );
  const source = doc.datasets.find((d) => d.id === c?.lookup?.dataset) ?? doc.datasets[0];
  const fields = source?.fields.map((f) => [f.id, f.label] as [string, string]) ?? [];
  function multiple(on: boolean) {
    if (p?.kind !== 'text') return;
    apply({
      panel,
      parameters: doc.parameters.map((a) =>
        a === p
          ? { ...p, multiple: on, default: undefined, defaultFrom: undefined, readOnly: false }
          : a,
      ),
      datasets: doc.datasets.map((d) => ({
        ...d,
        filters: d.filters.map((f) =>
          f.value.kind === 'param' && f.value.param === p.id
            ? { ...f, operator: on ? 'in' : 'eq' }
            : f,
        ),
      })),
    });
  }
  const widgets: [PanelControl['widget'], string][] = [['auto', t('默认', 'Default')]];
  if (p?.kind === 'dateRange') widgets.push(['monthRange', t('日期区间与整月', 'Range and month')]);
  if (p?.kind === 'text')
    widgets.push(
      ['organization', t('组织树', 'Organizations')],
      ['department', t('部门', 'Departments')],
      ['member', t('人员', 'People')],
    );
  if (p?.kind === 'text' && fields.length)
    widgets.push(['lookup', t('数据集选择器', 'Dataset picker')]);
  if (p?.kind === 'number') widgets.push(['slider', t('滑块与数值', 'Slider and number')]);
  if (p?.kind === 'text' || p?.kind === 'select')
    widgets.push(
      ['chips', t('选项按钮', 'Chips')],
      ['search', t('搜索建议', 'Search')],
      ['toggle', t('双态开关', 'Toggle')],
    );
  const chartSources: [string, string][] = (doc.charts ?? []).map((c) => [c.id, c.title]);
  function sources(): [string, string][] {
    if (doc.layout.kind === 'block')
      return doc.layout.blocks.map((b, i) => [
        b.id,
        i + 1 + ' · ' + (('title' in b && b.title) || b.kind),
      ]);
    try {
      const idx = new Coordinates(doc.layout);
      return [...idx.owners.keys()].map((id) => [id, idx.label(id)]);
    } catch {
      return [];
    }
  }
  function expression(x: PanelValue, path: string) {
    return (
      <div data-rule-field={path} className={row + ' rounded bg-slate-100 p-2'}>
        {choose(
          t('取值', 'Value'),
          x.fromKind,
          [
            ['event', t('事件值', 'Event')],
            ['literal', t('常量', 'Literal')],
            ['parameter', t('参数', 'Parameter')],
          ],
          (v) => {
            x.fromKind = v;
            if (v === 'parameter') x.parameter = first;
            else delete x.parameter;
            if (v === 'literal') x.text = '';
            else delete x.text;
            save();
          },
        )}
        {x.fromKind === 'parameter' &&
          choose(
            t('引用参数', 'Reference'),
            x.parameter ?? '',
            params,
            (v) => {
              x.parameter = v;
              save();
            },
            'PANEL_PARAMETER',
          )}
        {x.fromKind === 'literal' &&
          field(t('常量值', 'Constant'), x.text, (v) => {
            x.text = v;
            save();
          })}
        {choose(
          t('函数', 'Transform'),
          x.transform ?? 'identity',
          [
            ['identity', t('原值', 'Identity')],
            ['trim', 'TRIM'],
            ['upper', 'UPPER'],
            ['lower', 'LOWER'],
            ['year', 'YEAR'],
            ['start', 'START'],
            ['end', 'END'],
            ['add', '+'],
            ['multiply', '×'],
          ],
          (v) => {
            x.transform = v;
            if (v === 'add' || v === 'multiply') x.operand = '1';
            else delete x.operand;
            save();
          },
        )}
        {(x.transform === 'add' || x.transform === 'multiply') &&
          field(
            t('运算数', 'Operand'),
            x.operand,
            (v) => {
              x.operand = v;
              save();
            },
            'PANEL_NUMBER',
          )}
      </div>
    );
  }
  function action(k: PanelAction['kind']): PanelAction {
    return k === 'refresh'
      ? { kind: k }
      : k === 'set'
        ? { kind: k, parameter: first, value: { fromKind: 'event' } }
        : { kind: k, parameter: first };
  }
  const dash = panel.dashboard;
  return (
    <details
      data-testid="panel-designer"
      className="min-w-0 space-y-3 rounded-lg border bg-white p-3 text-sm text-slate-700"
      onToggle={(e) => {
        if (e.currentTarget.open)
          dashboardService
            .list({ status: 'published' })
            .then((ds) => list(ds.filter((d) => d.pid).map((d) => [d.pid!, d.title])))
            .catch(() => fail(true));
      }}
    >
      <summary className="cursor-pointer font-semibold">
        {t('参数面板与事件', 'Panel and events')} · {users.length}
      </summary>
      <label>
        <input
          type="checkbox"
          checked={!!doc.panel}
          onChange={(e) => apply({ panel: e.target.checked ? panel : undefined })}
        />{' '}
        {t('启用统一面板', 'Enable panel')}
      </label>
      {doc.panel && (
        <>
          <div className={row}>
            {choose(
              t('布局列数', 'Columns'),
              String(panel.columns),
              ['1', '2', '3', '4'].map((v) => [v, v]),
              (v) => {
                panel.columns = Number(v);
                for (const x of panel.controls) x.span = Math.min(x.span, panel.columns);
                save();
              },
            )}
            {choose(
              t('参数类型', 'Input type'),
              kind,
              [
                ['text', t('文本', 'Text')],
                ['number', t('数值', 'Number')],
                ['date', t('日期', 'Date')],
                ['dateRange', t('日期区间', 'Date range')],
              ],
              setKind,
            )}
            <button
              className={button}
              onClick={() => {
                const id = uid();
                const next: Parameter = {
                  id,
                  label: t('参数', 'Parameter') + ' ' + (users.length + 1),
                  input: 'user',
                  required: false,
                  kind,
                };
                panel.controls.push(auto(id));
                select(id);
                apply({ panel, parameters: [...doc.parameters, next] });
              }}
            >
              {t('添加参数', 'Add input')}
            </button>
          </div>
          <div
            className="grid gap-1 rounded-lg bg-slate-100 p-2"
            style={{ gridTemplateColumns: 'repeat(' + panel.columns + ',minmax(0,1fr))' }}
          >
            {panel.controls.map((x, i) => (
              <button
                key={x.parameter}
                data-testid="panel-control"
                draggable
                style={{ gridColumn: 'span ' + x.span }}
                onDragStart={(e) => e.dataTransfer.setData('application/x-panel', x.parameter)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  move(
                    panel.controls.findIndex(
                      (k) => k.parameter === e.dataTransfer.getData('application/x-panel'),
                    ),
                    i,
                  );
                }}
                onClick={() => select(x.parameter)}
                aria-pressed={x === c}
                className={
                  'truncate rounded border p-2 ' +
                  (x === c ? 'border-blue-600 bg-blue-50 text-blue-800' : 'bg-white')
                }
              >
                ⠿ {users.find((a) => a.id === x.parameter)?.label}
              </button>
            ))}
          </div>
          {c && p && (
            <>
              <div className={row}>
                {field(t('控件标题', 'Control label'), p.label, (v) =>
                  apply({
                    parameters: doc.parameters.map((a) => (a === p ? { ...p, label: v } : a)),
                  }),
                )}
                {p.kind === 'dateRange' && (
                  <>
                    {choose<PeriodUnit | 'free'>(
                      t('期间粒度', 'Period unit'),
                      p.period?.unit ?? 'free',
                      [
                        ['free', t('自由区间', 'Free interval')],
                        ['day', t('日', 'Day')],
                        ['month', t('月', 'Month')],
                        ['quarter', t('季', 'Quarter')],
                        ['year', t('年', 'Year')],
                        ['fiscalYear', t('财年', 'Fiscal year')],
                        ['fiscalQuarter', t('财季', 'Fiscal quarter')],
                        ['fiscalMonth', t('会计月', 'Fiscal month')],
                        ['fiscal445', t('零售财期 4-4-5', 'Retail 4-4-5')],
                      ],
                      (v) =>
                        updatePeriod(
                          v === 'free' ? undefined : { firstMonth: 1, ...p.period, unit: v },
                        ),
                    )}
                    {p.period && (
                      <>
                        {(p.period.unit.startsWith('fiscal') ||
                          /FYEND|FYSTART/.test(p.period.formula ?? '')) &&
                          choose(
                            t('财年起始月', 'Fiscal start month'),
                            String(p.period.firstMonth),
                            Array.from({ length: 12 }, (_, i) => [String(i + 1), String(i + 1)]),
                            (v) => updatePeriod({ ...p.period!, firstMonth: Number(v) }),
                          )}
                        <label className="grid gap-1">
                          {t('默认基准日', 'Default reference date')}
                          <input
                            type="date"
                            className={input}
                            value={p.period.anchor ?? ''}
                            onChange={(e) =>
                              updatePeriod({
                                ...p.period!,
                                anchor: e.target.value || undefined,
                                formula: e.target.value ? p.period?.formula : undefined,
                                offset: e.target.value ? p.period?.offset : undefined,
                              })
                            }
                          />
                        </label>
                        {p.period.anchor && (
                          <>
                            <label className="grid gap-1">
                              {t('偏移期数', 'Period offset')}
                              <input
                                type="number"
                                min={-120}
                                max={120}
                                className={input}
                                key={p.period.anchor}
                                defaultValue={p.period.offset ?? 0}
                                onBlur={(e) => {
                                  const offset = Math.max(
                                    -120,
                                    Math.min(120, Math.trunc(+e.target.value)),
                                  );
                                  e.target.value = String(offset);
                                  updatePeriod({ ...p.period!, offset });
                                }}
                              />
                            </label>
                            <label className="grid min-w-0 flex-[1_1_20rem] gap-1">
                              {t('默认日期公式', 'Default date formula')}
                              <input
                                className={input + ' w-full font-mono'}
                                maxLength={256}
                                placeholder="EOMONTH(ANCHOR, -1)"
                                value={p.period.formula ?? ''}
                                onChange={(e) =>
                                  updatePeriod({
                                    ...p.period!,
                                    formula: e.target.value || undefined,
                                  })
                                }
                              />
                            </label>
                            <div className="grid gap-1">
                              <small>
                                {t(
                                  'ANCHOR 为基准日，先算公式再偏移期间。',
                                  'ANCHOR is the reference date. Period offset applies last.',
                                )}
                              </small>
                              <div className="flex flex-wrap gap-1">
                                {[
                                  [t('前一天', 'Previous day'), 'ADDDAYS(ANCHOR, -1)'],
                                  [t('上月同日', 'Previous month'), 'EDATE(ANCHOR, -1)'],
                                  [t('上月末', 'Prior month end'), 'EOMONTH(ANCHOR, -1)'],
                                  [t('财年初', 'Fiscal start'), 'FYSTART(ANCHOR)'],
                                  [t('财年末', 'Fiscal end'), 'FYEND(ANCHOR)'],
                                ].map(([label, formula]) => (
                                  <button
                                    type="button"
                                    key={formula}
                                    title={formula}
                                    className={button}
                                    onClick={() => updatePeriod({ ...p.period!, formula })}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                              {preview ? (
                                <output>
                                  {preview.start} – {preview.end}
                                </output>
                              ) : (
                                <span role="alert">
                                  {t(
                                    '日期公式或期间超出有效范围，请检查基准日、函数和偏移。',
                                    'Check the reference date, formula and period offset.',
                                  )}
                                </span>
                              )}
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </>
                )}
                {(p.default !== undefined ||
                  (p.kind === 'number' && p.defaultFormula) ||
                  (p.kind === 'dateRange' && p.period?.anchor)) && (
                  <label>
                    <input
                      type="checkbox"
                      checked={!!p.readOnly}
                      disabled={!!p.defaultFrom || !!p.validWhen || predicates.some((k) => !!p[k])}
                      onChange={(e) => updateParam({ ...p, readOnly: e.target.checked })}
                    />
                    {t('固定只读', 'Read only')}
                  </label>
                )}
                {!(p.kind === 'dateRange' && p.period) &&
                  choose(t('控件样式', 'Widget'), c.widget, widgets, (v) => {
                    if (c.widget === 'slider') {
                      delete c.minimum;
                      delete c.maximum;
                      delete c.step;
                    }
                    c.widget = v;
                    if (v === 'lookup')
                      c.lookup = {
                        dataset: source.id,
                        valueField: fields[0][0],
                        labelField: fields[0][0],
                      };
                    else {
                      delete c.lookup;
                      if (
                        p.kind === 'text' &&
                        p.multiple &&
                        !['member', 'department', 'organization'].includes(v)
                      ) {
                        multiple(false);
                        return;
                      }
                    }
                    save();
                  })}
                {choose(
                  t('占用列数', 'Span'),
                  String(c.span),
                  Array.from({ length: panel.columns }, (_, i) => [String(i + 1), String(i + 1)]),
                  (v) => {
                    c.span = Number(v);
                    save();
                  },
                )}
                {field(t('分区标题', 'Section'), c.section, (v) => {
                  c.section = v;
                  save();
                })}
                <label>
                  <input
                    type="checkbox"
                    checked={p.required}
                    onChange={(e) =>
                      apply({
                        parameters: doc.parameters.map((a) =>
                          a === p ? { ...p, required: e.target.checked } : a,
                        ),
                      })
                    }
                  />
                  {t('必填', 'Required')}
                </label>
                {(['hidden', 'disabled'] as const).map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      checked={!!c[k]}
                      onChange={(e) => {
                        c[k] = e.target.checked;
                        save();
                      }}
                    />
                    {k === 'hidden' ? t('初始隐藏', 'Hidden') : t('初始禁用', 'Disabled')}
                  </label>
                ))}
                {[-1, 1].map((n) => (
                  <button
                    key={n}
                    className={button}
                    onClick={() => move(panel.controls.indexOf(c), panel.controls.indexOf(c) + n)}
                  >
                    {n < 0 ? t('前移', 'Earlier') : t('后移', 'Later')}
                  </button>
                ))}
              </div>
              {p.kind === 'number' && !p.readOnly && !p.defaultFrom && (
                <div className="space-y-1 rounded-md border p-2 text-xs">
                  <label className="grid gap-1">
                    {t('默认值公式', 'Default formula')}
                    <input
                      className={input + ' font-mono'}
                      maxLength={512}
                      placeholder="ROUND(MUL(100,0.13),2)"
                      value={displayFormula(p.defaultFormula ?? '')}
                      onChange={(e) =>
                        updateParam({
                          ...p,
                          defaultFormula: saveFormula(e.target.value) || undefined,
                        })
                      }
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-1">
                    {inputSources
                      .filter((x) => x.kind === 'number')
                      .map((x) => (
                        <button
                          type="button"
                          key={x.id}
                          className={button}
                          onClick={() =>
                            updateParam({
                              ...p,
                              defaultFormula: (p.defaultFormula ?? '') + '$' + x.id,
                            })
                          }
                        >
                          {t('插入', 'Insert')} {x.label}
                        </button>
                      ))}
                  </div>
                  <p className="text-slate-600">
                    ADD · SUB · MUL · DIV · MIN · MAX · ROUND · COALESCE · IFGT(a,b,x,y)
                  </p>
                  {p.defaultFormula &&
                    (() => {
                      try {
                        const refs = parseDefault(p.defaultFormula).refs.map(
                          (id) =>
                            inputSources.find((x) => x.kind === 'number' && x.id === id)?.label,
                        );
                        if (!refs.includes(undefined)) return <span>{refs.join(' + ')}</span>;
                      } catch {
                        /* Incomplete expression while typing. */
                      }
                      return (
                        <span role="alert" className="text-red-700">
                          {t(
                            '请检查函数、参数类型及循环引用',
                            'Check functions, input types and circular references',
                          )}
                        </span>
                      );
                    })()}
                </div>
              )}
              {!p.readOnly && (inputSources.length > 0 || dependencies(p).length > 0) && (
                <div className="flex flex-wrap items-start gap-3 rounded-md bg-slate-50 p-2">
                  {!(p.kind === 'number' && p.defaultFormula) &&
                    (defaults.length > 0 || p.defaultFrom) &&
                    choose(
                      p.kind === 'dateRange' && p.period
                        ? t('基准日来源', 'Reference date source')
                        : t('默认值来源', 'Default source'),
                      p.defaultFrom ?? '',
                      [
                        ['', t('使用本控件默认值', 'Use local default')],
                        ...defaults.map((x) => [x.id, x.label] as [string, string]),
                      ],
                      (v) => updateParam({ ...p, defaultFrom: v || undefined }),
                    )}
                  {predicates.map((key) => {
                    const rule = p[key];
                    const label =
                      key === 'visibleWhen'
                        ? t('可见条件', 'Visible when')
                        : key === 'requiredWhen'
                          ? t('必填条件', 'Required when')
                          : key === 'disabledWhen'
                            ? t('禁用条件', 'Disable when')
                            : key === 'clearWhen'
                              ? t('清空条件', 'Clear when')
                              : t('只读条件', 'Read only when');
                    if (key === 'requiredWhen' && p.required && !rule) return null;
                    return (
                      <InputConditions
                        key={key}
                        label={label}
                        rule={rule}
                        sources={inputSources}
                        change={(value) => updateParam({ ...p, [key]: value })}
                      />
                    );
                  })}
                </div>
              )}
              {!p.readOnly && (
                <div className="flex flex-wrap items-end gap-2">
                  <InputConditions
                    label={t('校验通过条件', 'Valid when')}
                    sources={users}
                    rule={p.validWhen}
                    change={(value) =>
                      updateParam({
                        ...p,
                        validWhen: value,
                        validationMessage: value ? p.validationMessage : undefined,
                      })
                    }
                  />
                  {p.validWhen && (
                    <label className="grid gap-1 text-xs">
                      {t('校验提示', 'Validation message')}
                      <input
                        className={input}
                        maxLength={160}
                        value={p.validationMessage ?? ''}
                        onChange={(e) =>
                          updateParam({ ...p, validationMessage: e.target.value || undefined })
                        }
                      />
                    </label>
                  )}
                </div>
              )}
              {p.kind === 'text' &&
                ['chips', 'toggle', 'search'].includes(c.widget) &&
                field(
                  t('候选值（逗号分隔）', 'Choices (comma separated)'),
                  c.choices?.map((o) => o.value).join(','),
                  (v) => {
                    c.choices = v.split(/[,，]/).map((value) => ({ label: value, value }));
                    save();
                  },
                )}
              {p.kind === 'text' && ['member', 'department', 'organization'].includes(c.widget) && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!p.multiple}
                    onChange={(e) => multiple(e.target.checked)}
                  />
                  {t('允许多选', 'Multiple selection')}
                </label>
              )}
              {c.lookup && p.kind === 'text' && (
                <div className={row}>
                  {choose(t('候选数据源', 'Options source'), c.lookup.dataset, dsOptions, (v) => {
                    const first = doc.datasets.find((d) => d.id === v)!.fields[0].id;
                    c.lookup = { dataset: v, valueField: first, labelField: first };
                    save();
                  })}
                  {choose(t('选项键', 'Option key'), c.lookup.valueField, fields, (v) => {
                    c.lookup!.valueField = v;
                    save();
                  })}
                  {choose(t('选项标签', 'Option label'), c.lookup.labelField, fields, (v) => {
                    c.lookup!.labelField = v;
                    save();
                  })}
                  {choose(
                    t('树形父键', 'Tree parent'),
                    c.lookup.parentField ?? '',
                    [['', t('平铺', 'Flat')], ...fields],
                    (v) => {
                      c.lookup!.parentField = v || undefined;
                      save();
                    },
                  )}
                  {choose(
                    t('级联上级', 'Depends on'),
                    c.lookup.dependsOn ?? '',
                    [
                      ['', t('无', 'None')],
                      ...users
                        .filter((a) => a.id !== p.id && (a.kind === 'text' || a.kind === 'select'))
                        .map((a) => [a.id, a.label] as [string, string]),
                    ],
                    (v) => {
                      c.lookup!.dependsOn = v || undefined;
                      c.lookup!.filterField = v ? fields[0][0] : undefined;
                      save();
                    },
                  )}
                  {c.lookup.dependsOn &&
                    choose(
                      t('上级匹配字段', 'Parent filter'),
                      c.lookup.filterField!,
                      fields,
                      (v) => {
                        c.lookup!.filterField = v;
                        save();
                      },
                    )}
                  <label>
                    <input
                      type="checkbox"
                      checked={!!p.multiple}
                      onChange={(e) => multiple(e.target.checked)}
                    />
                    {t('允许多选', 'Multiple selection')}
                  </label>
                </div>
              )}
              {c.widget === 'slider' && (
                <div className={row}>
                  {(['minimum', 'maximum', 'step'] as const).map((k, i) => (
                    <div key={k}>
                      {field(
                        [t('下限', 'Minimum'), t('上限', 'Maximum'), t('步长', 'Step')][i],
                        c[k] ?? ['0', '100', '1'][i],
                        (v) => {
                          c[k] = v;
                          save();
                        },
                      )}
                    </div>
                  ))}
                </div>
              )}
              <details open>
                <summary>{t('同步筛选 · 按数据集', 'Sync filters by dataset')}</summary>
                {doc.datasets.map((ds, i) => {
                  const found = ds.filters.find(
                    (f) => f.value.kind === 'param' && f.value.param === p.id,
                  );
                  const bind = (id: string, op: Filter['operator']) => {
                    const filters = ds.filters.filter((f) => f !== found);
                    if (id)
                      filters.push({
                        field: id,
                        operator: op,
                        value: { kind: 'param', param: p.id },
                        missing: 'omit',
                      });
                    apply({
                      datasets: doc.datasets.map((d) => (d === ds ? { ...ds, filters } : d)),
                    });
                  };
                  return (
                    <div key={ds.id} className={row}>
                      {choose(
                        t('数据集', 'Dataset') + ' ' + (i + 1),
                        found?.field ?? '',
                        [
                          ['', t('不联动', 'Unbound')],
                          ...ds.fields.map((f) => [f.id, f.label] as [string, string]),
                        ],
                        (v) =>
                          bind(
                            v,
                            p.kind === 'text' && p.multiple
                              ? 'in'
                              : p.kind === 'dateRange'
                                ? 'between'
                                : 'eq',
                          ),
                      )}
                      {found &&
                        !(p.kind === 'text' && p.multiple) &&
                        p.kind !== 'dateRange' &&
                        choose(
                          t('筛选方式', 'Operator'),
                          found.operator,
                          [
                            ['eq', '='],
                            ['ne', '≠'],
                            ['gt', '>'],
                            ['ge', '≥'],
                            ['lt', '<'],
                            ['le', '≤'],
                          ],
                          (v) => bind(found.field, v),
                        )}
                    </div>
                  );
                })}
              </details>
              <div className={row}>
                {choose(
                  t('发布的仪表盘', 'Published dashboard'),
                  dash?.pid ?? '',
                  [['', t('不联动', 'Unbound')], ...dashboards],
                  (v) => {
                    if (v)
                      panel.dashboard = {
                        pid: v,
                        field: 'region',
                        group: 'default',
                        parameter: p.id,
                      };
                    else delete panel.dashboard;
                    save();
                  },
                )}
                {error && t('无法加载仪表盘', 'Cannot load dashboards')}
                {dash && (
                  <>
                    {field(t('联动组', 'Group'), dash.group, (v) => {
                      dash.group = v;
                      save();
                    })}
                    {field(t('联动字段', 'Link field'), dash.field, (v) => {
                      dash.field = v;
                      save();
                    })}
                    {choose(t('双向参数', 'Linked input'), dash.parameter, params, (v) => {
                      dash.parameter = v;
                      save();
                    })}
                  </>
                )}
              </div>
              <EventFlow
                panel={panel}
                parameters={users}
                sources={[...sources(), ...chartSources]}
                focus={focusRule}
              />
              {panel.rules.map((r, i) => {
                const events: [PanelRule['event'], string][] = [
                  ['change', t('参数改变', 'Change')],
                  ['click', t('操作按钮', 'Button')],
                  ['pick', t('点击单元格或组件', 'Pick')],
                  ['brush', t('图表框选数量', 'Brush count')],
                  ['drill', t('图表下钻', 'Chart drill')],
                  ['load', t('面板初始化', 'Load')],
                  ['dashboard', t('仪表盘筛选', 'Dashboard')],
                ];
                return (
                  <section
                    tabIndex={-1}
                    ref={(el) => {
                      if (el) cards.current.set(i, el);
                      else cards.current.delete(i);
                    }}
                    data-testid="panel-rule"
                    className="space-y-2 rounded-lg border-l-4 border-blue-300 bg-slate-50 p-2"
                    key={i}
                  >
                    <div className={row}>
                      <b>#{i + 1}</b>
                      {field(t('规则名称', 'Rule name'), r.title, (v) => {
                        r.title = v.slice(0, 64) || undefined;
                        save();
                      })}
                      <label className="text-xs">
                        <input
                          type="checkbox"
                          checked={r.enabled !== false}
                          onChange={(e) => {
                            r.enabled = e.target.checked;
                            save();
                          }}
                        />{' '}
                        {t('启用规则', 'Enable rule')}
                      </label>
                      <label className="text-xs">
                        <input
                          type="checkbox"
                          checked={!!r.stopOnMatch}
                          onChange={(e) => {
                            r.stopOnMatch = e.target.checked;
                            save();
                          }}
                        />{' '}
                        {t('命中后停止后续匹配', 'Stop matching this event')}
                      </label>
                      {[-1, 1].map((n) => (
                        <button
                          type="button"
                          key={n}
                          className={button}
                          disabled={!panel.rules[i + n]}
                          onClick={() => {
                            panel.rules.splice(i, 1);
                            panel.rules.splice(i + n, 0, r);
                            save();
                            requestAnimationFrame(() => focusRule(i + n));
                          }}
                        >
                          {n < 0 ? t('上移规则', 'Move rule up') : t('下移规则', 'Move rule down')}
                        </button>
                      ))}
                      <button
                        type="button"
                        className={button}
                        disabled={panel.rules.length >= 64}
                        onClick={() => {
                          panel.rules.splice(i + 1, 0, { ...structuredClone(r), enabled: false });
                          save();
                        }}
                      >
                        {t('复制规则', 'Duplicate rule')}
                      </button>
                    </div>
                    <div className={row}>
                      {choose(t('事件', 'Event'), r.event, events, (v) => {
                        r.event = v;
                        delete r.source;
                        delete r.label;
                        if (v === 'change') r.source = first;
                        if (v === 'pick') r.source = [...sources(), ...chartSources][0]?.[0];
                        if (v === 'brush' || v === 'drill') r.source = chartSources[0]?.[0];
                        if (v === 'click') r.label = t('查询', 'Query');
                        save();
                      })}
                      {r.event === 'click' &&
                        field(
                          t('按钮标题', 'Button label'),
                          r.label,
                          (v) => {
                            r.label = v;
                            save();
                          },
                          'PANEL_LABEL',
                        )}
                      {['change', 'pick', 'brush', 'drill'].includes(r.event) &&
                        choose(
                          t('来源', 'Source'),
                          r.source ?? '',
                          [
                            ['', t('请选择', 'Choose')],
                            ...(r.event === 'pick'
                              ? [...sources(), ...chartSources]
                              : r.event === 'change'
                                ? params
                                : chartSources),
                          ],
                          (v) => {
                            if (v) r.source = v;
                            else delete r.source;
                            save();
                          },
                          'PANEL_SOURCE',
                        )}
                      <button
                        className={button}
                        onClick={() => {
                          panel.rules.splice(i, 1);
                          save();
                        }}
                      >
                        {t('删除规则', 'Delete rule')}
                      </button>
                    </div>
                    <div className={row}>
                      {choose(
                        t('匹配', 'Match'),
                        r.match ?? 'all',
                        [
                          ['all', t('全部', 'All')],
                          ['any', t('任一', 'Any')],
                        ],
                        (v) => {
                          r.match = v;
                          save();
                        },
                      )}
                      <button
                        className={button}
                        disabled={r.conditions.length >= 8}
                        onClick={() => {
                          r.conditions.push({
                            left: { fromKind: 'event' },
                            op: 'eq',
                            right: { fromKind: 'literal', text: '' },
                          });
                          save();
                        }}
                      >
                        {t('添加条件', 'Add condition')}
                      </button>
                    </div>
                    {r.conditions.map((x, j) => (
                      <div key={j} className={row}>
                        {expression(x.left, 'conditions/' + j + '/left')}
                        {choose(
                          t('比较', 'Compare'),
                          x.op,
                          [
                            ['eq', '='],
                            ['ne', '≠'],
                            ['gt', '>'],
                            ['ge', '≥'],
                            ['lt', '<'],
                            ['le', '≤'],
                            ['contains', t('包含', 'Contains')],
                            ['empty', t('为空', 'Empty')],
                            ['filled', t('有值', 'Filled')],
                          ],
                          (v) => {
                            x.op = v;
                            save();
                          },
                        )}
                        {!['empty', 'filled'].includes(x.op) &&
                          expression(x.right, 'conditions/' + j + '/right')}
                        <button
                          aria-label={t('删除条件', 'Remove condition')}
                          className={button}
                          onClick={() => {
                            r.conditions.splice(j, 1);
                            save();
                          }}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    {r.actions.map((a, j) => (
                      <div
                        data-rule-field={'actions/' + j}
                        key={j}
                        className={row + ' border-t pt-2'}
                      >
                        {choose(
                          t('动作', 'Action'),
                          a.kind,
                          [
                            ['refresh', t('运行并封存', 'Run and seal')],
                            ['set', t('赋值', 'Set')],
                            ['clear', t('清空', 'Clear')],
                            ['reset', t('还原默认值', 'Reset')],
                            ['hide', t('隐藏', 'Hide')],
                            ['show', t('显示', 'Show')],
                            ['enable', t('启用', 'Enable')],
                            ['disable', t('禁用', 'Disable')],
                          ],
                          (v) => {
                            r.actions[j] = action(v);
                            save();
                          },
                        )}
                        {a.kind !== 'refresh' &&
                          choose(
                            t('目标参数', 'Target'),
                            a.parameter ?? '',
                            params,
                            (v) => {
                              a.parameter = v;
                              save();
                            },
                            'PANEL_TARGET',
                          )}
                        {a.value && expression(a.value, 'actions/' + j + '/value')}
                        <button
                          type="button"
                          className={button}
                          disabled={r.actions.length >= 16}
                          onClick={() => {
                            r.actions.splice(j + 1, 0, structuredClone(a));
                            save();
                          }}
                        >
                          {t('复制动作', 'Duplicate action')}
                        </button>
                        {j + 1 < r.actions.length && (
                          <button
                            type="button"
                            className={button}
                            aria-label={t('推迟执行', 'Move down')}
                            onClick={() => {
                              r.actions.splice(j, 1);
                              r.actions.splice(j + 1, 0, a);
                              save();
                            }}
                          >
                            ↓
                          </button>
                        )}
                        {j > 0 && (
                          <button
                            className={button}
                            aria-label={t('提前执行', 'Move up')}
                            onClick={() => {
                              r.actions.splice(j, 1);
                              r.actions.splice(j - 1, 0, a);
                              save();
                            }}
                          >
                            ↑
                          </button>
                        )}
                        {r.actions.length > 1 && (
                          <button
                            className={button}
                            aria-label={t('移除动作', 'Remove action')}
                            onClick={() => {
                              r.actions.splice(j, 1);
                              save();
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      className={button}
                      disabled={r.actions.length >= 16}
                      onClick={() => {
                        r.actions.push(action('refresh'));
                        save();
                      }}
                    >
                      {t('添加动作', 'Add action')}
                    </button>
                  </section>
                );
              })}
              <button
                className={button}
                disabled={panel.rules.length >= 64}
                onClick={() => {
                  panel.rules.push({
                    event: 'change',
                    source: p.id,
                    conditions: [],
                    actions: [action('refresh')],
                  });
                  save();
                }}
              >
                {t('添加规则', 'Add rule')}
              </button>
            </>
          )}
        </>
      )}
    </details>
  );
}
