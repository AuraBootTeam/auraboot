import { StructurePanel } from './StructurePanel';
import type { Cell, CellGridReport, Content, Parent, Measure } from '../report';
import { address, Coordinates, type Point } from './coordinates';
import { type Edit, write, uid } from './commands';
import { buttonClass, inputClass, useLabel } from './GridSetup';

export function bindings(doc: CellGridReport) {
  const fields = doc.datasets.find((d) => d.id === doc.layout.dataset)!.fields;
  return [
    ...fields.map((f) => ({
      key: 'field:' + f.id,
      label: f.label,
      content: { kind: 'dimension', field: f.id, expand: 'down', order: 'source' } as Content,
    })),
    ...doc.measures
      .filter((m) => m.dataset === doc.layout.dataset)
      .map((m) => ({
        key: 'measure:' + m.id,
        label: m.label,
        content: { kind: 'measure', measure: m.id } as Content,
      })),
    ...doc.parameters.map((p) => ({
      key: 'param:' + p.id,
      label: p.label,
      content: { kind: 'parameter', param: p.id } as Content,
    })),
  ];
}

type Aggregate = Extract<Measure, { kind: 'aggregate' }>;
export function aggregate(doc: CellGridReport, p: Point, field: string, op: Aggregate['op']) {
  const f = doc.datasets
    .find((d) => d.id === doc.layout.dataset)!
    .fields.find((f) => f.id === field)!;
  let m = doc.measures.find(
    (m) =>
      m.kind === 'aggregate' &&
      m.dataset === doc.layout.dataset &&
      m.op === op &&
      m.field === field,
  );
  if (!m) {
    m = {
      id: uid(),
      dataset: doc.layout.dataset,
      label: f.label + ' · ' + op.toUpperCase(),
      kind: 'aggregate',
      field,
      op,
      format: { kind: 'number', scale: op === 'count' ? 0 : 2 },
    };
    doc.measures.push(m);
  }
  write(doc.layout, p, { kind: 'measure', measure: m.id });
}

type Props = { doc: CellGridReport; p: Point; idx: Coordinates; run: (edit: Edit) => void };
export function GridProperties({ doc, p, idx, run }: Props) {
  const t = useLabel();
  const grid = doc.layout;
  const cell = idx.get(p);
  const update = (fn: (c: Cell) => void) =>
    run((d) => {
      fn(d.layout.cells.find((c) => c.id === cell!.id)!);
    });
  const field = cell?.content.kind === 'dimension' ? cell.content.field : undefined;
  const master = doc.datasets.find((ds) => ds.id === grid.dataset)!;
  const metric = cell?.content.kind === 'measure' ? cell.content.measure : undefined;
  const source = doc.measures.find((m) => m.id === metric);
  const selected = field ?? (source?.kind === 'aggregate' ? source.field : undefined);
  const numeric = master.fields.some(
    (f) => f.id === selected && ['decimal', 'integer'].includes(f.type),
  );
  const ops = {
    sum: t('求和', 'Sum'),
    avg: t('平均', 'Average'),
    min: t('最小', 'Minimum'),
    max: t('最大', 'Maximum'),
    count: t('计数', 'Count'),
  };
  const styles = doc.styles.map((s) => (
    <option key={s.id} value={s.id}>
      {(
        {
          title: t('标题', 'Title'),
          total: t('合计', 'Total'),
          header: t('表头', 'Heading'),
        } as Record<string, string>
      )[s.id] ?? s.id}
    </option>
  ));
  return (
    <aside className="space-y-3 bg-slate-50 p-3 text-xs">
      <h3 className="font-semibold">
        {t('单元格', 'Cell')} · {address(p)}
      </h3>
      <div className="grid grid-cols-2 gap-2">
        {(['rows', 'columns'] as const).map((axis) => {
          const row = axis === 'rows';
          const size = row ? grid.rows[p.r].heightMm : grid.columns[p.c].widthMm;
          return (
            <label key={axis} className="grid gap-1">
              {row ? t('行高 mm', 'Height mm') : t('列宽 mm', 'Width mm')}
              <input
                key={address(p) + size}
                type="number"
                className={inputClass}
                defaultValue={size}
                min="1"
                max="500"
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (v < 1 || v > 500 || !Number.isFinite(v)) {
                    e.target.value = String(size);
                    return;
                  }
                  if (v !== size)
                    run((d) => {
                      if (row) d.layout.rows[p.r].heightMm = v;
                      else d.layout.columns[p.c].widthMm = v;
                    });
                }}
              />
            </label>
          );
        })}
      </div>
      <label className="flex items-center gap-1">
        <input
          type="checkbox"
          checked={!!grid.rows[p.r].breakAfter}
          onChange={(e) =>
            run((d) => {
              d.layout.rows[p.r].breakAfter = e.target.checked;
            })
          }
        />
        {t('行后分页', 'Break after row')}
      </label>
      {!cell ? (
        <p className="text-slate-600">
          {t('拖入字段或在公式栏输入内容。', 'Drop a field or type in the formula bar.')}
        </p>
      ) : (
        <>
          {selected && (
            <label className="grid gap-1">
              {t('数据展示', 'Display')}
              <select
                className={inputClass}
                value={
                  source?.kind === 'aggregate'
                    ? source.op
                    : cell.content.kind === 'dimension'
                      ? cell.content.expand
                      : ''
                }
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'down' || v === 'right')
                    update((c) => {
                      c.content = {
                        kind: 'dimension',
                        field: selected,
                        expand: v,
                        order: 'source',
                      };
                    });
                  else run((d) => aggregate(d, p, selected, v as Aggregate['op']));
                }}
              >
                <option value="down">{t('向下扩展', 'Expand down')}</option>
                <option value="right">{t('向右扩展', 'Expand right')}</option>
                {Object.entries(ops)
                  .filter(([op]) => numeric || op === 'count')
                  .map(([op, label]) => (
                    <option key={op} value={op}>
                      {label}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {cell.content.kind === 'dimension' && (
            <label className="grid gap-1">
              {t('成员顺序', 'Member order')}
              <select
                className={inputClass}
                value={cell.content.order}
                onChange={(e) =>
                  update((c) => {
                    if (c.content.kind === 'dimension')
                      c.content.order = e.target.value as 'source' | 'asc' | 'desc';
                  })
                }
              >
                <option value="source">{t('数据源顺序', 'Source')}</option>
                <option value="asc">{t('升序', 'Ascending')}</option>
                <option value="desc">{t('降序', 'Descending')}</option>
              </select>
            </label>
          )}
          {(['left', 'top'] as const).map((side) => {
            const parent = cell.scope[side];
            const choices = grid.cells
              .filter((c) => {
                const q = idx.point(c.id),
                  n = c.content;
                return side === 'left'
                  ? p.r === q.r && q.c < p.c && n.kind === 'dimension' && n.expand === 'down'
                  : p.c === q.c &&
                      q.r < p.r &&
                      (n.kind === 'axisMember' || (n.kind === 'dimension' && n.expand === 'right'));
              })
              .sort((a, b) =>
                side === 'left'
                  ? idx.point(b.id).c - idx.point(a.id).c
                  : idx.point(b.id).r - idx.point(a.id).r,
              );
            const nearest = choices[0];
            return (
              <label className="grid gap-1" key={side}>
                {side === 'left' ? t('左父格', 'Left parent') : t('上父格', 'Top parent')}
                <select
                  className={inputClass}
                  value={parent.mode === 'explicit' ? 'id:' + parent.cell : parent.mode}
                  onChange={(e) => {
                    const v = e.target.value;
                    const next: Parent =
                      v === 'none' || v === 'auto'
                        ? { mode: v }
                        : { mode: 'explicit', cell: v.slice(3) };
                    update((c) => {
                      c.scope[side] = next;
                    });
                  }}
                >
                  <option value="auto">
                    {t('自动', 'Auto')}
                    {nearest ? ' · ' + address(idx.point(nearest.id)) : ''}
                  </option>
                  <option value="none">{t('无', 'None')}</option>
                  {choices.map((c) => (
                    <option key={c.id} value={'id:' + c.id}>
                      {address(idx.point(c.id))}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
          <label className="grid gap-1">
            {t('样式', 'Style')}
            <select
              className={inputClass}
              value={cell.style ?? ''}
              onChange={(e) =>
                update((c) => {
                  if (e.target.value) c.style = e.target.value;
                  else delete c.style;
                })
              }
            >
              <option value="">{t('默认', 'Default')}</option>
              {styles}
            </select>
          </label>
          <div className="flex gap-1">
            {(['bold', 'wrap', 'border'] as const).map((k) => (
              <button
                key={k}
                className={buttonClass}
                onClick={() =>
                  run((d) => {
                    const current = d.layout.cells.find((c) => c.id === cell.id)!;
                    const base = d.styles.find((s) => s.id === current.style);
                    const next = {
                      ...base,
                      id: uid(),
                      [k]: k === 'border' ? (base?.border === 'all' ? 'none' : 'all') : !base?.[k],
                    };
                    d.styles.push(next);
                    current.style = next.id;
                  })
                }
              >
                {
                  { bold: t('粗体', 'Bold'), wrap: t('换行', 'Wrap'), border: t('边框', 'Border') }[
                    k
                  ]
                }
              </button>
            ))}
          </div>
          {['number', 'measure', 'formula', 'window', 'detailAggregate'].includes(
            cell.content.kind,
          ) && (
            <>
              <label className="grid gap-1">
                {t('格式', 'Format')}
                <select
                  className={inputClass}
                  value={cell.format?.kind ?? ''}
                  onChange={(e) =>
                    update((c) => {
                      const kind = e.target.value;
                      if (kind)
                        c.format = {
                          kind: kind as 'number' | 'percent' | 'currency',
                          scale: c.format?.scale ?? 2,
                        };
                      else delete c.format;
                    })
                  }
                >
                  <option value="">{t('继承', 'Inherited')}</option>
                  <option value="number">{t('数值', 'Number')}</option>
                  <option value="percent">{t('百分比', 'Percent')}</option>
                  <option value="currency">{t('金额', 'Currency')}</option>
                </select>
              </label>
              <details>
                <summary className="cursor-pointer">
                  {t('条件格式', 'Conditional formatting')}
                </summary>
                {cell.rules?.map((rule, i) => (
                  <div key={i} className="mt-2 grid gap-1">
                    <select
                      aria-label={t('比较方式', 'Comparison')}
                      className={inputClass}
                      value={rule.op}
                      onChange={(e) =>
                        update((c) => {
                          c.rules![i].op = e.target.value as typeof rule.op;
                        })
                      }
                    >
                      {Object.entries({ lt: '<', le: '≤', eq: '=', ne: '≠', gt: '>', ge: '≥' }).map(
                        ([op, label]) => (
                          <option value={op} key={op}>
                            {label}
                          </option>
                        ),
                      )}
                    </select>
                    <input
                      type="number"
                      step="any"
                      aria-label={t('阈值', 'Threshold')}
                      key={rule.value}
                      className={inputClass}
                      defaultValue={rule.value}
                      onBlur={(e) => {
                        const value = e.target.value;
                        if (value.length <= 48 && /^-?(0|[1-9][0-9]*)([.][0-9]+)?$/.test(value))
                          update((c) => {
                            c.rules![i].value = value;
                          });
                        else e.target.value = rule.value;
                      }}
                    />
                    <select
                      aria-label={t('命中样式', 'Matching style')}
                      className={inputClass}
                      value={rule.style}
                      onChange={(e) =>
                        update((c) => {
                          c.rules![i].style = e.target.value;
                        })
                      }
                    >
                      {styles}
                    </select>
                    <button
                      className={buttonClass}
                      onClick={() =>
                        update((c) => {
                          c.rules!.splice(i, 1);
                          if (!c.rules!.length) delete c.rules;
                        })
                      }
                    >
                      {t('删除条件', 'Remove rule')}
                    </button>
                  </div>
                ))}
                <button
                  className={buttonClass}
                  disabled={!doc.styles.length}
                  onClick={() =>
                    update((c) => {
                      c.rules = [
                        ...(c.rules ?? []),
                        { op: 'lt', value: '0', style: doc.styles[0].id },
                      ];
                    })
                  }
                >
                  {t('添加条件', 'Add rule')}
                </button>
              </details>
              {cell.format && (
                <label className="grid gap-1">
                  {t('小数位', 'Decimals')}
                  <select
                    className={inputClass}
                    value={cell.format.scale ?? 0}
                    onChange={(e) =>
                      update((c) => {
                        c.format!.scale = Number(e.target.value);
                      })
                    }
                  >
                    {Array.from({ length: 13 }, (_, i) => (
                      <option key={i}>{i}</option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
        </>
      )}
      <StructurePanel key={address(p)} {...{ doc, p, idx, run }} />
    </aside>
  );
}
