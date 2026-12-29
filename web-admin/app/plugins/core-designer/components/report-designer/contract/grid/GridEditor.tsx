import { StudioTools } from '../Studio';
import { windowLabel } from '../windowLabel';
import type { Journal } from '../history';
import { HistoryMenu } from '../HistoryMenu';
import { ChartAnchor } from './ChartAnchor';
import { GridChartEditor } from './GridChartEditor';
import {
  mountChart,
  arrangeCharts,
  chartStack,
  stackCharts,
  type ChartArrangement,
} from './gridChart';
import { ChartDesigner } from '../charts/ChartDesigner';
import { PanelDesigner } from '../panel/PanelDesigner';
import { AnalysisSetup } from './AnalysisPanel';
import { BookTabs } from './BookTabs';
import { view } from './workbook';
import { SheetTools } from './SheetTools';
import { frames, inside } from './regions';
import { paint, extendArea, type Brush } from './sheet';
import { EntryDesigner } from './EntryDesigner';
import { ProfessionalPanel } from './ProfessionalPanel';
import { link, cycleReference, candidates, type Side } from './professional';
import { DataModel, DetailBinding } from '../DataModel';
import { localTrial, type Snapshot } from './localTrial';
import { formatDecimal } from '../CalendarPreview';
import { TrialPanel } from './TrialPanel';
import { type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, GripVertical, X } from 'lucide-react';
import type { CellGridReport, Cell } from '../report';
import { GridError, Coordinates, address, columnName, rectangle, type Point } from './coordinates';
import {
  change,
  clear,
  fill,
  merge,
  mergeSlots,
  paste,
  selection,
  track,
  write,
  type Selection,
  type Edit,
} from './commands';
import { formulaText, functions, parseFormula } from './language';
import { GridProperties, bindings } from './GridProperties';
import { buttonClass, inputClass, useLabel } from './GridSetup';

type Props = {
  formulaHint?: string;
  stored?: { pid: string; revision: number };
  doc: CellGridReport;
  busy: boolean;
  initialInput?: import('../draftBackup').PendingInput;
  onDraft: (input?: import('../draftBackup').PendingInput) => void;
  journal: Journal;
  focusRequest: { id: string; focus: boolean; rule?: number };
  code: string;
};
const origin = { r: 0, c: 0 };

export function GridEditor({
  stored,
  doc: source,
  busy,
  onDraft,
  initialInput,
  journal,
  focusRequest,
  code,
  formulaHint,
}: Props) {
  const t = useLabel();
  const [position, setPosition] = useState<number | undefined>(initialInput?.position);
  const doc = useMemo(() => view(source, position), [source, position]);
  const grid = doc.layout;
  const idx = useMemo(() => new Coordinates(grid), [grid]);
  const merges = useMemo(() => new Map(grid.merges.map((m) => [m.anchor, m])), [grid]);
  const slots = useMemo(() => mergeSlots(grid, idx), [grid, idx]);
  const [s, select] = useState(
    selection(initialInput ? { r: initialInput.r, c: initialInput.c } : origin),
  );
  const [extra, append] = useState<Selection[]>([]);
  const [brush, setBrush] = useState<Brush>();
  const [preview, show] = useState<Selection>();
  const filling = useRef(false);
  const areas = [...extra, s];
  const rectangles = areas.map((a) => rectangle(a.start, a.end));
  const stack = useMemo(() => chartStack(grid, idx).reverse(), [grid, idx]);
  const charts = grid.cells
    .filter((x) => x.chart?.floating && rectangles.some((a) => inside(a, idx.point(x.id))))
    .map((x) => x.id);
  function arrange(mode: ChartArrangement) {
    let targets: Point[] = [];
    if (
      run((d) => {
        targets = arrangeCharts(d.layout, charts, mode);
      }) &&
      targets.length
    ) {
      append(targets.slice(0, -1).map((p) => selection(p)));
      select(selection(targets[targets.length - 1]));
    }
  }
  const zones = useMemo(() => frames(grid), [grid]);
  function single(a: Selection) {
    append([]);
    select(a);
  }
  const p = s.start;
  const cell = idx.get(p);
  const previous = useRef<Snapshot | undefined>(undefined);
  const local = useMemo(() => localTrial(doc, idx, previous.current), [doc, idx]);
  useEffect(() => {
    previous.current = local;
  }, [local]);
  const output = cell && local.values.get(cell.id);
  const range = rectangle(p, s.end);
  const [zoom, setZoom] = useState(100);
  const [draft, setDraft] = useState<string | undefined>(initialInput?.text);
  const [error, setError] = useState<GridError>();

  const input = useRef<HTMLInputElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const composing = useRef(false);
  const drag = useRef(false);
  const palette = useMemo(() => bindings(doc), [doc]);
  const fields = [
    ...doc.datasets.find((ds) => ds.id === doc.layout.dataset)!.fields,
    ...doc.datasets.flatMap((ds) => ds.fields),
  ];
  const styleMap = new Map(doc.styles.map((style) => [style.id, style]));
  const anchor = slots.get(address(p));
  const nextPosition = (d: CellGridReport) => ({
    r: Math.min(d.layout.rows.length - 1, p.r),
    c: Math.min(d.layout.columns.length - 1, p.c),
  });
  const [pick, setPick] = useState<Side>();
  const targets = pick ? new Set(candidates(grid, idx, p, pick).map((c) => c.id)) : undefined;
  function insert(text: string, back = 0) {
    const formula = value.startsWith('=') ? value : '=';
    const at = formula === '=' ? 1 : (input.current?.selectionStart ?? formula.length);
    const end = formula === '=' ? 1 : (input.current?.selectionEnd ?? at);
    const cursor = at + text.length - back;
    focusBar(formula.slice(0, at) + text + formula.slice(end));
    requestAnimationFrame(() => input.current?.setSelectionRange(cursor, cursor));
  }
  function lock() {
    if (!value.startsWith('=')) return;
    const result = cycleReference(value, input.current?.selectionStart ?? value.length);
    if (result) {
      focusBar(result.text);
      requestAnimationFrame(() => input.current?.setSelectionRange(result.at, result.at));
    }
  }
  function reset() {
    setPick(undefined);
    setDraft(undefined);
    setError(undefined);
  }
  function run(edit: Edit) {
    if (busy) return false;
    try {
      const next = change(doc, edit);
      if (doc !== next) {
        setPosition(undefined);
        journal.commit(doc, next);
        if (next.layout.rows !== grid.rows || next.layout.columns !== grid.columns)
          single(selection(nextPosition(next)));
      }
      reset();
      return true;
    } catch (e) {
      if (!(e instanceof GridError)) throw e;
      setError(e);
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(e.at, e.at + Math.max(e.token.length, 1));
      });
      return false;
    }
  }
  function moveHistory(delta: number) {
    if (busy || editing) return;
    const target = journal.move(doc, delta);
    if (!target || target.layout.kind !== 'cellGrid') return;
    single(selection(nextPosition(target as CellGridReport)));
    setBrush(undefined);
    reset();
    setPosition(undefined);
  }
  const [destination, locate] = useState('');
  function gotoAddress(raw: string) {
    const tokens = raw.trim().toUpperCase().split(':');
    const points = tokens.map((token) => {
      const m = /^([A-Z]{1,4})([1-9]\d{0,5})$/.exec(token);
      if (!m) return;
      return {
        r: Number(m[2]) - 1,
        c: Array.from(m[1]).reduce((n, v) => n * 26 + v.charCodeAt(0) - 64, 0) - 1,
      };
    });
    const start = points[0],
      end = points.at(-1);
    if (!start || !end || tokens.length > 2 || !idx.contains(start) || !idx.contains(end))
      return false;
    single({ start, end });
    locate('');
    requestAnimationFrame(() =>
      table.current?.querySelector<HTMLElement>('[data-slot="' + address(start) + '"]')?.focus(),
    );
    return true;
  }
  function caption(c?: Cell): string {
    if (!c) return '';
    const n = c.content;
    switch (n.kind) {
      case 'text':
        return n.text;
      case 'number':
        return n.value;
      case 'formula':
        return formulaText(n.expr, idx);
      case 'measure':
      case 'detailAggregate':
        return doc.measures.find((m) => m.id === n.measure)?.label ?? t('度量', 'Measure');
      case 'dimension':
      case 'bandMember':
      case 'detailField':
        return fields.find((f) => f.id === n.field)?.label ?? t('字段', 'Field');
      case 'axisMember':
        return { year: t('年', 'Year'), quarter: t('季度', 'Quarter'), month: t('月', 'Month') }[
          n.level
        ];
      case 'window':
        return windowLabel(n.operation, t);
      case 'parameter':
        return (
          doc.parameters.find((param) => param.id === n.param)?.label ?? t('参数', 'Parameter')
        );
      case 'subreport':
        return t('子报表', 'Subreport');
    }
  }
  const editing = draft !== undefined;
  useLayoutEffect(
    () => onDraft(draft === undefined ? undefined : { text: draft, r: p.r, c: p.c, position }),
    [onDraft, draft, p.r, p.c, position],
  );
  const value = draft ?? caption(cell);
  const refs = useMemo(() => {
    if (!value.startsWith('=')) return [];
    try {
      return parseFormula(value, idx).references.map((r) => r.id);
    } catch {
      return [];
    }
  }, [value, idx]);
  const [trail, trace] = useState<string[]>([]);
  function jump(id: string) {
    if (editing || !idx.owners.has(id)) return;
    const owner = idx.owner(id),
      q = owner.point(id);
    if (owner !== idx) setPosition(owner.grid.sheet?.position);
    single(selection(q));
    setPick(undefined);
    requestAnimationFrame(() =>
      table.current?.querySelector<HTMLElement>('[data-slot="' + address(q) + '"]')?.focus(),
    );
  }
  const links = [...new Set(refs)].map((id) => ({ id, label: t('公式', 'Formula') }));
  if (cell)
    for (const side of ['left', 'top'] as const) {
      const parent = cell.scope[side];
      if (parent.mode === 'explicit')
        links.push({
          id: parent.cell,
          label: side === 'left' ? t('左父格', 'Left parent') : t('上父格', 'Top parent'),
        });
    }
  const prefix = editing && value.startsWith('=') ? /[A-Za-z]+$/.exec(value)?.[0] : '';
  function commit() {
    if (!editing) return true;
    if (composing.current) return false;
    return run((d) => paste(d, p, value));
  }
  function focusBar(text: string) {
    setDraft(text);
    setError(undefined);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(text.length, text.length);
    });
  }
  // A cancelled primary pointerdown suppresses the compatibility mousedown.
  // WebKit can emit only the mouse press immediately after a native drag.
  function pressCell(e: MouseEvent<HTMLTableCellElement>, q: Point) {
    if (e.button !== 0 || busy || e.defaultPrevented) return;
    if ((e.target as Element).closest('[draggable="true"], [data-grid-handle]')) return;
    e.preventDefault();
    drag.current = !editing && !pick;
    choose(q, e.shiftKey, e.ctrlKey || e.metaKey, e.currentTarget);
  }
  function choose(q: Point, extend = false, additive = false, target?: HTMLTableCellElement) {
    if (!idx.contains(q)) return;
    if (pick && !editing) {
      const id = idx.get(q)?.id;
      if (!id || !targets?.has(id)) {
        setError(new GridError('PARENT'));
        return;
      }
      run((d) => link(d.layout, p, pick, { mode: 'explicit', cell: id }));
      return;
    }
    if (editing && value.startsWith('=')) {
      const at = input.current?.selectionStart ?? value.length;
      const end = input.current?.selectionEnd ?? at;
      const before = value.slice(0, at);
      const next = before + (extend && /[A-Za-z]\$?\d+$/.test(before) ? ':' : '') + address(q);
      focusBar(next + value.slice(end));
      requestAnimationFrame(() => input.current?.setSelectionRange(next.length, next.length));
      return;
    }
    if (!commit()) return;
    if (!extend) append(additive ? areas : []);
    select(extend ? { start: p, end: q } : selection(q));
    setError(undefined);
    // A deferred pointer focus can steal the next formula-bar edit.
    if (target) {
      target.focus({ preventScroll: true });
      return;
    }
    requestAnimationFrame(() =>
      table.current?.querySelector<HTMLElement>('[data-slot="' + address(q) + '"]')?.focus(),
    );
  }
  function bind(key: string, q = p) {
    const item = palette.find((x) => x.key === key);
    if (
      item &&
      run((d) => {
        write(d.layout, q, item.content);
      })
    )
      single(selection(q));
  }
  function download() {
    const url = URL.createObjectURL(
      new Blob(
        [JSON.stringify({ format: 'auraboot.report-template', version: 2, dsl: doc }, null, 2)],
        { type: 'application/json' },
      ),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = doc.title + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  useEffect(() => {
    const stop = () => {
      drag.current = false;
      filling.current = false;
      show(undefined);
    };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, []);
  const handled = useRef<typeof focusRequest | undefined>(undefined);
  // Commit the selection before transferring focus. A delayed frame can take focus
  // back from the property editor after the user has already pressed F6.
  useLayoutEffect(() => {
    const { id, focus, rule } = focusRequest;
    if (handled.current === focusRequest || !id) return;
    if (focus && idx.owners.has(id) && idx.owner(id) !== idx) {
      setPosition(idx.owner(id).grid.sheet?.position);
      return;
    }
    if (!grid.cells.some((c) => c.id === id)) return;
    const point = idx.point(id);
    if (
      s.start.r !== point.r ||
      s.start.c !== point.c ||
      s.end.r !== point.r ||
      s.end.c !== point.c ||
      extra.length
    ) {
      single(selection(point));
      return;
    }
    handled.current = focusRequest;
    if (!focus) return;
    const gridRoot = table.current?.closest('[data-testid="grid-editor"]');
    const button =
      rule === undefined
        ? undefined
        : gridRoot?.querySelectorAll<HTMLButtonElement>(
            '[data-testid="condition-rule"] > button:first-child',
          )[rule];
    if (button) {
      const panel = button.closest('details');
      if (panel) panel.open = true;
      button.click();
      button.focus();
    } else {
      table.current?.querySelector<HTMLElement>('[data-slot="' + address(point) + '"]')?.focus();
    }
  }, [focusRequest, idx, grid, s, extra.length]);
  const errors: Record<string, string> = {
    SHEET_NAME: t(
      '工作表名称无效或重复，最多 31 个字符',
      'Invalid or duplicate sheet name (31 characters maximum)',
    ),
    REGION: t(
      '区域边界无效。请避开重复表头、重复带和其他区域，父格与合并格不得跨区。并排多行分栏需行首尾对齐，最多 32 行。',
      'Invalid region. Avoid headers, bands, overlap and crossing parents or merges. Parallel lanes must span identical rows (up to 32).',
    ),
    REBIND: t(
      '字段或分组不兼容，请先调整绑定或新建工作表',
      'Incompatible fields or groups. Adjust bindings or create a new sheet.',
    ),
    ARGUMENTS: t('函数参数数量不正确', 'Incorrect argument count'),
    AXIS: t('行列扩展路径不能重复使用同一字段', 'Choose different expansion fields'),
    LAYERS: t('排序需要超过 99 层，请调整浮图顺序', 'This order requires more than 99 layers'),
    SLOT: t('图表目标格被占用或重复，请调整选区', 'Chart anchors collide. Adjust the selection'),
    BOUNDS: t('操作超出表格范围', 'Outside the grid'),
    EMPTY: t('请先填写引用的单元格', 'Fill the referenced cell first'),
    REF: t('操作会删除现有引用', 'Would remove an existing reference'),
    PARENT: t('父格方向或位置无效', 'Invalid parent position or direction'),
    CYCLE: t('公式存在循环引用', 'Circular reference'),
    OVERLAP: t('合并区域与其他内容重叠', 'Merged area overlaps other content'),
    ANCHOR: t('先填写选区左上角，再选择多个格', 'Fill the top left cell and select multiple cells'),
    FUNCTION: t('不支持该函数', 'Unknown function'),
    TYPE: t('表达式类型不匹配', 'Expression type mismatch'),
    SCALE: t('保留位数须为 0 到 12', 'Scale must be 0 to 12'),
    NUMBER: t('数值格式或精度无效', 'Invalid number or precision'),
    LIMIT: t('超出计算限制', 'Calculation limit exceeded'),
    PERIOD: t(
      '请选择有效期间和未绑定的日期字段。',
      'Choose valid dates and an unbound date field.',
    ),
    WINDOW: t('请选择同一分组的月度数值。', 'Select a monthly input from this group.'),
    NULL_KEY: t('分组键不能为空。', 'Group keys cannot be null.'),
    BAND: t('不能移除重复带边界', 'Cannot remove a repeat band boundary'),
  };
  return (
    <fieldset
      disabled={busy}
      className="min-w-0 overflow-hidden rounded-xl border bg-white"
      data-testid="grid-editor"
    >
      <StudioTools
        doc={doc}
        journal={journal}
        move={moveHistory}
        bind={bind}
        label={
          (grid.sheet?.name ? grid.sheet.name + ' · ' : '') +
          areas
            .map(
              (a) =>
                address(a.start) +
                (address(a.start) === address(a.end) ? '' : ':' + address(a.end)),
            )
            .join(', ')
        }
      >
        <button
          className={buttonClass}
          aria-pressed={!!styleMap.get(cell?.style ?? '')?.bold}
          onClick={() =>
            run((d) => paint(d, areas, { bold: !styleMap.get(cell?.style ?? '')?.bold }))
          }
        >
          {t('选区加粗', 'Bold selection')}
        </button>
        <button
          className={buttonClass}
          disabled={!anchor && address(p) === address(s.end)}
          onClick={() =>
            run((d) => {
              if (anchor) d.layout.merges = d.layout.merges.filter((m) => m.anchor !== anchor);
              else merge(d.layout, s);
            })
          }
        >
          {anchor ? t('拆分选区', 'Split selection') : t('合并选区', 'Merge selection')}
        </button>
      </StudioTools>
      <BookTabs
        range={range}
        doc={doc}
        editing={editing}
        insert={insert}
        activate={(i) => {
          reset();
          setBrush(undefined);
          single(selection(origin));
          setPosition(i);
        }}
        apply={(make) => {
          const ok = run((d) => Object.assign(d, make()));
          if (ok) {
            single(selection(origin));
            setBrush(undefined);
          }
          return ok;
        }}
      />
      <fieldset disabled={editing}>
        <ChartDesigner
          doc={doc}
          apply={(patch) =>
            run((d) => {
              Object.assign(d, patch);
            })
          }
        />
        <PanelDesigner
          doc={doc}
          apply={(patch) =>
            run((d) => {
              Object.assign(d, patch);
            })
          }
        />
        <GridChartEditor
          key={idx.name + address(p) + idx.owners.size + JSON.stringify(cell?.chart)}
          p={p}
          idx={idx}
          run={run}
        />
        <AnalysisSetup key={idx.name} doc={doc} idx={idx} run={run} />
        <DataModel
          doc={doc}
          apply={(patch) =>
            run((d) => {
              Object.assign(d, patch);
            })
          }
        />
        {doc.datasets.length > 1 && !idx.get(p) && (
          <DetailBinding key={p.r + ':' + p.c} doc={doc} point={p} run={run} />
        )}
      </fieldset>
      <div className="design-actions flex flex-wrap items-center gap-1.5 border-b p-2">
        <HistoryMenu log={journal.log} move={moveHistory} disabled={editing} />
        {(['rows', 'columns'] as const).map((axis) => (
          <select
            key={axis}
            className={inputClass}
            disabled={editing}
            aria-label={
              axis === 'rows' ? t('行操作', 'Row actions') : t('列操作', 'Column actions')
            }
            value=""
            onChange={(e) => {
              const at = axis === 'rows' ? p.r : p.c;
              const v = e.target.value;
              run((d) => track(d.layout, axis, at + (v === 'after' ? 1 : 0), v === 'delete'));
            }}
          >
            <option value="" disabled>
              {axis === 'rows' ? t('行', 'Row') : t('列', 'Column')}
            </option>
            <option value="before">{t('前插', 'Insert before')}</option>
            <option value="after">{t('后插', 'Insert after')}</option>
            <option value="delete">{t('删除', 'Delete')}</option>
          </select>
        ))}
        <button
          disabled={editing}
          className={buttonClass}
          onClick={() =>
            run((d) => {
              if (anchor) d.layout.merges = d.layout.merges.filter((m) => m.anchor !== anchor);
              else merge(d.layout, s);
            })
          }
        >
          {anchor ? t('拆分', 'Split') : t('合并', 'Merge')}
        </button>
        <button
          disabled={editing}
          className={buttonClass}
          onClick={() => run((d) => fill(d.layout, s))}
        >
          {t('填充', 'Fill')}
        </button>
        <button
          disabled={editing}
          className={buttonClass}
          onClick={() =>
            run((d) => {
              for (const a of areas) clear(d.layout, a);
            })
          }
        >
          {t('清空', 'Clear')}
        </button>
        {stack.length > 1 && (
          <div
            className="flex flex-wrap items-center gap-1"
            role="group"
            aria-label={t('浮图图层', 'Chart layers')}
          >
            <select
              className={inputClass + ' max-w-44'}
              disabled={editing || busy}
              aria-label={t('选择浮图', 'Select floating chart')}
              value={charts.length === 1 ? charts[0] : ''}
              onChange={(e) => {
                single(selection(idx.point(e.target.value)));
                reset();
              }}
            >
              <option value="" disabled>
                {charts.length
                  ? t('已选浮图', 'Selected') + ' · ' + charts.length
                  : t('选择浮图', 'Select floating chart')}
              </option>
              {stack.map(({ id, title, point, frame }) => (
                <option key={id} value={id}>
                  {frame.layer} · {address(point)} {title}
                </option>
              ))}
            </select>
            {(
              [
                ['front', t('置顶', 'Bring to front')],
                ['raise', t('上移一层', 'Bring forward')],
                ['lower', t('下移一层', 'Send backward')],
                ['back', t('置底', 'Send to back')],
              ] as const
            ).map(([move, label]) => {
              const ordered = move === 'front' || move === 'raise' ? stack : [...stack].reverse();
              const blocked = ordered
                .slice(0, charts.length)
                .every((item) => charts.includes(item.id));
              return (
                <button
                  key={move}
                  type="button"
                  className={buttonClass}
                  disabled={editing || busy || blocked}
                  onClick={() => run((d) => stackCharts(d.layout, charts, move))}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        {charts.length > 1 && (
          <div
            data-testid="chart-arrangement"
            role="group"
            aria-label={t('浮图对齐', 'Align floating charts')}
            className="flex items-center gap-1 rounded border bg-blue-50 px-1"
          >
            <span>
              {t('浮图', 'Charts')} · {charts.length}
            </span>
            {(
              [
                ['left', t('左对齐', 'Align left')],
                ['right', t('右对齐', 'Align right')],
                ['top', t('顶端对齐', 'Align top')],
                ['bottom', t('底端对齐', 'Align bottom')],
              ] as const
            ).map(([key, label]) => (
              <button
                type="button"
                className={buttonClass}
                disabled={editing || busy}
                key={key}
                onClick={() => arrange(key)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <select
          className={inputClass + ' ml-auto'}
          aria-label={t('缩放', 'Zoom')}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
        >
          {[50, 60, 75, 85, 90, 100, 125, 150, 200].map((z) => (
            <option key={z} value={z}>
              {z}%
            </option>
          ))}
        </select>
        <button
          className={buttonClass + ' flex items-center gap-1'}
          disabled={editing || !grid.cells.length}
          onClick={download}
        >
          <Download size={14} />
          {t('导出模板', 'Export template')}
        </button>
      </div>
      <div className="design-formula flex items-center gap-2 border-b px-3 py-2">
        {!editing && (links.length > 0 || trail.length > 0) && (
          <details className="relative">
            <summary className="cursor-pointer">
              {t('追踪引用', 'References')} ({links.length})
            </summary>
            <div className="absolute z-30 grid max-h-56 w-52 gap-1 overflow-auto rounded-lg border bg-white p-2 shadow-lg">
              {trail.length > 0 && (
                <button
                  className={buttonClass}
                  onClick={() => {
                    jump(trail.at(-1)!);
                    trace(trail.slice(0, -1));
                  }}
                >
                  {t('回到来源', 'Go back')}
                </button>
              )}
              {links.map(({ id, label }, i) => {
                const refValue = local.values.get(id);
                return (
                  <span key={i} className="inline-flex items-center gap-1">
                    <button
                      className={buttonClass}
                      key={i}
                      disabled={!idx.owners.has(id)}
                      onClick={() => {
                        if (cell) trace([...trail.slice(-19), cell.id]);
                        jump(id);
                      }}
                    >
                      {label} · {idx.owners.has(id) ? idx.label(id) : t('引用失效', 'Unavailable')}
                    </button>
                    <small className="font-mono">
                      {refValue?.kind === 'number' || refValue?.kind === 'text'
                        ? (refValue.value ?? '—')
                        : refValue?.kind === 'error'
                          ? t('计算错误', 'Error')
                          : t('运行时取值', 'Runtime value')}
                    </small>
                  </span>
                );
              })}
            </div>
          </details>
        )}
        <input
          className="w-24 rounded border bg-white px-1 font-mono font-semibold text-blue-700"
          aria-label={t('定位单元格或区域', 'Go to cell or range')}
          value={destination}
          placeholder={address(p)}
          disabled={editing}
          onChange={(e) => {
            e.target.setCustomValidity('');
            locate(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (!gotoAddress(destination)) {
                e.currentTarget.setCustomValidity(
                  t(
                    '请输入表内地址，例如 A1 或 A1:B3',
                    'Enter an address in this sheet, e.g. A1 or A1:B3',
                  ),
                );
                e.currentTarget.reportValidity();
              }
            }
            if (e.key === 'Escape') {
              locate('');
              e.currentTarget.setCustomValidity('');
            }
          }}
        />
        <span className="font-serif text-base text-slate-500 italic">fx</span>
        <input
          ref={input}
          aria-invalid={!!formulaHint}
          aria-describedby={formulaHint ? 'live-formula-hint' : undefined}
          data-formula-input
          aria-label={t('公式栏', 'Formula bar')}
          className={inputClass + ' flex-1 font-mono'}
          placeholder={t('输入值或以 = 开始公式', 'Enter a value or start a formula with =')}
          value={value}
          onChange={(e) => {
            setPick(undefined);
            setDraft(e.target.value);
            setError(undefined);
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || composing.current) return;
            if (e.key === 'F4') {
              e.preventDefault();
              lock();
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              if (commit()) table.current?.focus();
            }
            if (e.key === 'Escape') {
              reset();
              table.current?.focus();
            }
          }}
        />
        <button
          aria-label={t('确认输入', 'Apply input')}
          disabled={!editing}
          className={buttonClass}
          onClick={commit}
        >
          <Check size={16} />
        </button>
        <button
          aria-label={t('取消输入', 'Discard input')}
          disabled={!editing}
          className={buttonClass}
          onClick={reset}
        >
          <X size={16} />
        </button>
      </div>
      {formulaHint && (
        <p
          id="live-formula-hint"
          role="status"
          className="rounded bg-amber-50 px-3 py-1 text-xs text-amber-900"
        >
          {formulaHint}
        </p>
      )}
      <fieldset className="design-format" disabled={editing}>
        <SheetTools
          idx={idx}
          doc={doc}
          areas={areas}
          run={run}
          chooseArea={single}
          brush={!!brush}
          startBrush={() => {
            setBrush(
              brush
                ? undefined
                : { origin: p, style: cell?.style, format: cell?.format, rules: cell?.rules },
            );
            setPick(undefined);
            table.current?.focus();
          }}
        />
      </fieldset>
      <EntryDesigner {...{ doc, idx, p, run, editing }} />
      <ProfessionalPanel
        {...{ doc, idx, p, run, choose, pick, setPick, editing, value, insert, lock }}
      />
      {cell?.content.kind === 'formula' && !editing && output && (
        <div
          className="flex items-center gap-3 border-b bg-blue-50 px-4 py-2 text-sm"
          data-testid="quick-calc"
        >
          <span>{t('即时试算', 'Quick check')}</span>
          {output.kind === 'text' ? (
            <strong>{output.value}</strong>
          ) : output.kind === 'number' ? (
            <strong className="break-all tabular-nums">
              {formatDecimal(output.value, cell.format, doc.policy.rounding)}
            </strong>
          ) : output.kind === 'source' ? (
            <span>{t('依赖数据源，请运行增量试算', 'Run a trial to evaluate data bindings.')}</span>
          ) : (
            <span className="text-red-700">
              {output.code === 'SPILL_BLOCKED'
                ? t('请清空溢出区域或取消合并', 'Clear the spill area or unmerge cells')
                : output.code === 'SPILL_BOUNDS'
                  ? t('请增加行列以容纳结果', 'Add rows or columns to fit the result')
                  : output.code === 'SPILL_REF'
                    ? t('引用的单元格没有溢出区域', 'The reference has no spill range')
                    : output.code === 'FILTER_SHAPE'
                      ? t('筛选条件与区域大小不一致', 'Filter dimensions differ')
                      : output.code === 'ARRAY_EMPTY'
                        ? t('结果为空，请设置空结果值', 'Empty result. Set a fallback')
                        : output.code === 'SORT_INDEX'
                          ? t('排序序号超出区域', 'Sort index outside range')
                          : output.code === 'NOT_FOUND'
                            ? t('未找到匹配项', 'No match')
                            : output.code === 'ARRAY_SHAPE'
                              ? t('区域大小不一致', 'Array sizes differ')
                              : output.code === 'INDEX_BOUNDS'
                                ? t('索引越界', 'Index out of bounds')
                                : output.code === 'DIV_ZERO'
                                  ? t('分母为零', 'Zero denominator')
                                  : t('计算错误', 'Calculation error')}{' '}
              · {idx.label(output.origin)}
            </span>
          )}
          <span className="ml-auto text-xs">
            {t('计算', 'Evaluated')} {local.evaluated} · {t('复用', 'Reused')} {local.reused}
          </span>
        </div>
      )}
      {editing && /\b(FILTER|UNIQUE|SORT|VLOOKUP|XLOOKUP|SUMIFS|INDEX|MATCH)\(/i.test(value) && (
        <div className="px-3 py-1 text-xs text-blue-800" data-testid="lookup-help">
          {Array.from(
            value.matchAll(/\b(FILTER|UNIQUE|SORT|VLOOKUP|XLOOKUP|SUMIFS|INDEX|MATCH)\(/gi),
          )
            .at(-1)?.[1]
            .toUpperCase()}{' '}
          ·{' '}
          {
            (
              {
                VLOOKUP: t(
                  '查找值, 区域, 返回列, 0 精确 / 1 近似',
                  'Value, table, column, 0 exact / 1 approximate',
                ),
                FILTER: t(
                  '区域, 条件区域或比较式, [空结果] · 用 A2# 引用溢出区域',
                  'Range, include, [fallback] · A2# references the spill',
                ),
                UNIQUE: t('区域, [按列], [仅出现一次]', 'Range, [by column], [exactly once]'),
                SORT: t(
                  '区域, [序号], [1 升序 / -1 降序], [按列]',
                  'Range, [index], [1 ascending / -1 descending], [by column]',
                ),
                XLOOKUP: t(
                  '查找值, 查找区域, 返回区域, [未找到时], [匹配方式], [搜索方向]',
                  'Value, lookup range, return range, [fallback], [mode], [direction]',
                ),
                SUMIFS: t('求和区域, 条件区域, 条件, …', 'Sum range, criteria range, criterion, …'),
                INDEX: t('区域, 行号, [列号]', 'Range, row, [column]'),
                MATCH: t(
                  '查找值, 区域, 0 精确 / 1 升序 / -1 降序',
                  'Value, range, 0 exact / 1 ascending / -1 descending',
                ),
              } as Record<string, string>
            )[
              Array.from(
                value.matchAll(/\b(FILTER|UNIQUE|SORT|VLOOKUP|XLOOKUP|SUMIFS|INDEX|MATCH)\(/gi),
              )
                .at(-1)![1]
                .toUpperCase()
            ]
          }
        </div>
      )}
      {prefix && (
        <div className="design-completion flex gap-2 px-3">
          {functions
            .filter((f) => f.startsWith(prefix.toUpperCase()))
            .map((f) => (
              <button
                key={f}
                className={buttonClass}
                onClick={() => focusBar(value.slice(0, -prefix.length) + f + '(')}
              >
                {f}
              </button>
            ))}
        </div>
      )}
      {error && (
        <div className="bg-red-50 px-4 py-2 text-red-800" role="alert">
          {errors[error.code] ?? t('请检查语法和引用', 'Check syntax and references')} {error.token}{' '}
          {editing && t('字符 ', 'Character ')}
          {editing && error.at + 1}
        </div>
      )}
      <div className="design-stage grid-stage grid grid-cols-[minmax(0,1fr)_13rem] max-md:grid-cols-1">
        <div className="min-w-0">
          <div className="flex max-h-28 flex-wrap items-center gap-1.5 overflow-auto border-b px-3 py-2">
            <strong className="mr-1 text-xs">{t('数据绑定', 'Bind data')}</strong>
            {palette.map((b) => (
              <button
                key={b.key}
                disabled={editing}
                data-binding={b.key}
                draggable={!editing}
                onDragStart={(e) => e.dataTransfer.setData('application/x-report-binding', b.key)}
                onClick={() => bind(b.key)}
                className="flex items-center rounded border border-blue-100 bg-blue-50 px-2 py-1 text-xs text-blue-900 hover:border-blue-600"
              >
                <GripVertical size={12} />
                {b.content.kind === 'measure' && <span className="text-xs text-blue-600">∑</span>}
                {b.label}
              </button>
            ))}
          </div>
          <div className="design-scroll max-h-[58vh] overflow-auto">
            <table
              ref={table}
              tabIndex={-1}
              role="grid"
              aria-label={t('自由表格', 'Free-form grid')}
              className="w-max table-fixed border-separate border-spacing-0 outline-none select-none"
              style={{ zoom: zoom / 100 }}
              onCopy={(e) => {
                if (editing || busy) return;
                e.preventDefault();
                if (
                  areas.reduce(
                    (n, a) =>
                      n + (Math.abs(a.start.r - a.end.r) + 1) * (Math.abs(a.start.c - a.end.c) + 1),
                    0,
                  ) > 100000
                ) {
                  setError(new GridError('LIMIT'));
                  return;
                }
                const lines: string[] = [];
                for (const a of rectangles)
                  for (let r = a.top; r <= a.bottom; r++) {
                    const line: string[] = [];
                    for (let c = a.left; c <= a.right; c++) {
                      const item = idx.get({ r, c });
                      line.push(caption(item).replace(/[\t\r\n]/g, ' '));
                    }
                    lines.push(line.join('\t'));
                  }
                e.clipboardData.setData('text/plain', lines.join('\n'));
              }}
              onPaste={(e) => {
                e.preventDefault();
                if (!editing && !busy)
                  run((d) => paste(d, p, e.clipboardData.getData('text/plain')));
              }}
              onKeyDown={(e) => {
                if (busy || e.nativeEvent.isComposing) return;
                const key = e.key;
                if (key === 'Escape') {
                  reset();
                  single(selection(p));
                  setBrush(undefined);
                  show(undefined);
                  filling.current = false;
                  return;
                }
                if (
                  key === 'Home' ||
                  key === 'End' ||
                  ((e.ctrlKey || e.metaKey) &&
                    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key))
                ) {
                  e.preventDefault();
                  const from = e.shiftKey ? s.end : p;
                  const to = { ...from };
                  if (key === 'Home' || key === 'End') {
                    to.c = key === 'Home' ? 0 : grid.columns.length - 1;
                    if (e.ctrlKey || e.metaKey) to.r = key === 'Home' ? 0 : grid.rows.length - 1;
                  } else {
                    const step = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
                    const axis = key === 'ArrowUp' || key === 'ArrowDown' ? 'r' : 'c';
                    const next = () => ({ ...to, [axis]: to[axis] + step });
                    const occupied = !!idx.get(to) && idx.contains(next()) && !!idx.get(next());
                    while (idx.contains(next())) {
                      if (occupied && !idx.get(next())) break;
                      to[axis] += step;
                      if (!occupied && idx.get(to)) break;
                    }
                  }
                  choose(to, e.shiftKey);
                  return;
                }
                if (e.ctrlKey || e.metaKey) {
                  const k = key.toLowerCase();
                  if (!['z', 'y', 'a', 'b', 'd', 'r'].includes(k)) return;
                  e.preventDefault();
                  if (k === 'z' || k === 'y') moveHistory(k === 'y' || e.shiftKey ? 1 : -1);
                  if (k === 'a')
                    single({
                      start: origin,
                      end: { r: grid.rows.length - 1, c: grid.columns.length - 1 },
                    });
                  if (k === 'b')
                    run((d) => paint(d, areas, { bold: !styleMap.get(cell?.style ?? '')?.bold }));
                  if (k === 'r' || k === 'd')
                    run((d) => {
                      for (const a of areas) {
                        const b = rectangle(a.start, a.end);
                        fill(d.layout, a, {
                          start: { r: b.top, c: b.left },
                          end: { r: k === 'r' ? b.bottom : b.top, c: k === 'r' ? b.left : b.right },
                        });
                      }
                    });
                  return;
                }
                if (key === 'Tab') {
                  e.preventDefault();
                  const delta = e.shiftKey ? -1 : 1;
                  let n = p.r * grid.columns.length + p.c + delta;
                  while (n >= 0 && n < grid.rows.length * grid.columns.length) {
                    const q = {
                      r: Math.floor(n / grid.columns.length),
                      c: n % grid.columns.length,
                    };
                    if (!slots.has(address(q)) || idx.get(q)) {
                      choose(q);
                      return;
                    }
                    n += delta;
                  }
                  return;
                }
                if (key === 'Delete' || key === 'Backspace') {
                  e.preventDefault();
                  run((d) => {
                    for (const a of areas) clear(d.layout, a);
                  });
                  return;
                }
                if (key === 'Enter' || key === 'F2') {
                  e.preventDefault();
                  input.current?.focus();
                  input.current?.select();
                  return;
                }
                if (key.length === 1 && !e.altKey) {
                  e.preventDefault();
                  focusBar(key);
                  return;
                }
                const moves: Record<string, Point> = {
                  ArrowDown: { r: 1, c: 0 },
                  ArrowUp: { r: -1, c: 0 },
                  ArrowRight: { r: 0, c: 1 },
                  ArrowLeft: { r: 0, c: -1 },
                };
                const move = moves[key];
                if (move) {
                  e.preventDefault();
                  const from = e.shiftKey ? s.end : p;
                  let q = { r: from.r + move.r, c: from.c + move.c };
                  while (idx.contains(q) && slots.has(address(q)) && !idx.get(q))
                    q = { r: q.r + move.r, c: q.c + move.c };
                  choose(q, e.shiftKey);
                }
              }}
            >
              <thead>
                <tr>
                  <th className="sticky top-0 left-0 z-20 bg-slate-100">#</th>
                  {grid.columns.map((col, c) => (
                    <th
                      key={col.id}
                      onClick={(e) => {
                        if (!editing) {
                          append(e.ctrlKey || e.metaKey ? areas : []);
                          select({ start: { r: 0, c }, end: { r: grid.rows.length - 1, c } });
                          table.current?.focus();
                        }
                      }}
                      className="sticky top-0 z-10 border-r border-b bg-slate-100 text-xs font-medium"
                      style={{ width: col.widthMm + 'mm', height: 26 }}
                    >
                      {columnName(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.rows.map((gridRow, r) => (
                  <tr key={gridRow.id} style={{ height: gridRow.heightMm + 'mm' }}>
                    <th
                      onClick={(e) => {
                        if (!editing) {
                          append(e.ctrlKey || e.metaKey ? areas : []);
                          select({ start: { r, c: 0 }, end: { r, c: grid.columns.length - 1 } });
                          table.current?.focus();
                        }
                      }}
                      className="sticky left-0 z-10 w-10 border-r border-b bg-slate-100 text-xs font-medium"
                    >
                      {r + 1}
                    </th>
                    {grid.columns.map((col, c) => {
                      const q = { r, c };
                      const key = address(q);
                      const item = idx.get(q);
                      const shadow = local.spilled.get(key),
                        answer = item && local.values.get(item.id);
                      if (slots.has(key) && !item) return null;
                      const span = item && merges.get(item.id);
                      const style = item?.style ? styleMap.get(item.style) : undefined;
                      const current = p.r === r && p.c === c;
                      const marked = rectangles.some((a) => inside(a, q));
                      const zone = zones.find((z) => inside(z, q));
                      const extending = preview && inside(rectangle(preview.start, preview.end), q);
                      const ref = item && refs.includes(item.id);
                      const arrow =
                        item?.content.kind === 'dimension'
                          ? item.content.expand === 'down'
                            ? ' ↓'
                            : ' →'
                          : '';
                      const width = span
                        ? grid.columns
                            .slice(c, c + span.columnSpan)
                            .reduce((sum, x) => sum + x.widthMm, 0)
                        : col.widthMm;
                      return (
                        <td
                          key={col.id}
                          tabIndex={current ? 0 : -1}
                          data-slot={key}
                          data-spill={shadow?.anchor}
                          aria-label={key}
                          aria-selected={marked}
                          rowSpan={span?.rowSpan}
                          colSpan={span?.columnSpan}
                          onPointerDown={(e) => pressCell(e, q)}
                          onMouseDown={(e) => pressCell(e, q)}
                          onPointerEnter={(e) => {
                            if (filling.current && e.buttons === 1) {
                              show(extendArea(s, q));
                              return;
                            }
                            if (drag.current && e.buttons === 1) select({ start: p, end: q });
                          }}
                          onPointerUp={() => {
                            if (filling.current) {
                              const area = extendArea(s, q);
                              if (area !== s && run((d) => fill(d.layout, area, s))) single(area);
                            } else if (brush && drag.current) {
                              if (run((d) => paint(d, areas, {}, brush))) setBrush(undefined);
                            }
                          }}
                          onDoubleClick={() => {
                            input.current?.focus();
                            input.current?.select();
                          }}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault();
                            const move = e.dataTransfer.getData('application/x-grid-chart');
                            if (!editing && move) {
                              const source = grid.cells.find((v) => v.id === move.slice(1));
                              if (!source?.chart?.floating) return;
                              const old = idx.point(source.id),
                                chart = source.chart;
                              if (move[0] === 'm') {
                                if (charts.length > 1 && charts.includes(source.id))
                                  arrange({ dr: q.r - old.r, dc: q.c - old.c });
                                else if (q.r === old.r && q.c === old.c) return;
                                else if (run((d) => mountChart(d.layout, q, chart, old)))
                                  single(selection(q));
                              } else if (q.r >= old.r && q.c >= old.c) {
                                run((d) =>
                                  mountChart(d.layout, old, {
                                    ...chart,
                                    floating: {
                                      layer: chart.floating!.layer,
                                      rows: Math.min(64, q.r - old.r + 1),
                                      columns: Math.min(64, q.c - old.c + 1),
                                    },
                                  }),
                                );
                              }
                              return;
                            }
                            if (!editing)
                              bind(e.dataTransfer.getData('application/x-report-binding'), q);
                          }}
                          className="cursor-cell border-r border-b border-slate-200 px-1.5 text-xs outline-none"
                          style={{
                            minHeight: item?.chart && !item.chart.floating ? '32mm' : undefined,
                            height: item?.chart && !item.chart.floating ? '32mm' : undefined,
                            width: width + 'mm',
                            maxWidth: width + 'mm',
                            position: 'relative',
                            cursor: brush ? 'crosshair' : undefined,
                            background: extending
                              ? '#dbeafe'
                              : (style?.fill ??
                                (marked ? 'var(--report-selected)' : zone ? '#effcf9' : undefined)),
                            outline: zone ? '1px dashed #0d9488' : undefined,
                            outlineOffset: -1,
                            color: style?.color,
                            fontWeight: style?.bold ? 700 : 400,
                            fontSize: style?.fontPt ? style.fontPt + 'pt' : undefined,
                            textAlign: style?.align,
                            borderColor: style?.border === 'all' ? '#64748b' : undefined,
                            borderBottom: grid.rows[q.r].breakAfter
                              ? '2px dashed #e87936'
                              : q.r + 1 === grid.repeatHeaderRows
                                ? '2px solid #94a3b8'
                                : undefined,
                            boxShadow:
                              item && targets?.has(item.id)
                                ? pick === 'left'
                                  ? 'inset 0 0 0 3px #0d9488'
                                  : 'inset 0 0 0 3px #7c3aed'
                                : current
                                  ? 'inset 0 0 0 2px var(--report-accent)'
                                  : ref
                                    ? 'inset 0 0 0 2px #059669'
                                    : marked
                                      ? 'inset 0 0 0 1px #93c5fd'
                                      : undefined,
                          }}
                        >
                          {item?.chart && (
                            <ChartAnchor
                              idx={idx}
                              p={q}
                              local={local}
                              selected={marked}
                              chart={item.chart}
                              id={item.id}
                            />
                          )}
                          {!!item?.rules?.length && (
                            <span
                              title={t('条件格式', 'Conditional formatting')}
                              className="absolute top-0 left-0 h-0 w-0 border-t-[7px] border-r-[7px] border-t-teal-600 border-r-transparent"
                            />
                          )}
                          <div className={style?.wrap ? 'break-words' : 'truncate'}>
                            {shadow ? (
                              <span
                                className="block bg-teal-50 text-teal-900"
                                title={t('溢出来源 ', 'Spilled from ') + shadow.anchor}
                              >
                                {shadow.text}
                              </span>
                            ) : answer?.kind === 'error' &&
                              (answer.code.startsWith('SPILL_') ||
                                answer.code === 'FILTER_SHAPE' ||
                                answer.code === 'ARRAY_EMPTY' ||
                                answer.code === 'SORT_INDEX') ? (
                              answer.code.startsWith('SPILL_') ? (
                                '#SPILL!'
                              ) : (
                                '#CALC!'
                              )
                            ) : item?.content.kind === 'formula' &&
                              local.values.get(item.id)?.kind === 'number' ? (
                              formatDecimal(
                                (local.values.get(item.id) as { value: string | null }).value,
                                item.format,
                                doc.policy.rounding,
                              )
                            ) : item?.content.kind === 'formula' &&
                              local.values.get(item.id)?.kind === 'text' ? (
                              (local.values.get(item.id) as { value: string }).value
                            ) : (
                              caption(item)
                            )}
                            {arrow}
                          </div>
                          {r === range.bottom &&
                            c === range.right &&
                            !editing &&
                            !brush &&
                            !pick &&
                            !extra.length &&
                            !span && (
                              <span
                                data-testid="fill-handle"
                                data-grid-handle="fill"
                                title={t('拖动填充', 'Drag fill')}
                                className="absolute right-0 bottom-0 z-10 h-2.5 w-2.5 cursor-crosshair border border-white bg-blue-700"
                                onPointerDown={(e) => {
                                  if (e.button !== 0 || busy) return;
                                  e.preventDefault();
                                  e.stopPropagation();
                                  filling.current = true;
                                  drag.current = false;
                                }}
                              />
                            )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <fieldset disabled={editing} className="border-l bg-slate-50">
          <GridProperties areas={areas} doc={doc} p={p} idx={idx} run={run} />
        </fieldset>
      </div>
      <TrialPanel
        stored={stored}
        run={run}
        doc={doc}
        code={code}
        cell={cell}
        idx={idx}
        disabled={editing}
        select={(q) => choose(q)}
      />
    </fieldset>
  );
}
