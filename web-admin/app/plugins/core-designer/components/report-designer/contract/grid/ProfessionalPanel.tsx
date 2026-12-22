import { useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  CornerDownRight,
  LayoutTemplate,
  Printer,
  Route,
  SquareFunction,
} from 'lucide-react';
import type { BandItem, Cell, CellGridReport } from '../report';
import { address, Coordinates, type Point } from './coordinates';
import { type Edit, setRowPagination } from './commands';
import { buttonClass, inputClass, useLabel } from './GridSetup';
import { functions, parseFormula } from './language';
import {
  buildBlueprint,
  candidates,
  lineage,
  link,
  validBlueprint,
  type Blueprint,
  type Side,
} from './professional';

type Context = { doc: CellGridReport; idx: Coordinates; p: Point; run: (edit: Edit) => boolean };
type Props = Context & {
  choose: (p: Point) => void;
  pick?: Side;
  setPick: (s?: Side) => void;
  editing: boolean;
  value: string;
  insert: (text: string, back?: number) => void;
  lock: () => void;
};
const primary =
  'rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-40';
function Templates({
  doc,
  run,
  choose,
}: {
  doc: CellGridReport;
  run: Props['run'];
  choose: (p: Point) => void;
}) {
  const t = useLabel();
  const source = doc.datasets.find((d) => d.id === doc.layout.dataset)!;
  const numeric = source.fields.filter((f) => ['integer', 'decimal'].includes(f.type));
  const fields = source.fields;
  const def = numeric.at(-1)?.id ?? '';
  const dims = fields.filter((f) => f.id !== def);
  const [b, set] = useState<Blueprint>({
    kind: 'matrix',
    rows: [dims[0]?.id ?? ''],
    columns: [dims[1]?.id ?? ''],
    amount: def,
    target: numeric.find((f) => f.id !== def)?.id ?? '',
    op: 'sum',
  });
  const update = (patch: Partial<Blueprint>) => set({ ...b, ...patch });
  const templates = [
    [
      'matrix',
      t('销售交叉表', 'Sales matrix'),
      t('多级行列 · 交点与总计', 'Nested axes and totals'),
    ],
    ['ledger', t('分组台账', 'Grouped ledger'), t('逐级展开 · 汇总行', 'Grouped rows and summary')],
    [
      'variance',
      t('预算执行表', 'Budget tracking'),
      t('实际 · 预算 · 差额 · 达成率', 'Actual, budget, gap and attainment'),
    ],
  ] as const;
  const options = (list: typeof fields) => (
    <>
      <option value="">{t('选择字段', 'Select field')}</option>
      {list.map((f) => (
        <option key={f.id} value={f.id}>
          {f.label}
        </option>
      ))}
    </>
  );
  function axis(key: 'rows' | 'columns') {
    const label = key === 'rows' ? t('行维度', 'Row dimension') : t('列维度', 'Column dimension');
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-1 font-semibold">
          {key === 'rows' ? <ArrowDown size={15} /> : <ArrowRight size={15} />}
          {label}
        </div>
        {b[key].map((v, i) => (
          <div key={i} className="flex items-center gap-1">
            <span className="text-slate-500">{i + 1}</span>
            <select
              className={inputClass + ' min-w-0 flex-1'}
              aria-label={label + (i + 1)}
              value={v}
              onChange={(e) =>
                update({ [key]: b[key].map((f, j) => (j === i ? e.target.value : f)) })
              }
            >
              {options(fields)}
            </select>
            {b[key].length > 1 && (
              <button
                aria-label={t('移除', 'Remove ') + label + (i + 1)}
                className={buttonClass}
                onClick={() => update({ [key]: b[key].filter((_, j) => j !== i) })}
              >
                ×
              </button>
            )}
          </div>
        ))}
        {b[key].length < 3 && (
          <button className="text-blue-700" onClick={() => update({ [key]: [...b[key], ''] })}>
            + {label}
          </button>
        )}
      </div>
    );
  }
  const valid = validBlueprint(doc, b);
  return (
    <div data-testid="grid-templates" className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-3">
        {templates.map(([kind, label, desc]) => (
          <button
            key={kind}
            aria-pressed={b.kind === kind}
            className={
              'rounded-lg border p-3 text-left ' +
              (b.kind === kind ? 'border-blue-500 bg-blue-50 text-blue-950' : 'bg-white')
            }
            onClick={() => update({ kind })}
          >
            <strong>{label}</strong>
            <span className="mt-1 block text-xs text-slate-600">{desc}</span>
          </button>
        ))}
      </div>
      <div className="grid gap-5 sm:grid-cols-3">
        {axis('rows')}
        {b.kind === 'matrix' && axis('columns')}
        <div className="grid content-start gap-2">
          <label className="grid gap-1">
            {t('实际值字段', 'Actual field')}
            <select
              className={inputClass}
              value={b.amount}
              onChange={(e) => update({ amount: e.target.value })}
            >
              {options(numeric)}
            </select>
          </label>
          {b.kind === 'variance' ? (
            <label className="grid gap-1">
              {t('预算值字段', 'Budget field')}
              <select
                className={inputClass}
                value={b.target}
                onChange={(e) => update({ target: e.target.value })}
              >
                {options(numeric)}
              </select>
            </label>
          ) : (
            <label className="grid gap-1">
              {t('汇总口径', 'Aggregation method')}
              <select
                className={inputClass}
                value={b.op}
                onChange={(e) => update({ op: e.target.value as Blueprint['op'] })}
              >
                {Object.entries({
                  sum: t('求和', 'Sum'),
                  avg: t('平均', 'Average'),
                  max: t('最大', 'Maximum'),
                  min: t('最小', 'Minimum'),
                  count: t('计数', 'Count'),
                }).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <button
          className={primary}
          disabled={!valid}
          onClick={() => {
            let point = presetOrigin;
            if (
              run((d) => {
                point = buildBlueprint(d, b, t);
              })
            )
              choose(point);
          }}
        >
          {t('应用到画布', 'Apply to canvas')}
        </button>
        <p className={valid ? 'text-slate-600' : 'text-amber-800'}>
          {valid
            ? t(
                '替换当前表格布局，保留数据源。可以撤销。',
                'Replaces the grid and retains sources. Undo is available.',
              )
            : t(
                '请选择不同的字段，金额和预算须使用数值列。',
                'Choose distinct fields and numeric amounts.',
              )}
        </p>
      </div>
    </div>
  );
}
const presetOrigin = { r: 0, c: 0 };
function PrintBands({ doc, p, run }: Context) {
  const t = useLabel();
  type Mode = 'first' | 'last' | 'odd' | 'even' | 'default';
  const [mode, choose] = useState<Record<'header' | 'footer', Mode>>({
    header: 'default',
    footer: 'default',
  });
  const tokens = {
    title: t('报表标题', 'Report title'),
    runDate: t('运行日期', 'Run date'),
    pageNumber: t('页码', 'Page number'),
    pageCount: t('总页数', 'Page count'),
  };
  const positions = {
    left: t('靠左', 'Left'),
    center: t('居中', 'Center'),
    right: t('靠右', 'Right'),
  };
  return (
    <div data-testid="print-bands" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          className={buttonClass}
          disabled={p.r + 1 >= doc.layout.rows.length}
          onClick={() =>
            run((d) => {
              d.layout.repeatHeaderRows = p.r + 1;
              d.layout.freeze.rows = p.r + 1;
            })
          }
        >
          {t('重复表头至第 ', 'Repeat through row ')}
          {p.r + 1}
          {t(' 行', '')}
        </button>
        <button
          className={buttonClass}
          onClick={() =>
            run((d) => {
              d.layout.repeatHeaderRows = 0;
              d.layout.freeze.rows = 0;
            })
          }
        >
          {t('取消重复表头', 'Clear repeated rows')}
        </button>
        {(['breakAfter', 'keepWithNext'] as const).map((mode) => {
          const active = !!doc.layout.rows[p.r][mode];
          return (
            <button
              key={mode}
              type="button"
              className={buttonClass + ' aria-pressed:bg-blue-100'}
              aria-pressed={active}
              disabled={
                !active && (p.r < doc.layout.repeatHeaderRows || p.r === doc.layout.rows.length - 1)
              }
              onClick={() => run(setRowPagination(p.r, mode, !active))}
            >
              {mode === 'keepWithNext'
                ? t('与下一行同页', 'Keep with next row')
                : active
                  ? t('移除分页符', 'Remove page break')
                  : t('行后分页', 'Break after row')}
            </button>
          );
        })}
        <span>
          {t('重复行数', 'Repeated rows')} {doc.layout.repeatHeaderRows} · {t('分页位置', 'Breaks')}{' '}
          {doc.layout.rows.flatMap((r, i) => (r.breakAfter ? [i + 1] : [])).join(', ') || '—'}
        </span>
      </div>
      {(['header', 'footer'] as const).map((side) => {
        const base = doc.bands[side],
          active = base ? mode[side] : 'default',
          title = side === 'header' ? t('页眉', 'Header') : t('页脚', 'Footer');
        const band =
          base && active !== 'default'
            ? { ...base, items: base.variants?.[active] ?? base.items }
            : base;
        const set = (items: BandItem[]) =>
          run((d) => {
            if (active !== 'default') {
              const current = d.bands[side]!;
              current.variants = { ...current.variants, [active]: items };
            } else if (items.length)
              d.bands[side] = { ...base, heightMm: base?.heightMm ?? 10, items };
            else delete d.bands[side];
          });
        return (
          <div
            className="flex flex-wrap items-center gap-2 rounded-md border bg-white p-2"
            key={side}
          >
            <strong>{title}</strong>
            {base && (
              <select
                aria-label={title + t('适用页', ' page rule')}
                value={active}
                className={inputClass}
                onChange={(e) => choose({ ...mode, [side]: e.target.value as Mode })}
              >
                <option value="default">{t('默认', 'Default')}</option>
                <option value="first">{t('首页', 'First')}</option>
                <option value="last">{t('末页', 'Last')}</option>
                <option value="odd">{t('奇数页', 'Odd')}</option>
                <option value="even">{t('偶数页', 'Even')}</option>
              </select>
            )}
            {base && active !== 'default' && (
              <>
                <button type="button" className={buttonClass} onClick={() => set([])}>
                  {t('此类页留空', 'Blank on these pages')}
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={!base.variants?.[active]}
                  onClick={() =>
                    run((d) => {
                      delete d.bands[side]!.variants![active];
                    })
                  }
                >
                  {t('恢复继承', 'Inherit')}
                </button>
                <span>{t('优先级为首页、末页、奇偶、默认', 'First, last, parity, default')}</span>
              </>
            )}
            {band && (
              <label>
                mm{' '}
                <input
                  className={inputClass + ' w-16'}
                  aria-label={title + t('高度', ' height')}
                  type="number"
                  min={1}
                  max={80}
                  value={band.heightMm}
                  onChange={(e) => {
                    const v = e.target.valueAsNumber;
                    if (v >= 1 && v <= 80)
                      run((d) => {
                        d.bands[side]!.heightMm = v;
                      });
                  }}
                />
              </label>
            )}
            {band?.items.map((item, i) => {
              const update = (next: BandItem) =>
                set(band.items.map((f, j) => (i === j ? next : f)));
              const name = title + (i + 1);
              return (
                <div key={i} className="flex flex-wrap items-center gap-1 rounded bg-slate-50 p-1">
                  <select
                    className={inputClass}
                    aria-label={name + t('内容', ' content')}
                    value={item.kind === 'token' ? item.token : item.kind}
                    onChange={(e) =>
                      update(
                        e.target.value === 'text'
                          ? { kind: 'text', text: doc.title.slice(0, 128), align: item.align }
                          : {
                              kind: 'token',
                              token: e.target.value as keyof typeof tokens,
                              align: item.align,
                            },
                      )
                    }
                  >
                    {Object.entries(tokens).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                    <option value="text">{t('自定义文本', 'Custom text')}</option>
                    {item.kind === 'image' && (
                      <option disabled value="image">
                        {t('图片', 'Image')}
                      </option>
                    )}
                  </select>
                  {item.kind === 'text' && (
                    <input
                      aria-label={name + t('文本', ' text')}
                      className={inputClass}
                      value={item.text}
                      maxLength={128}
                      onChange={(e) => update({ ...item, text: e.target.value })}
                    />
                  )}
                  <select
                    className={inputClass}
                    aria-label={name + t('对齐', ' alignment')}
                    value={item.align}
                    onChange={(e) =>
                      update({ ...item, align: e.target.value as BandItem['align'] })
                    }
                  >
                    {Object.entries(positions).map(([k, v]) => (
                      <option
                        key={k}
                        value={k}
                        disabled={k !== item.align && band.items.some((f) => f.align === k)}
                      >
                        {v}
                      </option>
                    ))}
                  </select>
                  <button
                    aria-label={t('删除', 'Delete ') + name}
                    disabled={
                      active === 'default' &&
                      band.items.length === 1 &&
                      !!Object.keys(base?.variants ?? {}).length
                    }
                    onClick={() => set(band.items.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </div>
              );
            })}
            {(['left', 'center', 'right'] as const).map(
              (align) =>
                !band?.items.some((f) => f.align === align) && (
                  <button
                    key={align}
                    className="rounded border border-dashed px-2 py-1 text-blue-700"
                    onClick={() =>
                      set([
                        ...(band?.items ?? []),
                        { kind: 'token', token: side === 'header' ? 'title' : 'pageNumber', align },
                      ])
                    }
                  >
                    + {title} · {positions[align]}
                  </button>
                ),
            )}
          </div>
        );
      })}
    </div>
  );
}
function Parents({ doc, idx, p, choose, pick, setPick, run }: Props) {
  const t = useLabel(),
    cell = idx.get(p),
    grid = doc.layout;
  if (!cell)
    return (
      <p>{t('选择已填充的单元格查看扩展路径。', 'Select a populated cell to trace expansion.')}</p>
    );
  function name(c: Cell) {
    const n = c.content;
    return (
      address(idx.point(c.id)) +
      (n.kind === 'dimension'
        ? ' · ' +
          doc.datasets.find((d) => d.id === grid.dataset)?.fields.find((f) => f.id === n.field)
            ?.label
        : '')
    );
  }
  return (
    <div className="space-y-2" data-testid="parent-graph">
      {(['left', 'top'] as const).map((side) => {
        const choices = candidates(grid, idx, p, side),
          path = lineage(grid, idx, cell, side),
          left = side === 'left';
        return (
          <div className="flex flex-wrap items-center gap-2" key={side}>
            <button
              aria-pressed={pick === side}
              className={pick === side ? primary : buttonClass}
              disabled={!choices.length}
              onClick={() => setPick(pick === side ? undefined : side)}
            >
              {left
                ? t('点选左侧父格', 'Pick row parent')
                : t('点选上方父格', 'Pick column parent')}
            </button>
            <button
              className="text-blue-700"
              onClick={() => {
                setPick();
                run((d) => link(d.layout, p, side, { mode: 'auto' }));
              }}
            >
              {t('自动', 'Auto')}
            </button>
            <button
              className="text-slate-600"
              onClick={() => {
                setPick();
                run((d) => link(d.layout, p, side, { mode: 'none' }));
              }}
            >
              {t('断开', 'Detach')}
            </button>
            <span className="border-l pl-2 text-slate-500">
              {cell.scope[side].mode === 'auto'
                ? t('就近继承', 'Nearest')
                : cell.scope[side].mode === 'none'
                  ? t('独立', 'Independent')
                  : t('指定', 'Pinned')}
            </span>
            {path.map((c) => (
              <button
                key={c.id}
                className={
                  left
                    ? 'rounded bg-teal-100 px-2 py-1 text-teal-900'
                    : 'rounded bg-violet-100 px-2 py-1 text-violet-900'
                }
                onClick={() => {
                  setPick();
                  choose(idx.point(c.id));
                }}
              >
                {name(c)}
              </button>
            ))}
            <CornerDownRight size={15} />
            <strong>{address(p)}</strong>
          </div>
        );
      })}
      {pick && (
        <p>
          {t(
            '点击网格中高亮的候选格，或再次点击点选按钮取消。',
            'Click a highlighted cell or toggle the picker to cancel.',
          )}
        </p>
      )}
    </div>
  );
}
function FormulaHelp({ idx, p, value, insert, lock }: Props) {
  const t = useLabel();
  const hints: Record<string, string> = {
    IF: t('条件, 成立值, 否则值', 'test, true, false'),
    ROUND: t('数值, 小数位', 'value, scale'),
    ABS: t('数值', 'value'),
  };
  let status = t(
    '选择函数，再点击单元格插入引用。',
    'Choose a function and click cells to insert references.',
  );
  if (value.startsWith('=')) {
    try {
      const parsed = parseFormula(value, idx);
      status = parsed.references.some((r) => r.id === idx.get(p)?.id)
        ? t('请避免引用当前格', 'Avoid self reference')
        : t('语法通过 · 引用 ', 'Parsed · References ') +
          parsed.references.map((r) => idx.label(r.id)).join(', ');
    } catch {
      status = t(
        '公式未完成，请检查括号、参数和引用。',
        'Check parentheses, arguments and references.',
      );
    }
  }
  return (
    <div className="space-y-2" data-testid="formula-help">
      <div className="flex flex-wrap gap-2">
        {functions.map((fn) => (
          <button
            key={fn}
            className="rounded border bg-white px-2 py-1 text-left hover:border-blue-500"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insert(fn + '()', 1)}
          >
            <b className="font-mono text-blue-800">{fn}</b>{' '}
            <span className="text-xs text-slate-500">
              {hints[fn] ?? t('单格或区域', 'Cell or range')}
            </span>
          </button>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <button className={buttonClass} onMouseDown={(e) => e.preventDefault()} onClick={lock}>
          {t('切换绝对引用', 'Cycle reference')} · F4
        </button>
        <span>{t('Shift + 点击选取区域', 'Shift + click to extend a range')}</span>
        <span className="font-mono">A1 → $A$1 → A$1 → $A1</span>
        <span aria-live="polite">{status}</span>
      </div>
    </div>
  );
}
export function ProfessionalPanel(props: Props) {
  const t = useLabel();
  const [tab, open] = useState('');
  const tabs = [
    ['templates', t('业务模板', 'Business templates'), LayoutTemplate],
    ['parents', t('扩展路径', 'Expansion paths'), Route],
    ['formula', t('公式助手', 'Formula assistant'), SquareFunction],
    ['print', t('打印排版', 'Print layout'), Printer],
  ] as const;
  return (
    <div className="border-b text-sm" data-testid="professional">
      <div className="flex flex-wrap gap-2 px-3 py-2">
        {tabs.map(([key, label, Icon]) => (
          <button
            key={key}
            data-report-tool={key}
            aria-expanded={tab === key}
            disabled={props.editing && key !== 'formula'}
            className={
              'flex items-center gap-2 rounded-md px-3 py-1.5 disabled:opacity-40 ' +
              (tab === key
                ? 'bg-blue-700 text-white'
                : 'bg-slate-100 text-slate-800 hover:bg-blue-50')
            }
            onClick={() => {
              props.setPick();
              open(tab === key ? '' : key);
            }}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </div>
      {tab && (
        <fieldset
          className="border-t bg-slate-50 p-3"
          disabled={props.editing && tab !== 'formula'}
        >
          {tab === 'templates' && (
            <Templates
              {...props}
              key={props.doc.layout.dataset}
              choose={(point) => {
                props.choose(point);
                open('parents');
              }}
            />
          )}
          {tab === 'parents' && <Parents {...props} />}
          {tab === 'formula' && <FormulaHelp {...props} />}
          {tab === 'print' && <PrintBands {...props} />}
        </fieldset>
      )}
    </div>
  );
}
