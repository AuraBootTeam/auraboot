import { GridProduction } from '../ProductionTools';
import { useState } from 'react';
import {
  Paintbrush,
  Bold,
  Grid2X2,
  AlignCenter,
  AlignLeft,
  AlignRight,
  WrapText,
} from 'lucide-react';
import type { CellGridReport, Style, GridRegion, SubreportBinding } from '../report';
import { address, rectangle, Coordinates, type Point } from './coordinates';
import { uid, write, merge, type Selection, type Edit } from './commands';
import { buttonClass as btn, inputClass as input, useLabel } from './GridSetup';
import { frames, defineRegion } from './regions';
import { paint } from './sheet';

type Props = {
  doc: CellGridReport;
  idx: Coordinates;
  areas: Selection[];
  run: (edit: Edit) => boolean;
  brush: boolean;
  startBrush: () => void;
  chooseArea: (s: Selection) => void;
};
const valid = (name: string) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name);
function Child({ doc, p, run }: { doc: CellGridReport; p: Point; run: Props['run'] }) {
  const t = useLabel(),
    g = doc.layout;
  const old = new Coordinates(g).get(p)?.content;
  const child = old?.kind === 'subreport' ? old : undefined;
  const [code, setCode] = useState(child?.reportCode ?? ''),
    [revision, version] = useState(child?.revision ?? 1);
  const [selected, select] = useState(child?.relation ?? '');
  const [mapping, map] = useState<Record<string, string>>(
    Object.fromEntries(
      (child?.bindings ?? []).map((b) => [
        'field' in b ? 'f' + b.field : 'p' + b.param,
        b.parameter,
      ]),
    ),
  );
  const row = (id: string) => g.rows.findIndex((r) => r.id === id);
  const chain = (g.analytics?.bands ?? []).filter(
    (b) => row(b.firstRow) <= p.r && row(b.lastRow) >= p.r,
  );
  const keys = chain
    .map((b) => g.cells.find((c) => c.id === b.anchor)?.content)
    .flatMap((c) => (c?.kind === 'bandMember' ? [c.field] : []));
  const relations =
    g.analytics?.relations.filter(
      (r) => r.keys.length === keys.length && r.keys.every((k) => keys.includes(k.master)),
    ) ?? [];
  const rel = relations.find((r) => r.id === selected) ?? relations[0];
  if (!rel || chain.some((b) => b.relation))
    return (
      <p>
        {t(
          '请在主表重复带内选格，并通过明细关联配置全部分组键。',
          'Select a master band and bind all grouping keys through Detail relation.',
        )}
      </p>
    );
  const fields = doc.datasets.find((d) => d.id === g.dataset)!.fields;
  const entries = [
    ...keys.map((k) => ({
      id: 'f' + k,
      label: fields.find((f) => f.id === k)?.label ?? k,
      value: mapping['f' + k] ?? k,
    })),
    ...doc.parameters.map((q) => ({
      id: 'p' + q.id,
      label: q.label,
      value: mapping['p' + q.id] ?? '',
    })),
  ];
  const bindings: SubreportBinding[] = entries
    .filter((e) => e.value)
    .map((e) =>
      e.id.startsWith('f')
        ? { field: e.id.slice(1), parameter: e.value }
        : { param: e.id.slice(1), parameter: e.value },
    );
  const ok =
    valid(code) &&
    Number.isInteger(revision) &&
    revision > 0 &&
    revision <= 2147483647 &&
    entries.every((e) => (e.id.startsWith('p') && !e.value) || valid(e.value)) &&
    bindings.length <= 16 &&
    new Set(bindings.map((b) => b.parameter)).size === bindings.length;
  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="child-editor">
      <label>
        {t('子报表编码', 'Child report code')}
        <input className={input} value={code} onChange={(e) => setCode(e.target.value.trim())} />
      </label>
      <label>
        {t('固定版本', 'Pinned revision')}
        <input
          className={input + ' w-20'}
          type="number"
          min="1"
          value={revision}
          onChange={(e) => version(Number(e.target.value))}
        />
      </label>
      <label>
        {t('关联数据集', 'Related dataset')}
        <select className={input} value={rel.id} onChange={(e) => select(e.target.value)}>
          {relations.map((r) => (
            <option key={r.id} value={r.id}>
              {r.dataset} · {r.keys.map((k) => k.detail).join(' + ')}
            </option>
          ))}
        </select>
      </label>
      {entries.map((e) => (
        <label key={e.id}>
          {e.label} →{' '}
          <input
            aria-label={t('子参数 ', 'Child parameter ') + e.label}
            className={input + ' w-32'}
            value={e.value}
            placeholder={e.id.startsWith('p') ? t('可选', 'Optional') : t('必填', 'Required')}
            onChange={(ev) => map({ ...mapping, [e.id]: ev.target.value.trim() })}
          />
        </label>
      ))}
      <button
        className={btn}
        disabled={!ok || (!!old && !child && !(old.kind === 'text' && !old.text.trim()))}
        onClick={() =>
          run((d) => {
            write(d.layout, p, {
              kind: 'subreport',
              reportCode: code,
              revision,
              relation: rel.id,
              bindings,
            });
          })
        }
      >
        {t('绑定子报表', 'Bind subreport')}
      </button>
      <p className="w-full text-slate-600">
        {t(
          '选择空格或已有子报表格。子报表须是同来源、同粒度的单表 Block 或 CellGrid。多页子表会在主表续页，须避开重复标题、跨行合并与分栏。分组键必须映射到子表等值筛选参数。',
          'Select an empty or child cell. Use a single Block table or CellGrid with the same source and grain. Multi-page children continue on parent pages outside headers, row spans and lanes. Map every group key to an equality filter.',
        )}
      </p>
    </div>
  );
}
export function SheetTools({ doc, idx, areas, run, brush, startBrush, chooseArea }: Props) {
  const t = useLabel(),
    s = areas.at(-1)!,
    g = doc.layout,
    cell = idx.get(s.start),
    style = doc.styles.find((v) => v.id === cell?.style);
  const [mode, set] = useState(''),
    [lanes, count] = useState(1),
    [copies, copy] = useState(0),
    [flow, order] = useState<GridRegion['flow']>('down');
  const patch = (v: Partial<Style>) => run((d) => paint(d, areas, v));
  const zones = frames(g);
  const label = (a: Selection) =>
    address(a.start) + (address(a.start) === address(a.end) ? '' : '–' + address(a.end));
  return (
    <div className="border-b text-sm" data-testid="sheet-tools">
      <div className="flex flex-wrap items-center gap-1 px-3 py-1.5">
        <span
          className="mr-2 max-w-52 truncate font-mono text-xs text-blue-800"
          title={areas.map(label).join(', ')}
        >
          {areas.map(label).join(', ')}
        </span>
        <button
          className={btn + ' flex items-center gap-1 aria-pressed:bg-blue-100'}
          aria-pressed={brush}
          onClick={startBrush}
        >
          <Paintbrush size={15} />
          {brush ? t('刷到目标区域', 'Paint target') : t('格式刷', 'Format painter')}
        </button>
        {(
          [
            [Bold, t('批量粗体', 'Bold selection'), { bold: !style?.bold }, style?.bold],
            [
              Grid2X2,
              t('全部边框', 'All borders'),
              { border: style?.border === 'all' ? 'none' : 'all' },
              style?.border === 'all',
            ],
            [WrapText, t('自动换行', 'Wrap text'), { wrap: !style?.wrap }, style?.wrap],
            [AlignLeft, t('左对齐', 'Align left'), { align: 'left' }, style?.align === 'left'],
            [
              AlignCenter,
              t('水平居中', 'Center selection'),
              { align: 'center' },
              style?.align === 'center',
            ],
            [AlignRight, t('右对齐', 'Align right'), { align: 'right' }, style?.align === 'right'],
          ] as const
        ).map(([Icon, text, v, active]) => (
          <button
            key={text}
            title={text}
            aria-label={text}
            aria-pressed={!!active}
            className={btn + ' aria-pressed:bg-blue-100'}
            onClick={() => patch(v)}
          >
            <Icon size={16} />
          </button>
        ))}
        <select
          className={input}
          aria-label={t('字号', 'Font size')}
          value={style?.fontPt ?? 10}
          onChange={(e) => patch({ fontPt: Number(e.target.value) })}
        >
          {[8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        {(['color', 'fill'] as const).map((key) => (
          <label key={key} className="flex items-center gap-1 px-1 text-xs">
            {key === 'color' ? t('文字色', 'Text color') : t('底色', 'Fill color')}
            <input
              type="color"
              className="h-6 w-6 cursor-pointer"
              value={style?.[key] ?? (key === 'color' ? '#172554' : '#ffffff')}
              onChange={(e) => patch({ [key]: e.target.value.toUpperCase() })}
            />
          </label>
        ))}
        <button className={btn} onClick={() => run((d) => paint(d, areas, {}, {}))}>
          {t('清除格式', 'Clear formats')}
        </button>
        {[
          ['production', t('精细排版', 'Precision layout')],
          ['zones', t('独立区域与分栏', 'Regions and lanes')],
          ['form', t('套表', 'Form layout')],
          ['child', t('嵌套子报表', 'Nested report')],
          ['keys', t('快捷键', 'Shortcuts')],
        ].map(([id, text]) => (
          <button
            key={id}
            className={btn + ' aria-expanded:bg-blue-100'}
            aria-expanded={mode === id}
            onClick={() => set(mode === id ? '' : id)}
          >
            {text}
          </button>
        ))}
      </div>
      {mode && (
        <div className="flex flex-wrap items-center gap-2 bg-slate-50 px-3 py-3">
          {mode === 'production' && <GridProduction doc={doc} areas={areas} run={run} />}
          {mode === 'zones' && (
            <>
              <label>
                {t('栏数', 'Lanes')}
                <select
                  className={input}
                  value={lanes}
                  onChange={(e) => count(Number(e.target.value))}
                >
                  {Array.from({ length: 8 }, (_, i) => (
                    <option key={i}>{i + 1}</option>
                  ))}
                </select>
              </label>
              {lanes > 1 && (
                <label>
                  {t('每栏复制末级表头行数', 'Repeat bottom header rows per lane')}
                  <select
                    className={input}
                    value={Math.min(copies, g.repeatHeaderRows)}
                    onChange={(e) => copy(+e.target.value)}
                  >
                    {Array.from({ length: g.repeatHeaderRows + 1 }, (_, i) => (
                      <option key={i}>{i}</option>
                    ))}
                  </select>
                </label>
              )}
              <select
                aria-label={t('排列顺序', 'Flow')}
                className={input}
                value={flow}
                onChange={(e) => order(e.target.value as GridRegion['flow'])}
              >
                <option value="down">{t('先纵后横', 'Down first')}</option>
                <option value="across">{t('先横后纵', 'Across first')}</option>
              </select>
              <button
                className={btn}
                onClick={() =>
                  run((d) => {
                    for (const a of areas)
                      defineRegion(
                        d.layout,
                        rectangle(a.start, a.end),
                        lanes,
                        flow,
                        uid(),
                        lanes > 1 ? Math.min(copies, g.repeatHeaderRows) : 0,
                      );
                  })
                }
              >
                {t('应用独立区域', 'Apply regions')}
              </button>
              <span>
                {t(
                  '并排分栏需同时选中首尾行对齐的区域。各区独立扩展，区内动态行需同键。先设置重复标题行，再指定每栏复制行数。',
                  'Select aligned ranges together. Each expands independently with matching keys inside a range. Set repeating headers before choosing rows to copy.',
                )}
              </span>
              {zones.map((z, i) => {
                const a = { start: { r: z.top, c: z.left }, end: { r: z.bottom, c: z.right } };
                const parallel =
                  z.lanes > 1 &&
                  z.top !== z.bottom &&
                  zones.some(
                    (other) =>
                      other.id !== z.id && other.top === z.top && other.bottom === z.bottom,
                  );
                return (
                  <div key={z.id} className="rounded border border-teal-300 bg-teal-50">
                    <button
                      className="p-1"
                      onClick={() => {
                        chooseArea(a);
                        count(z.lanes);
                        order(z.flow);
                        copy(z.laneHeaderRows ?? 0);
                      }}
                    >
                      {label(a)} · {z.lanes} {t('栏', 'lanes')}
                    </button>
                    <button
                      aria-label={
                        (parallel
                          ? t('解除并排分栏 ', 'Unlink parallel lanes ')
                          : t('移除区域 ', 'Remove region ')) +
                        (i + 1)
                      }
                      className="px-2"
                      onClick={() =>
                        run((d) => {
                          d.layout.regions = d.layout.regions!.filter((r) =>
                            parallel
                              ? r.firstRow !== z.firstRow || r.lastRow !== z.lastRow
                              : r.id !== z.id,
                          );
                        })
                      }
                    >
                      {parallel ? t('整组解除', 'Unlink all') : '×'}
                    </button>
                  </div>
                );
              })}
            </>
          )}
          {mode === 'child' && (
            <Child key={address(s.start) + cell?.id} doc={doc} p={s.start} run={run} />
          )}
          {mode === 'form' && (
            <>
              <span>
                {t(
                  '按住 Ctrl / ⌘ 拖选多个矩形，分别合并成独立栏位。保留左上格，已有内容冲突会撤销整次操作。',
                  'Ctrl / ⌘ drag rectangles to create separate fields. Keep top left values. Conflicts cancel the operation.',
                )}
              </span>
              <button
                className={btn}
                onClick={() =>
                  run((d) => {
                    const coords = new Coordinates(d.layout);
                    for (const a of areas) {
                      const { top: r, left: c, bottom, right } = rectangle(a.start, a.end);
                      if (!coords.get({ r, c }))
                        write(d.layout, { r, c }, { kind: 'text', text: ' ' }, coords);
                      if (bottom !== r || right !== c) merge(d.layout, a);
                    }
                    paint(d, areas, { border: 'all', wrap: true });
                  })
                }
              >
                {t('生成套表栏位', 'Create form fields')}
              </button>
            </>
          )}
          {mode === 'keys' && (
            <p>
              {t(
                'Ctrl / ⌘ + 单击或拖选追加区域 · Shift + 方向键扩选 · A 全选 · B 粗体 · D 向下填充 · R 向右填充 · Z / Y 撤销与重做（均配合 Ctrl / ⌘） · F2 编辑 · F4 切换引用 · Tab 换格 · Esc 取消 · 拖动右下角填充柄复制选区',
                'Ctrl / ⌘ + click or drag adds ranges. Shift + arrows extend. Ctrl / ⌘ + A select all, B bold, D fill down, R fill right, Z / Y undo / redo. F2 edit, F4 cycle references, Tab move, Esc cancel. Drag the corner to fill.',
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
