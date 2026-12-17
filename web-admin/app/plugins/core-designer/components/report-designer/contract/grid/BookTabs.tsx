import { useState } from 'react';
import type { CellGridReport } from '../report';
import { tabs, manage } from './workbook';
import { address, Coordinates } from './coordinates';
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
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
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
