import { useState } from 'react';
import { addWindow, windowInputs, calendarAxis, repeatBand, releaseBand } from './structure';
import { buttonClass, inputClass, useLabel } from './GridSetup';
import { address, Coordinates, type Point } from './coordinates';
import type { CellGridReport, WindowOperation } from '../report';
import type { Edit } from './commands';

export function StructurePanel({
  doc,
  idx,
  p,
  run,
}: {
  doc: CellGridReport;
  idx: Coordinates;
  p: Point;
  run: (edit: Edit) => void;
}) {
  const t = useLabel();
  const [last, setLast] = useState(p.r);
  const [quarter, setQuarter] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const grid = doc.layout;
  const cell = idx.get(p);
  const content = cell?.content;
  const master = doc.datasets.find((d) => d.id === doc.layout.dataset)!;
  const field =
    content?.kind === 'dimension' ? master.fields.find((f) => f.id === content.field) : undefined;
  const band = grid.analytics?.bands.find((b) => b.anchor === cell?.id);
  const [key, setKey] = useState('');
  const choices = windowInputs(doc, p, idx);
  const input = key || choices[0]?.id;
  const windows: [string, WindowOperation][] = [
    [t('环比', 'Month over month'), { op: 'growth', months: 1, missing: 'null' }],
    [t('同比', 'Year over year'), { op: 'growth', months: 12, missing: 'null' }],
    [t('累计', 'Running sum'), { op: 'runningSum', frame: 'unboundedToCurrent' }],
    [t('首月', 'First month'), { op: 'nth', index: 1 }],
    [t('上次非空值', 'Previous non-null'), { op: 'lag', offset: 1, skipNulls: true }],
    [t('降序排名', 'Descending rank'), { op: 'rank', ties: 'competition', direction: 'desc' }],
  ];
  if (!(field || band || choices.length)) return null;
  return (
    <div className="grid gap-2 border-t pt-2">
      {field && content?.kind === 'dimension' && content.expand === 'down' && (
        <details>
          <summary className="cursor-pointer font-semibold">{t('重复带', 'Repeat band')}</summary>
          <div className="mt-2 grid gap-2">
            <label className="grid gap-1">
              {t('结束行', 'Last row')}
              <select
                className={inputClass}
                value={last}
                onChange={(e) => setLast(Number(e.target.value))}
              >
                {grid.rows.slice(p.r).map((r, i) => (
                  <option key={r.id} value={p.r + i}>
                    {p.r + i + 1}
                  </option>
                ))}
              </select>
            </label>
            <button
              disabled={field.nullable}
              className={buttonClass}
              onClick={() => run((d) => repeatBand(d, p, last))}
            >
              {t('按此字段分组', 'Group by field')}
            </button>
            {field.nullable && <p>{t('请选择非空键字段。', 'Select a non-null key.')}</p>}
          </div>
        </details>
      )}
      {band && cell && (
        <div className="grid gap-2">
          <strong>
            {t('重复带', 'Repeat band')} · {p.r + 1}–
            {grid.rows.findIndex((r) => r.id === band.lastRow) + 1}
          </strong>
          <label>
            <input
              type="checkbox"
              checked={band.keepTogether}
              onChange={(e) =>
                run((d) => {
                  d.layout.analytics!.bands.find((b) => b.id === band.id)!.keepTogether =
                    e.target.checked;
                })
              }
            />{' '}
            {t('尽量同页', 'Keep together')}
          </label>
          <button
            disabled={
              !!band.relation || grid.analytics?.bands.some((b) => b.parentBand === band.id)
            }
            className={buttonClass}
            onClick={() => run((d) => releaseBand(d, cell))}
          >
            {t('取消分组', 'Ungroup')}
          </button>
        </div>
      )}
      {field?.type === 'date' && (
        <details>
          <summary className="cursor-pointer font-semibold">{t('月份轴', 'Month axis')}</summary>
          <div className="mt-2 grid gap-2">
            <label className="grid gap-1">
              {t('期间开始', 'Period start')}
              <input
                type="date"
                className={inputClass}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            <label className="grid gap-1">
              {t('期间结束', 'Period end')}
              <input
                type="date"
                className={inputClass}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={quarter}
                disabled={!p.r}
                onChange={(e) => setQuarter(e.target.checked)}
              />{' '}
              {t('上一行显示季度', 'Quarter above')}
            </label>
            <button
              className={buttonClass}
              disabled={!start || !end || start > end}
              onClick={() =>
                run((d) => calendarAxis(d, p, start, end, quarter, t('期间', 'Period')))
              }
            >
              {t('按自然月展开', 'Expand calendar')}
            </button>
          </div>
        </details>
      )}
      {choices.length > 0 && (!cell || content?.kind === 'window') && (
        <details>
          <summary className="cursor-pointer font-semibold">
            {t('窗口计算', 'Window function')}
          </summary>
          <div className="mt-2 grid gap-2">
            <label className="grid gap-1">
              {t('月度数值', 'Monthly input')}
              <select className={inputClass} value={input} onChange={(e) => setKey(e.target.value)}>
                {choices.map((x) => (
                  <option key={x.id} value={x.id}>
                    {address(idx.point(x.id))} · {x.label}
                  </option>
                ))}
              </select>
            </label>
            {windows.map(([label, op]) => (
              <button
                key={label}
                className={buttonClass}
                onClick={() => run((d) => addWindow(d, p, input, op))}
              >
                {label}
              </button>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
