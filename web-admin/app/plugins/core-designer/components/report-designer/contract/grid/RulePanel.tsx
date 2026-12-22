import { useState } from 'react';
import type { Cell, CellRule, Style } from '../report';
import { address, type Coordinates } from './coordinates';
import { parseFormula, formulaText } from './language';
import { buttonClass as button, inputClass as input, useLabel } from './GridSetup';

const decimal = (s: string) => s.length <= 48 && /^-?(0|[1-9][0-9]*)([.][0-9]+)?$/.test(s);
type Change = (fn: (rule: CellRule) => void) => void;
function Condition({ rule, idx, change }: { rule: CellRule; idx: Coordinates; change: Change }) {
  const t = useLabel();
  const [invalid, set] = useState(false);
  return (
    <label className="grid gap-1">
      {t('条件公式', 'Condition formula')}
      <input
        className={input}
        defaultValue={formulaText(rule.expr!, idx)}
        placeholder="=B2>A2"
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={(e) => {
          try {
            const expr = parseFormula(e.target.value, idx, true).expr;
            change((r) => {
              r.expr = expr;
            });
            set(false);
          } catch {
            set(true);
          }
        }}
      />
      {invalid && (
        <span role="alert" className="text-red-600">
          {t(
            '公式未应用，请输入有效比较式，如 =B2>A2',
            'Not applied. Enter a comparison such as =B2>A2.',
          )}
        </span>
      )}
    </label>
  );
}
function Domain({ rule, change }: { rule: CellRule; change: Change }) {
  const t = useLabel();
  const [lo, min] = useState(rule.minimum ?? '0'),
    [hi, max] = useState(rule.maximum ?? '100');
  const valid = decimal(lo) && decimal(hi) && Number(lo) < Number(hi);
  return (
    <div className="grid gap-1">
      <label>
        <input
          type="checkbox"
          checked={rule.minimum !== undefined}
          onChange={(e) =>
            change((r) => {
              if (e.target.checked) {
                r.minimum = '0';
                r.maximum = '100';
                min('0');
                max('100');
              } else {
                delete r.minimum;
                delete r.maximum;
              }
            })
          }
        />{' '}
        {t('固定数值范围', 'Fixed domain')}
      </label>
      {rule.minimum !== undefined ? (
        <>
          <div className="grid grid-cols-2 gap-1">
            <input
              className={input}
              aria-label={t('最小值', 'Minimum')}
              value={lo}
              onChange={(e) => min(e.target.value)}
            />
            <input
              className={input}
              aria-label={t('最大值', 'Maximum')}
              value={hi}
              onChange={(e) => max(e.target.value)}
            />
          </div>
          <button
            type="button"
            disabled={!valid}
            className={button}
            onClick={() =>
              change((r) => {
                r.minimum = lo;
                r.maximum = hi;
              })
            }
          >
            {valid
              ? t('应用范围', 'Apply domain')
              : t('最小值须小于最大值', 'Minimum must be smaller')}
          </button>
        </>
      ) : (
        <small>{t('按该格全部展开值自动计算', 'Auto range across instances')}</small>
      )}
    </div>
  );
}
export function RulePanel({
  cell,
  styles,
  idx,
  update,
}: {
  cell: Cell;
  styles: Style[];
  idx: Coordinates;
  update: (fn: (c: Cell) => void) => void;
}) {
  const [active, activate] = useState(0);
  const t = useLabel(),
    rules = cell.rules ?? [];
  return (
    <details data-testid="rule-panel" className="grid gap-2 rounded-md border p-2">
      <summary className="cursor-pointer font-medium">
        {t('条件格式', 'Conditional formatting')} · {rules.length}
      </summary>
      <p className="my-2 text-xs text-slate-500">
        {t(
          '从上到下执行，同一属性优先使用首个命中值。',
          'Top to bottom. First match per property wins.',
        )}
      </p>
      {rules.map((rule, i) => {
        const change: Change = (fn) => update((c) => fn(c.rules![i]));
        const move = (to: number) =>
          update((c) => {
            const a = c.rules!;
            [a[i], a[to]] = [a[to], a[i]];
          });
        const base = styles.find((s) => s.id === rule.style);
        const colors = {
          low: rule.low ?? (rule.visual === 'scale' ? '#fce0dc' : '#dc524a'),
          mid: rule.mid ?? (rule.visual === 'icons' ? '#cc8500' : '#ffe8a3'),
          high: rule.high ?? (rule.visual === 'scale' ? '#ccf3e5' : '#149479'),
        };
        const open = Math.min(active, rules.length - 1) === i;
        const summary = [
          rule.visual &&
            {
              bar: t('数据条', 'Data bar'),
              scale: t('色阶', 'Scale'),
              icons: t('图标集', 'Icons'),
            }[rule.visual],
          rule.hide && (rule.hide === 'row' ? t('隐藏行', 'Hide row') : t('隐藏列', 'Hide column')),
          base && t('样式', 'Style'),
        ]
          .filter(Boolean)
          .join(' · ');
        const comparison = rule.expr
          ? formulaText(rule.expr, idx)
          : rule.op === 'always'
            ? t('始终', 'Always')
            : { lt: '<', le: '≤', eq: '=', ne: '≠', gt: '>', ge: '≥', formula: '' }[rule.op] +
              (rule.value ?? '');
        return (
          <div
            data-testid="condition-rule"
            className="mb-2 grid min-w-0 gap-2 rounded border bg-white p-2 text-xs"
            key={cell.id + ':' + i + ':' + JSON.stringify(rule)}
          >
            <button
              type="button"
              aria-expanded={open}
              className="flex w-full min-w-0 items-center gap-2 text-left"
              onClick={() => activate(i)}
            >
              <span
                className={
                  'rounded px-1.5 py-0.5 ' +
                  (open ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600')
                }
              >
                {i + 1}
              </span>
              <span className={'min-w-0 flex-1 ' + (rule.disabled ? 'opacity-50' : '')}>
                <strong className="block truncate">
                  {summary || t('待设置', 'Choose effect')}
                </strong>
                <span className="block truncate text-slate-500">
                  {comparison}
                  {rule.stop ? ' · ' + t('停止', 'Stop') : ''}
                </span>
              </span>
              <span aria-hidden="true">{open ? '⌄' : '›'}</span>
            </button>
            {open && (
              <>
                <div className="flex items-center gap-1">
                  <label className="mr-auto flex items-center gap-1 whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={!rule.disabled}
                      onChange={(e) =>
                        change((r) => {
                          r.disabled = !e.target.checked;
                        })
                      }
                    />{' '}
                    {t('启用', 'On')}
                  </label>
                  <button
                    type="button"
                    className="h-6 w-6 shrink-0 rounded border text-sm hover:bg-slate-50 disabled:opacity-35"
                    aria-label={t('上移规则', 'Move rule up')}
                    disabled={!i}
                    onClick={() => {
                      move(i - 1);
                      activate(i - 1);
                    }}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="h-6 w-6 shrink-0 rounded border text-sm hover:bg-slate-50 disabled:opacity-35"
                    aria-label={t('下移规则', 'Move rule down')}
                    disabled={i === rules.length - 1}
                    onClick={() => {
                      move(i + 1);
                      activate(i + 1);
                    }}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="h-6 w-6 shrink-0 rounded border text-sm hover:bg-slate-50 disabled:opacity-35"
                    aria-label={t('删除条件', 'Remove rule')}
                    onClick={() =>
                      update((c) => {
                        c.rules!.splice(i, 1);
                        if (!c.rules!.length) delete c.rules;
                      })
                    }
                  >
                    ×
                  </button>
                </div>
                <select
                  aria-label={t('比较方式', 'Comparison')}
                  className={input}
                  value={rule.op}
                  onChange={(e) =>
                    change((r) => {
                      r.op = e.target.value as CellRule['op'];
                      delete r.expr;
                      if (r.op === 'formula' || r.op === 'always') delete r.value;
                      else r.value ??= '0';
                      if (r.op === 'formula')
                        r.expr = parseFormula(
                          '=' + address(idx.point(cell.id)) + '>0',
                          idx,
                          true,
                        ).expr;
                    })
                  }
                >
                  {Object.entries({
                    always: t('始终', 'Always'),
                    formula: t('公式成立', 'Formula is true'),
                    gt: '>',
                    ge: '≥',
                    lt: '<',
                    le: '≤',
                    eq: '=',
                    ne: '≠',
                  }).map(([op, label]) => (
                    <option key={op} value={op}>
                      {label}
                    </option>
                  ))}
                </select>
                {rule.op === 'formula' ? (
                  <Condition rule={rule} idx={idx} change={change} />
                ) : (
                  rule.op !== 'always' && (
                    <input
                      type="number"
                      step="any"
                      aria-label={t('阈值', 'Threshold')}
                      className={input}
                      defaultValue={rule.value}
                      onBlur={(e) => {
                        const value = e.target.value;
                        if (decimal(value))
                          change((r) => {
                            r.value = value;
                          });
                        else e.target.value = rule.value ?? '';
                      }}
                    />
                  )
                )}
                <select
                  className={input}
                  aria-label={t('命中样式', 'Matching style')}
                  value={rule.style ?? ''}
                  style={{ backgroundColor: base?.fill, color: base?.color }}
                  onChange={(e) =>
                    change((r) => {
                      if (e.target.value) r.style = e.target.value;
                      else delete r.style;
                    })
                  }
                >
                  <option value="">{t('继承样式', 'Inherit style')}</option>
                  {styles.map((s, j) => (
                    <option key={s.id} value={s.id}>
                      {/^g[a-f0-9]{32}$/.test(s.id)
                        ? t('自定义样式 ', 'Custom style ') + (j + 1)
                        : s.id === 'total'
                          ? t('合计', 'Total')
                          : s.id === 'title'
                            ? t('标题', 'Title')
                            : s.id === 'header'
                              ? t('表头', 'Header')
                              : s.id}
                    </option>
                  ))}
                </select>
                <select
                  className={input}
                  aria-label={t('行列显隐', 'Visibility')}
                  value={rule.hide ?? ''}
                  onChange={(e) =>
                    change((r) => {
                      if (e.target.value) r.hide = e.target.value as CellRule['hide'];
                      else delete r.hide;
                    })
                  }
                >
                  <option value="">{t('保持显示', 'Keep visible')}</option>
                  <option value="row">{t('隐藏当前行', 'Hide row')}</option>
                  <option value="column">{t('隐藏当前列', 'Hide column')}</option>
                </select>
                <select
                  className={input}
                  aria-label={t('可视效果', 'Visual effect')}
                  value={rule.visual ?? ''}
                  onChange={(e) =>
                    change((r) => {
                      if (e.target.value) r.visual = e.target.value as CellRule['visual'];
                      else delete r.visual;
                    })
                  }
                >
                  <option value="">{t('无图形', 'No graphic')}</option>
                  <option value="bar">{t('数据条', 'Data bar')}</option>
                  <option value="scale">{t('三色色阶', 'Color scale')}</option>
                  <option value="icons">{t('图标集', 'Icon set')}</option>
                </select>
                {rule.visual && (
                  <>
                    {rule.visual === 'icons' && (
                      <select
                        className={input}
                        aria-label={t('图标类型', 'Icon type')}
                        value={rule.icons ?? 'arrows'}
                        onChange={(e) =>
                          change((r) => {
                            r.icons = e.target.value as CellRule['icons'];
                          })
                        }
                      >
                        <option value="arrows">{t('方向箭头', 'Arrows')}</option>
                        <option value="lights">{t('信号灯', 'Lights')}</option>
                      </select>
                    )}
                    <div className="flex justify-between gap-1">
                      {(['low', 'mid', 'high'] as const).map((k, j) =>
                        rule.visual === 'bar' && k === 'mid' ? null : (
                          <label className="grid gap-1" key={k}>
                            {t(['低值', '中值', '高值'][j], ['Low', 'Mid', 'High'][j])}
                            <input
                              type="color"
                              className="h-6 w-10"
                              value={colors[k]}
                              onChange={(e) =>
                                change((r) => {
                                  r[k] = e.target.value.toUpperCase();
                                })
                              }
                            />
                          </label>
                        ),
                      )}
                    </div>
                    {rule.visual === 'scale' && (
                      <div
                        className="h-2 rounded"
                        style={{
                          background:
                            'linear-gradient(90deg,' + Object.values(colors).join(',') + ')',
                        }}
                      />
                    )}
                    <Domain rule={rule} change={change} />
                  </>
                )}
                {!rule.visual && !rule.style && !rule.hide && (
                  <span role="alert" className="text-red-600">
                    {t('请选择样式、显隐或图形', 'Choose a style, visibility or graphic')}
                  </span>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={!!rule.stop}
                    onChange={(e) =>
                      change((r) => {
                        r.stop = e.target.checked;
                      })
                    }
                  />{' '}
                  {t('命中后停止', 'Stop if true')}
                </label>
              </>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className={button + ' w-full'}
        disabled={rules.length >= 16}
        onClick={() => {
          activate(rules.length);
          update((c) => {
            (c.rules ??= []).push({ op: 'always', visual: 'bar' });
          });
        }}
      >
        {t('添加条件', 'Add rule')}
      </button>
    </details>
  );
}
