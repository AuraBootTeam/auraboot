import {
  Type,
  PanelsTopLeft,
  ChartColumn,
  Table,
  TableProperties,
  Grid2X2,
  Barcode,
  Stamp,
  BetweenHorizontalStart,
} from 'lucide-react';
import { blockSources } from './outputPolicy';
import { EntryDesigner } from './grid/EntryDesigner';
import { HeaderDesigner, HeaderPreview } from './ProductionTools';
import { datasetCaption } from './datasetCaption';
import { Studio, StudioTools } from './Studio';
import { StudioPreview, useTrialParameters } from './StudioPreview';
import type { Journal } from './history';
import { HistoryMenu } from './HistoryMenu';
import { ChartDesigner } from './charts/ChartDesigner';
import { PanelDesigner } from './panel/PanelDesigner';
import { PanelContext, PanelFields } from './panel/Panel';
import { submitValues } from './panel/engine';
import { DataModel } from './DataModel';
import { useContext, useState } from 'react';
import { buttonClass as btn, inputClass as input, useLabel } from './grid/GridSetup';
import { RuntimePanel } from './grid/RuntimePanel';
import { Sheet, type Plan } from './grid/PaperPanel';
import { ParameterFields } from './grid/TrialPanel';
import { makeBlock, series, tableColumn } from './blockCommands';
import { uid } from './grid/commands';
import type { Block, BlockReport, Measure } from './report';

type Kind = Block['kind'];
const icons = {
  richText: Type,
  cards: PanelsTopLeft,
  chart: ChartColumn,
  table: Table,
  groupedTable: TableProperties,
  crossTab: Grid2X2,
  barcode: Barcode,
  watermark: Stamp,
  pageBreak: BetweenHorizontalStart,
};
export function BlockEditor({
  doc,
  journal,
  stored,
}: {
  doc: BlockReport;
  journal: Journal;
  stored?: { pid: string; revision: number };
}) {
  const t = useLabel();
  const studio = useContext(Studio);
  const names: Record<Kind, string> = {
    richText: t('文本', 'Text'),
    cards: t('指标卡', 'Cards'),
    chart: t('图表', 'Chart'),
    table: t('明细表', 'Detail'),
    groupedTable: t('分组表', 'Groups'),
    crossTab: t('交叉表', 'Pivot'),
    barcode: t('条码', 'Barcode'),
    watermark: t('水印', 'Watermark'),
    pageBreak: t('分页符', 'Page break'),
  };
  const list = doc.layout.blocks;
  const sources = blockSources(doc);
  const [override, overrideForRun] = useState<string | null>(null);
  const choices = sources.map((s) => (
    <option key={s.id} value={s.id}>
      {s.label}
    </option>
  ));
  const [insertion, indicate] = useState<number>();
  const [selected, select] = useState(list[0]?.id);
  const { past, future } = journal.log;
  const { ctx, plain, setParams, params } = useTrialParameters(doc, stored);
  const [inline, writeInline] = useState<string>();
  const block = list.find((b) => b.id === selected) ?? list[0];
  const index = list.indexOf(block);
  function change(next: BlockReport) {
    journal.commit(doc, next);
  }
  function move(delta: number) {
    journal.move(doc, delta);
  }
  function commit(blocks: Block[]) {
    change({ ...doc, layout: { kind: 'block', blocks } });
  }
  function place(b: Block, at: number) {
    const next = list.filter((x) => x.id !== b.id);
    next.splice(at, 0, b);
    select(b.id);
    commit(next);
    requestAnimationFrame(() =>
      document.getElementById('block-source-' + b.id)?.scrollIntoView?.({ block: 'nearest' }),
    );
  }
  function update(b: Block) {
    commit(list.map((x) => (x.id === block.id ? b : x)));
  }
  function bindField(key: string, at: number) {
    const [ds, field] = key.split(':');
    const dataset = doc.datasets.find((d) => d.id === ds);
    if (!dataset?.fields.some((f) => f.id === field)) return;
    const column = tableColumn(dataset, field);
    const target = list[at];
    if (target?.kind === 'table' && target.dataset === ds) {
      select(target.id);
      if (!target.columns.some((x) => x.field === field))
        commit(
          list.map((x) => (x === target ? { ...target, columns: [...target.columns, column] } : x)),
        );
    } else {
      const next = makeBlock(doc, 'table', dataset);
      if (next.kind === 'table') place({ ...next, columns: [column], totals: [] }, at + 1);
    }
  }
  function insertionIndex(event: React.DragEvent, index: number) {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY > rect.top + rect.height / 2 ? index + 1 : index;
  }
  function drop(event: React.DragEvent, at: number) {
    indicate(undefined);
    event.preventDefault();
    event.stopPropagation();
    const field = event.dataTransfer.getData('application/x-block-field');
    if (field) return bindField(field, at);
    const kind = event.dataTransfer.getData('application/x-block-kind') as Kind;
    const from = list.findIndex(
      (b) => b.id === event.dataTransfer.getData('application/x-block-id'),
    );
    if (from >= 0) {
      const next = from < at ? at - 1 : at;
      if (next !== from) place(list[from], next);
    } else if (
      Object.hasOwn(names, kind) &&
      !(kind === 'watermark' && list.some((x) => x.kind === kind))
    )
      place(makeBlock(doc, kind), at);
  }
  function canvasStyle(b: Block) {
    const s = b.kind !== 'pageBreak' && doc.styles.find((s) => s.id === b.style);
    if (!s) return;
    const edge = '1px solid currentColor';
    return {
      backgroundColor: s.fill,
      color: s.color,
      fontSize: s.fontPt ? s.fontPt + 'pt' : undefined,
      fontWeight: s.bold ? 700 : 400,
      textAlign: s.align,
      whiteSpace: s.wrap ? ('pre-wrap' as const) : undefined,
      border: s.border === 'all' ? edge : undefined,
      borderBottom: s.border === 'bottom' ? edge : undefined,
      borderTop: s.border === 'top' ? edge : undefined,
    };
  }
  function summary(b: Block) {
    if (b.kind === 'richText') return b.runs.map((r) => r.text).join('');
    if (b.kind === 'watermark') return b.text;
    if (b.kind === 'barcode') return b.symbology.toUpperCase();
    if (b.kind === 'pageBreak') return '· · ·';
    const fields = doc.datasets.find((d) => d.id === b.dataset)?.fields ?? [];
    const field = (id: string) => fields.find((f) => f.id === id)?.label;
    if (b.kind === 'table') return t('请绑定字段', 'Bind columns');
    const metrics = (b.kind === 'chart' ? b.series.map((s) => s.measure) : b.measures).map(
      (id) => doc.measures.find((m) => m.id === id)?.label,
    );
    const dims =
      b.kind === 'chart'
        ? [field(b.category)]
        : b.kind === 'crossTab'
          ? [b.rows.map(field).join('/') + ' × ' + b.columns.map(field).join('/')]
          : b.kind === 'groupedTable'
            ? b.groups.map((g) => field(g.field))
            : [];
    return [...dims, ...metrics].join('    │    ');
  }
  return (
    <PanelContext.Provider value={doc.panel ? ctx : null}>
      <>
        <StudioTools
          doc={doc}
          journal={journal}
          move={move}
          label={
            block ? index + 1 + ' / ' + list.length + ' · ' + names[block.kind] : t('区块', 'Block')
          }
          bind={(key) => bindField(key, index)}
        >
          {block && (
            <>
              {block.kind !== 'pageBreak' && (
                <label>
                  {t('区块样式', 'Block style')}{' '}
                  <select
                    className={input}
                    value={block.style ?? ''}
                    onChange={(e) => update({ ...block, style: e.target.value || undefined })}
                  >
                    <option value="">{t('默认', 'Default')}</option>
                    {doc.styles.map((s, i) => (
                      <option key={s.id} value={s.id}>
                        {t('样式', 'Style')} {i + 1} · {s.fontPt ?? 11} pt {s.bold ? 'B' : ''}{' '}
                        {s.fill}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button
                aria-label={t('向上移动', 'Move up')}
                className={btn}
                disabled={!index}
                onClick={() => place(block, index - 1)}
              >
                {t('上移区块', 'Move block up')}
              </button>
              <button
                className={btn}
                disabled={index === list.length - 1}
                onClick={() => place(block, index + 1)}
              >
                {t('下移区块', 'Move block down')}
              </button>
              <button
                className={btn}
                disabled={block.kind === 'watermark'}
                onClick={() => place({ ...block, id: uid() }, index + 1)}
              >
                {t('创建副本', 'Duplicate block')}
              </button>
            </>
          )}
        </StudioTools>
        <StudioPreview doc={doc} params={params} invalid={ctx.invalid}>
          {doc.panel ? (
            <PanelFields ctx={ctx} />
          ) : (
            <ParameterFields
              available={doc.parameters.filter((p) => p.input === 'user')}
              params={plain}
              setParams={setParams}
            />
          )}
        </StudioPreview>
        <section
          data-testid="block-editor"
          className="overflow-hidden rounded-xl border bg-white text-sm text-slate-700"
        >
          <ChartDesigner doc={doc} apply={(patch) => change({ ...doc, ...patch })} />
          <EntryDesigner
            doc={doc}
            editing={false}
            run={(mutate) => {
              const next = structuredClone(doc);
              mutate(next);
              change(next);
              return true;
            }}
          />
          <PanelDesigner doc={doc} apply={(patch) => change({ ...doc, ...patch })} />
          {doc.panel && <PanelFields ctx={ctx} />}
          <DataModel doc={doc} apply={(patch) => change({ ...doc, ...patch })} />
          <div className="flex flex-wrap items-center gap-2 border-b p-3">
            <strong className="mr-auto">
              {t('区块设计', 'Block design')} · {list.length}
            </strong>
            <label>
              {t('模板默认合计列', 'Template subtotal column')}
              <select
                data-testid="subtotal-source"
                className={input}
                value={doc.page.subtotalSource ?? ''}
                onChange={(e) => {
                  overrideForRun(null);
                  change({
                    ...doc,
                    page: { ...doc.page, subtotalSource: e.target.value || undefined },
                  });
                }}
              >
                <option value="">{t('无', 'None')}</option>
                {doc.page.subtotalSource &&
                  !sources.some((s) => s.id === doc.page.subtotalSource) && (
                    <option disabled value={doc.page.subtotalSource}>
                      {t('来源已失效', 'Invalid source')}
                    </option>
                  )}
                {choices}
              </select>
            </label>
            <label>
              {t('每页明细上限', 'Details per page')}{' '}
              <input
                className={input + ' w-24'}
                type="number"
                min="0"
                max="100000"
                value={doc.page.maxDataRows}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isInteger(n) && n >= 0 && n <= 100000)
                    change({ ...doc, page: { ...doc.page, maxDataRows: n } });
                }}
              />
            </label>
            <select
              className={input}
              aria-label={t('纸张方向', 'Orientation')}
              value={doc.page.orientation}
              onChange={(e) =>
                change({
                  ...doc,
                  page: {
                    ...doc.page,
                    orientation: e.target.value === 'portrait' ? 'portrait' : 'landscape',
                  },
                })
              }
            >
              <option value="portrait">{t('纵向', 'Portrait')}</option>
              <option value="landscape">{t('横向', 'Landscape')}</option>
            </select>
            {!studio && (
              <>
                {' '}
                <button
                  className={btn}
                  data-report-command="undo"
                  disabled={!past.length}
                  onClick={() => move(-1)}
                >
                  {t('撤销', 'Undo')}
                </button>
                <button
                  className={btn}
                  data-report-command="redo"
                  disabled={!future.length}
                  onClick={() => move(1)}
                >
                  {t('重做', 'Redo')}
                </button>
              </>
            )}{' '}
            <HistoryMenu log={journal.log} move={move} />
          </div>
          <div className="design-stage block-stage grid lg:grid-cols-[140px_minmax(0,1fr)_280px]">
            <div data-testid="block-library" className="flex flex-wrap gap-2 p-3 lg:flex-col">
              <h3>{t('组件库', 'Components')}</h3>
              {(Object.keys(names) as Kind[]).map((k) => {
                const Icon = icons[k];
                return (
                  <button
                    key={k}
                    className={btn}
                    data-testid={'add-' + k}
                    disabled={k === 'watermark' && list.some((b) => b.kind === k)}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('application/x-block-kind', k)}
                    onClick={() => place(makeBlock(doc, k), list.length)}
                  >
                    <Icon size={18} aria-hidden />
                    {names[k]}
                  </button>
                );
              })}
              <h3>
                {t('页面大纲', 'Page outline')} · {list.length}
              </h3>
              {list.map((item, i) => (
                <button
                  key={item.id}
                  className="design-outline"
                  aria-current={item === block}
                  onClick={() => {
                    select(item.id);
                    document.getElementById('block-source-' + item.id)?.focus();
                  }}
                >
                  <span>{String(i + 1).padStart(2, '0')}</span>
                  {('title' in item && item.title) || names[item.kind]}
                </button>
              ))}
            </div>
            <div
              className="design-paper max-h-[650px] space-y-3 overflow-auto bg-slate-100 p-5"
              onDragEnd={() => indicate(undefined)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) indicate(undefined);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                indicate(list.length);
              }}
              onDrop={(e) => drop(e, list.length)}
            >
              {list.map((b, i) =>
                b.kind !== 'pageBreak' && inline === b.id && b === block ? (
                  <section
                    className="space-y-2 rounded-lg border border-blue-500 p-3"
                    key={b.id}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' || (e.key === 'Enter' && e.ctrlKey)) {
                        e.stopPropagation();
                        writeInline(undefined);
                        requestAnimationFrame(() =>
                          document.getElementById('block-source-' + b.id)?.focus(),
                        );
                      }
                    }}
                  >
                    <input
                      className={input + ' w-full'}
                      ref={(el) => {
                        if (el && !el.dataset.ready) {
                          el.dataset.ready = 'yes';
                          el.focus();
                        }
                      }}
                      aria-label={t('画布标题', 'Canvas title')}
                      placeholder={names[b.kind]}
                      value={b.title ?? ''}
                      onChange={(e) => update({ ...b, title: e.target.value || undefined })}
                    />
                    {b.kind === 'richText' &&
                      b.runs.map((r, j) => (
                        <textarea
                          key={j}
                          className={input + ' w-full'}
                          aria-label={t('画布正文', 'Canvas text') + ' ' + (j + 1)}
                          value={r.text}
                          onChange={(e) =>
                            update({
                              ...b,
                              runs: b.runs.map((run, k) =>
                                k === j ? { ...run, text: e.target.value } : run,
                              ),
                            })
                          }
                        />
                      ))}
                    <button className={btn} onClick={() => writeInline(undefined)}>
                      {t('完成编辑', 'Done editing')}
                    </button>
                  </section>
                ) : (
                  <button
                    key={b.id}
                    id={'block-source-' + b.id}
                    data-testid={'canvas-' + b.kind}
                    aria-pressed={b === block}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                    title={
                      b.kind === 'pageBreak'
                        ? t('Alt + ↑ / ↓ 移动区块', 'Alt + ↑ / ↓ to move block')
                        : t(
                            '双击或 F2 编辑 · Alt + ↑ / ↓ 移动区块',
                            'Double click or F2 to edit · Alt + ↑ / ↓ to move block',
                          )
                    }
                    className={
                      'block w-full cursor-grab rounded-lg border bg-white p-4 text-left shadow-sm ' +
                      (b === block ? 'border-blue-500 ring-2 ring-blue-100' : 'border-slate-200')
                    }
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('application/x-block-id', b.id)}
                    data-insert={
                      insertion === i
                        ? 'before'
                        : insertion === list.length && i === list.length - 1
                          ? 'after'
                          : undefined
                    }
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      indicate(
                        e.dataTransfer.types.includes('application/x-block-field')
                          ? undefined
                          : insertionIndex(e, i),
                      );
                    }}
                    onDrop={(e) =>
                      drop(
                        e,
                        e.dataTransfer.types.includes('application/x-block-field')
                          ? i
                          : insertionIndex(e, i),
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.shiftKey) return;
                      const at =
                        e.key === 'ArrowDown'
                          ? i + 1
                          : e.key === 'ArrowUp'
                            ? i - 1
                            : e.key === 'Home'
                              ? 0
                              : e.key === 'End'
                                ? list.length - 1
                                : undefined;
                      if (at === undefined) return;
                      e.preventDefault();
                      if (!list[at] || at === i) return;
                      const target = e.altKey ? b : list[at];
                      if (e.altKey) place(b, at);
                      else select(target.id);
                      requestAnimationFrame(() =>
                        document.getElementById('block-source-' + target.id)?.focus(),
                      );
                    }}
                    onDoubleClick={() => {
                      if (b.kind !== 'pageBreak') writeInline(b.id);
                    }}
                    onKeyDownCapture={(e) => {
                      if (e.key === 'F2' && b.kind !== 'pageBreak') {
                        e.preventDefault();
                        select(b.id);
                        writeInline(b.id);
                      }
                    }}
                    onClick={() => select(b.id)}
                  >
                    <span className="text-xs font-medium text-blue-700">
                      {String(i + 1).padStart(2, '0')}　{names[b.kind]}　{'title' in b && b.title}
                    </span>
                    {b.kind !== 'pageBreak' && b.breakBefore && (
                      <span className="block border-t border-dashed text-xs">
                        {t('从新页开始', 'New page')}
                      </span>
                    )}
                    {b.kind !== 'pageBreak' && b.keepTogether && (
                      <small>{t('尽量同页', 'Keep together')}</small>
                    )}
                    <span
                      style={canvasStyle(b)}
                      className="mt-2 block font-medium break-words whitespace-pre-wrap"
                    >
                      {b.kind === 'table' && b.columns.length > 0 ? (
                        <HeaderPreview columns={b.columns} />
                      ) : (
                        summary(b)
                      )}
                    </span>
                  </button>
                ),
              )}
              <p className="py-4 text-center text-xs text-slate-500">
                {t(
                  '拖放插入，点击组件追加，Alt + ↑ / ↓ 调整顺序',
                  'Drop to insert, click to append, Alt + ↑ / ↓ to reorder',
                )}
              </p>
            </div>
            {block && (
              <aside
                data-testid="report-properties"
                className="max-h-[650px] space-y-3 overflow-auto p-3"
              >
                <h3 className="sticky top-0 z-10 border-b bg-white py-2 text-xs font-semibold text-blue-800">
                  {t('区块', 'Block')} {index + 1} · {names[block.kind]}
                </h3>
                <div className="flex gap-1">
                  <button
                    aria-label={t('向上移动', 'Move up')}
                    className={btn}
                    disabled={!index}
                    onClick={() => place(block, index - 1)}
                  >
                    ↑
                  </button>
                  <button
                    className={btn}
                    aria-label={t('向下移动', 'Move down')}
                    disabled={index === list.length - 1}
                    onClick={() => place(block, index + 1)}
                  >
                    ↓
                  </button>
                  <button
                    className={btn}
                    disabled={block.kind === 'watermark'}
                    onClick={() => place({ ...block, id: uid() }, index + 1)}
                  >
                    {t('复制', 'Copy')}
                  </button>
                  <button
                    className={btn}
                    disabled={list.length === 1}
                    onClick={() => commit(list.filter((x) => x !== block))}
                  >
                    {t('删除', 'Delete')}
                  </button>
                </div>

                <Inspector
                  doc={doc}
                  b={block}
                  set={update}
                  metric={(m) =>
                    change({ ...doc, measures: doc.measures.map((x) => (x.id === m.id ? m : x)) })
                  }
                />
              </aside>
            )}
          </div>
        </section>
        {stored && (
          <>
            {!doc.panel && (
              <ParameterFields
                available={doc.parameters.filter((p) => p.input === 'user')}
                params={plain}
                setParams={setParams}
              />
            )}
            <label>
              {t('本次运行合计列', 'Subtotal for this run')}
              <select
                className={input}
                value={override ?? '@default'}
                onChange={(e) =>
                  overrideForRun(e.target.value === '@default' ? null : e.target.value)
                }
              >
                <option value="@default">{t('跟随模板', 'Use template')}</option>
                <option value="">{t('无', 'None')}</option>
                {choices}
              </select>
            </label>
            <RuntimePanel
              input={{
                ...stored,
                parameters: submitValues(params, doc.panel),
                options: { version: 1, sliceMm: 0, repeatColumns: 0, contribution: override },
              }}
              render={(plan: Plan) => <Sheet plan={plan} page={plan.pages[0]} />}
            />
          </>
        )}
      </>
    </PanelContext.Provider>
  );
}

function Inspector({
  doc,
  b,
  set,
  metric,
}: {
  doc: BlockReport;
  b: Block;
  set: (b: Block) => void;
  metric: (m: Measure) => void;
}) {
  const t = useLabel();
  if (b.kind === 'pageBreak') return null;
  const ds = 'dataset' in b ? doc.datasets.find((d) => d.id === b.dataset) : undefined;
  const measures = doc.measures.filter((m) => m.dataset === ds?.id);
  const check = (label: string, on: boolean, fn: (v: boolean) => void) => (
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={on} onChange={(e) => fn(e.target.checked)} />
      {label}
    </label>
  );
  const edit = (label: string, value: string, fn: (v: string) => void) => (
    <label className="block">
      {label}
      <input className={input + ' w-full'} value={value} onChange={(e) => fn(e.target.value)} />
    </label>
  );
  const fields = (label: string, ids: string[], fn: (a: string[]) => void) => (
    <fieldset>
      <legend className="font-medium">{label}</legend>
      {ds?.fields.map((f) => (
        <div key={f.id}>
          {check(f.label, ids.includes(f.id), (v) =>
            fn(v ? [...ids, f.id] : ids.filter((id) => id !== f.id)),
          )}
        </div>
      ))}
    </fieldset>
  );
  return (
    <>
      {edit(t('区块标题', 'Block title'), b.title ?? '', (title) =>
        set({ ...b, title: title || undefined }),
      )}
      {b.kind === 'richText' &&
        b.runs.map((r, i) => (
          <div key={i}>
            {edit(t('正文', 'Text content'), r.text, (text) =>
              set({ ...b, runs: b.runs.map((x, j) => (i === j ? { ...x, text } : x)) }),
            )}
          </div>
        ))}
      {b.kind === 'watermark' &&
        edit(t('水印文字', 'Watermark text'), b.text, (text) => set({ ...b, text }))}
      {b.kind === 'barcode' && (
        <>
          <select
            className={input}
            value={b.symbology}
            onChange={(e) => set({ ...b, symbology: e.target.value as typeof b.symbology })}
          >
            {['code128', 'code39', 'ean13', 'ean8', 'upc', 'itf14', 'qr'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          {b.value.kind === 'literal' &&
            edit(t('编码内容', 'Barcode value'), String(b.value.value), (value) =>
              set({ ...b, value: { kind: 'literal', value } }),
            )}
        </>
      )}
      {ds && (
        <select
          className={input + ' w-full'}
          title={datasetCaption(ds, doc.datasets.indexOf(ds), t)}
          aria-label={t('绑定数据集', 'Dataset')}
          value={ds.id}
          onChange={(e) => {
            const next = makeBlock(
              doc,
              b.kind,
              doc.datasets.find((d) => d.id === e.target.value),
            );
            if ('dataset' in next)
              set({
                ...next,
                id: b.id,
                title: b.title,
                style: b.style,
                breakBefore: b.breakBefore,
                keepTogether: b.keepTogether,
              });
          }}
        >
          {doc.datasets.map((d, i) => (
            <option key={d.id} value={d.id}>
              {datasetCaption(d, i, t)}
            </option>
          ))}
        </select>
      )}
      {b.kind === 'cards' && (
        <label>
          {t('卡片列数', 'Columns')}{' '}
          <input
            type="number"
            className={input}
            min={1}
            max={6}
            value={b.columns}
            onChange={(e) => set({ ...b, columns: Number(e.target.value) })}
          />
        </label>
      )}
      {b.kind === 'table' && (
        <details data-testid="table-geometry" className="min-w-0">
          <summary className="cursor-pointer py-2 font-medium">
            {t('分级表头与列宽', 'Grouped header and widths')}
          </summary>
          <HeaderDesigner
            key={JSON.stringify([b.id, b.columns])}
            columns={b.columns}
            whole
            apply={(next) => {
              set({ ...b, columns: b.columns.map((col, i) => ({ ...col, ...next[i] })) });
              return true;
            }}
          />
        </details>
      )}
      {b.kind === 'table' &&
        fields(
          t('显示字段', 'Fields'),
          b.columns.map((c) => c.field),
          (a) =>
            set({
              ...b,
              columns: a.map(
                (field) => b.columns.find((c) => c.field === field) ?? tableColumn(ds!, field),
              ),
            }),
        )}
      {b.kind === 'groupedTable' &&
        fields(
          t('分组层次', 'Groups'),
          b.groups.map((g) => g.field),
          (a) =>
            set({
              ...b,
              groups: a.map(
                (field) => b.groups.find((g) => g.field === field) ?? { field, subtotal: true },
              ),
            }),
        )}
      {b.kind === 'groupedTable' &&
        b.groups.map((g, i) => (
          <div className="border-l-2 pl-2" key={g.field}>
            <strong>{ds?.fields.find((f) => f.id === g.field)?.label}</strong>
            {check(t('显示小计', 'Show subtotal'), g.subtotal, (subtotal) =>
              set({ ...b, groups: b.groups.map((x, j) => (i === j ? { ...x, subtotal } : x)) }),
            )}
            {check(t('组后分页', 'Break after group'), !!g.breakAfter, (breakAfter) =>
              set({ ...b, groups: b.groups.map((x, j) => (i === j ? { ...x, breakAfter } : x)) }),
            )}
          </div>
        ))}
      {b.kind === 'crossTab' && (
        <>
          {fields(t('行维度', 'Rows'), b.rows, (rows) => set({ ...b, rows }))}
          {fields(t('列维度', 'Columns'), b.columns, (columns) => set({ ...b, columns }))}
          {check(t('行合计', 'Row totals'), b.rowTotals, (rowTotals) => set({ ...b, rowTotals }))}
          {check(t('列合计', 'Column totals'), b.columnTotals, (columnTotals) =>
            set({ ...b, columnTotals }),
          )}
        </>
      )}
      {b.kind === 'chart' && (
        <>
          <select
            className={input}
            aria-label={t('分类', 'Category')}
            value={b.category}
            onChange={(e) => set({ ...b, category: e.target.value })}
          >
            {ds?.fields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
          <select
            className={input}
            aria-label={t('图表类型', 'Shape')}
            value={b.shape}
            onChange={(e) => {
              const shape = e.target.value as typeof b.shape;
              const slice = shape === 'pie' || shape === 'donut';
              set({
                ...b,
                shape,
                series: (slice ? b.series.slice(0, 1) : b.series).map((s) => ({
                  ...s,
                  mark: slice ? 'slice' : 'bar',
                  axis: 'left',
                })),
              });
            }}
          >
            {['cartesian', 'horizontalBar', 'pie', 'donut'].map((x, i) => (
              <option key={x} value={x}>
                {t(['组合图', '条形图', '饼图', '环图'][i], x)}
              </option>
            ))}
          </select>
          <label className="block">
            {t('图高（毫米）', 'Height (mm)')}{' '}
            <input
              className={input}
              type="number"
              min={10}
              max={500}
              value={b.heightMm}
              onChange={(e) => set({ ...b, heightMm: Number(e.target.value) })}
            />
          </label>
          {check(t('显示图例', 'Legend'), b.legend, (legend) => set({ ...b, legend }))}
        </>
      )}
      {ds && (
        <fieldset className="space-y-2 border-t">
          <legend>
            {b.kind === 'table' ? t('合计指标', 'Totals') : t('绑定指标', 'Measures')}
          </legend>
          {measures.some((m) => m.kind === 'aggregate') && (
            <p className="text-xs text-slate-500">
              {t(
                '聚合方式会影响引用同一指标的所有区块。',
                'Aggregation applies to every block using this measure.',
              )}
            </p>
          )}
          {measures.map((m) => {
            const ids =
              'measures' in b
                ? b.measures
                : b.kind === 'table'
                  ? b.totals
                  : b.kind === 'chart'
                    ? b.series.map((s) => s.measure)
                    : [];
            const s = b.kind === 'chart' ? b.series.find((x) => x.measure === m.id) : undefined;
            return (
              <div key={m.id} className="flex flex-wrap items-center gap-1">
                {check(m.label, ids.includes(m.id), (on) => {
                  const next = on ? [...ids, m.id] : ids.filter((id) => id !== m.id);
                  if (b.kind !== 'table' && !next.length) return;
                  if ('measures' in b) set({ ...b, measures: next });
                  if (b.kind === 'table') set({ ...b, totals: next });
                  if (b.kind === 'chart')
                    set({
                      ...b,
                      series: ['pie', 'donut'].includes(b.shape)
                        ? [{ ...series(m.id, 0), mark: 'slice' }]
                        : next.map(
                            (id, i) => b.series.find((x) => x.measure === id) ?? series(id, i),
                          ),
                    });
                })}
                {m.kind === 'aggregate' && (
                  <select
                    className={input}
                    aria-label={t('全局聚合方式', 'Global aggregation') + m.label}
                    value={m.op}
                    onChange={(e) => metric({ ...m, op: e.target.value as typeof m.op })}
                  >
                    {Object.entries({
                      sum: t('求和', 'Sum'),
                      avg: t('平均', 'Average'),
                      min: t('最小', 'Minimum'),
                      max: t('最大', 'Maximum'),
                      count: t('计数', 'Count'),
                    }).map(([op, label]) => (
                      <option key={op} value={op}>
                        {label}
                      </option>
                    ))}
                  </select>
                )}
                {s && b.kind === 'chart' && (
                  <>
                    <input
                      aria-label={t('系列颜色', 'Series color') + m.label}
                      type="color"
                      value={s.color}
                      onChange={(e) =>
                        set({
                          ...b,
                          series: b.series.map((x) =>
                            x === s ? { ...x, color: e.target.value.toUpperCase() } : x,
                          ),
                        })
                      }
                    />
                    {b.shape === 'cartesian' &&
                      check(t('右轴', 'Right axis'), s.axis === 'right', (right) =>
                        set({
                          ...b,
                          series: b.series.map((x) =>
                            x === s ? { ...x, axis: right ? 'right' : 'left' } : x,
                          ),
                        }),
                      )}
                    {b.shape === 'cartesian' && (
                      <select
                        className={input}
                        aria-label={t('系列类型', 'Series mark') + m.label}
                        value={s.mark}
                        onChange={(e) =>
                          set({
                            ...b,
                            series: b.series.map((x) =>
                              x === s ? { ...x, mark: e.target.value as typeof s.mark } : x,
                            ),
                          })
                        }
                      >
                        {Object.entries({
                          bar: t('柱形', 'Bar'),
                          line: t('折线', 'Line'),
                          area: t('面积', 'Area'),
                        }).map(([mark, label]) => (
                          <option key={mark} value={mark}>
                            {label}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </fieldset>
      )}
      {'grandTotal' in b && (
        <>
          {check(t('总计', 'Grand total'), b.grandTotal, (grandTotal) => set({ ...b, grandTotal }))}
          {check(t('跨页重复表头', 'Repeat header'), b.repeatHeader, (repeatHeader) =>
            set({ ...b, repeatHeader }),
          )}
        </>
      )}
      {check(t('另起一页', 'Start new page'), !!b.breakBefore, (breakBefore) =>
        set({ ...b, breakBefore }),
      )}
      {check(t('尽量同页', 'Keep together'), !!b.keepTogether, (keepTogether) =>
        set({ ...b, keepTogether }),
      )}
    </>
  );
}
