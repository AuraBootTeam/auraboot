import { useState } from 'react';
import type { CellGridReport } from '../report';
import { tabs, manage } from './workbook';
import { uid } from './commands';
import { address, Coordinates, GridError } from './coordinates';
import { buttonClass as button, inputClass as input, useLabel } from './GridSetup';
import { ExcelImport } from './ExcelImport';
export function BookTabs({
  doc,
  range,
  editing,
  activate,
  apply,
  insert,
}: {
  doc: CellGridReport;
  range: { top: number; bottom: number; left: number; right: number };
  editing: boolean;
  activate: (i: number) => void;
  apply: (make: () => CellGridReport) => boolean;
  insert: (text: string) => void;
}) {
  const t = useLabel(),
    list = tabs(doc),
    pos = doc.layout.sheet?.position ?? 0;
  const [op, set] = useState<'add' | 'duplicate' | 'rename' | 'delete'>();
  const [name, rename] = useState('');
  const actions = {
    add: t('新增工作表', 'Add sheet'),
    duplicate: t('复制工作表', 'Duplicate sheet'),
    rename: t('重命名', 'Rename sheet'),
    delete: t('删除工作表', 'Delete sheet'),
  };
  function open(mode: keyof typeof actions) {
    set(mode);
    let n = list.length + 1;
    while (list.some((s) => s.layout.sheet!.name.toUpperCase() === 'SHEET' + n)) n++;
    rename(mode === 'rename' ? list[pos].layout.sheet!.name : 'Sheet' + n);
  }
  return (
    <section className="border-b bg-slate-50 px-3 pt-2 text-sm" data-testid="workbook">
      {list.length > 1 && (
        <details className="mb-1 text-xs text-slate-600" data-testid="sheet-plans">
          <summary className="cursor-pointer">
            {t('各表计算计划', 'Sheet plans')} · {list.length}
          </summary>
          {list.map(({ layout: g }) => (
            <div className="flex gap-3 py-1" key={g.sheet!.name}>
              <strong>{g.sheet!.name}</strong>
              {t('数据集', 'Dataset')} {doc.datasets.findIndex((d) => d.id === g.dataset) + 1} ·{' '}
              {t('关联', 'Relations')} {g.analytics?.relations.length ?? 0} ·{' '}
              {t('日历', 'Calendars')} {g.analytics?.axes.length ?? 0} · {t('窗口', 'Windows')}{' '}
              {g.cells.filter((c) => c.content.kind === 'window').length}
            </div>
          ))}
        </details>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="tablist"
          className="flex min-w-0 basis-full gap-1 overflow-x-auto border-b border-slate-200"
        >
          {list.map(({ layout }, i) => (
            <button
              type="button"
              role="tab"
              aria-selected={i === pos}
              key={layout.sheet!.name}
              disabled={editing}
              onClick={() => {
                set(undefined);
                activate(i);
              }}
              className={
                'shrink-0 rounded-t border-b-2 px-4 py-2 ' +
                (i === pos
                  ? 'border-blue-600 bg-white font-semibold text-blue-700'
                  : 'border-transparent text-slate-600 hover:bg-white')
              }
            >
              {layout.sheet!.name}
            </button>
          ))}
        </div>
        {list.length > 1 && (
          <select
            className={input + ' max-w-40'}
            aria-label={t('插入跨表引用', 'Insert sheet reference')}
            value=""
            onChange={(e) => {
              if (e.target.value) insert(e.target.value);
            }}
          >
            <option value="">{t('跨表引用', 'Sheet reference')}</option>
            {list.map(({ layout }, i) => {
              if (i === pos) return null;
              const idx = new Coordinates(layout);
              return (
                <optgroup key={i} label={idx.name}>
                  {layout.cells.slice(0, 300).map((c) => (
                    <option
                      value={"'" + idx.name.replaceAll("'", "''") + "'!" + address(idx.point(c.id))}
                      key={c.id}
                    >
                      {idx.label(c.id)} ·{' '}
                      {c.content.kind === 'text'
                        ? c.content.text
                        : c.content.kind === 'number'
                          ? c.content.value
                          : t('计算值', 'Value')}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        )}
        <label className="flex items-center gap-1 text-xs">
          {t('工作表数据集', 'Sheet dataset')}
          <select
            aria-label={t('工作表数据集', 'Sheet dataset')}
            value={doc.layout.dataset}
            className={input + ' max-w-48'}
            disabled={editing}
            onChange={(e) => {
              const dataset = e.target.value;
              apply(() => {
                const target = doc.datasets.find((d) => d.id === dataset)!;
                const layout = structuredClone(doc.layout);
                if (
                  layout.analytics &&
                  Object.values(layout.analytics).some((v) => (Array.isArray(v) ? v.length : !!v))
                )
                  throw new GridError('REBIND');
                const measures = [...doc.measures];
                for (const c of layout.cells) {
                  const n = c.content;
                  if (n.kind === 'dimension') {
                    const old = doc.datasets
                      .find((d) => d.id === doc.layout.dataset)
                      ?.fields.find((f) => f.id === n.field);
                    if (!target.fields.some((f) => f.id === n.field && f.type === old?.type))
                      throw new GridError('REBIND');
                  } else if (n.kind === 'measure') {
                    const m = doc.measures.find((m) => m.id === n.measure);
                    if (
                      !m ||
                      m.kind !== 'aggregate' ||
                      !target.fields.some(
                        (f) =>
                          f.id === m.field &&
                          f.type ===
                            doc.datasets
                              .find((d) => d.id === m.dataset)
                              ?.fields.find((v) => v.id === m.field)?.type,
                      )
                    )
                      throw new GridError('REBIND');
                    let next = measures.find(
                      (v) =>
                        v.dataset === dataset &&
                        v.kind === 'aggregate' &&
                        v.field === m.field &&
                        v.op === m.op,
                    );
                    if (!next) {
                      next = { ...m, id: uid(), dataset };
                      measures.push(next);
                    }
                    n.measure = next.id;
                  } else if (!['text', 'number', 'formula', 'parameter'].includes(n.kind))
                    throw new GridError('REBIND');
                }
                layout.dataset = dataset;
                return { ...doc, layout, measures };
              });
            }}
          >
            {doc.datasets.map((ds, i) => (
              <option key={ds.id} value={ds.id}>
                {t('数据集', 'Dataset')} {i + 1} ·{' '}
                {ds.source.kind === 'model'
                  ? t('业务模型', 'Model')
                  : ds.source.kind === 'namedQuery'
                    ? t('命名查询', 'Named query')
                    : ds.source.kind === 'semantic'
                      ? t('语义指标', 'Semantic metric')
                      : t('共享数据集', 'Shared dataset')}{' '}
                ·{' '}
                {ds.fields
                  .map((f) => f.label)
                  .slice(0, 3)
                  .join(' / ')}
                {doc.measures
                  .filter((m) => m.dataset === ds.id)
                  .map((m) => ' · ' + m.label)
                  .slice(0, 2)
                  .join('')}
              </option>
            ))}
          </select>
        </label>
        <fieldset disabled={editing} className="flex flex-wrap items-center gap-1">
          {(['add', 'duplicate', 'rename', 'delete'] as const).map((mode) => (
            <button
              className={button}
              key={mode}
              disabled={
                mode === 'delete' ? list.length === 1 : mode !== 'rename' && list.length >= 16
              }
              type="button"
              onClick={() => open(mode)}
            >
              {actions[mode]}
            </button>
          ))}
          {list.length > 1 &&
            (['left', 'right'] as const).map((dir) => (
              <button
                className={button}
                key={dir}
                type="button"
                aria-label={
                  dir === 'left'
                    ? t('左移工作表', 'Move sheet left')
                    : t('右移工作表', 'Move sheet right')
                }
                disabled={dir === 'left' ? pos === 0 : pos === list.length - 1}
                onClick={() => {
                  set(undefined);
                  apply(() => manage(doc, dir));
                }}
              >
                {dir === 'left' ? '←' : '→'}
              </button>
            ))}
          <button
            type="button"
            className={button}
            onClick={() =>
              apply(() => {
                const { rows, columns } = doc.layout;
                return {
                  ...doc,
                  layout: {
                    ...doc.layout,
                    printArea: {
                      firstRow: rows[range.top].id,
                      lastRow: rows[range.bottom].id,
                      firstColumn: columns[range.left].id,
                      lastColumn: columns[range.right].id,
                    },
                  },
                };
              })
            }
          >
            {t('将选区设为打印区域', 'Set print area')}
          </button>
          {doc.layout.printArea && (
            <button
              type="button"
              className={button}
              onClick={() =>
                apply(() => {
                  const layout = { ...doc.layout };
                  delete layout.printArea;
                  return { ...doc, layout };
                })
              }
            >
              {t('清除打印区域', 'Clear print area')}
            </button>
          )}
        </fieldset>
      </div>
      {op && (
        <div className="flex items-center gap-2 py-2">
          {op === 'delete' ? (
            <span>
              {t(
                '删除当前工作表？仍被引用时将阻止删除。',
                'Remove this sheet? Referenced sheets are protected.',
              )}
            </span>
          ) : (
            <input
              className={input}
              aria-label={t('工作表名称', 'Sheet name')}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          )}
          <button
            className={button}
            type="button"
            onClick={() => {
              if (apply(() => manage(doc, op, name))) set(undefined);
            }}
          >
            {t('确认操作', 'Confirm action')}
          </button>
          <button className={button} type="button" onClick={() => set(undefined)}>
            {t('取消', 'Cancel')}
          </button>
        </div>
      )}
      <ExcelImport doc={doc} apply={apply} disabled={editing} />
    </section>
  );
}
