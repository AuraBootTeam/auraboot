import { datasetCaption } from './datasetCaption';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Undo2, Redo2, FolderTree, Eye, PanelRight, CheckCheck, Save } from 'lucide-react';
import type { ReportDocument } from './report';
import type { Target } from './inspection';
import type { Journal } from './history';
import { buttonClass as btn, useLabel } from './grid/GridSetup';
import { focusRegion, moveFocus } from './workbenchKeys';

export const Studio = createContext<{
  inspect: (target: Target) => void;
  dock: HTMLElement | null;
  preview: HTMLElement | null;
  resumeTrial?: string;
  trialParams?: (key?: string) => void;
  audit?: HTMLElement | null;
  code: string;
  busy: boolean;
  show: (open: boolean) => void;
  compile: () => void;
  save: () => void;
  canSave: boolean;
  runtime?: () => void;
} | null>(null);
type Entry = { name: string; activate: () => void; binding?: string };
type Props = {
  doc: ReportDocument;
  journal: Journal;
  move: (delta: number) => void;
  label: string;
  bind?: (key: string) => void;
  children: ReactNode;
};
export function StudioTools({ doc, label, journal, move, bind, children }: Props) {
  const host = useContext(Studio),
    t = useLabel();
  const [open, set] = useState(false),
    [query, filter] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !box.current?.contains(e.target)) set(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const search = useRef<HTMLInputElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const root = host?.dock?.closest('main');
  useEffect(() => {
    if (open) search.current?.focus();
  }, [open]);
  if (!host?.dock || !root || host.preview) return null;
  const inspect = host.inspect;
  const grid = doc.layout.kind === 'cellGrid';
  const jump = (target: string) => focusRegion(root, target);
  function reveal(section: string, item?: string, index = 0) {
    const region = root!.querySelector<HTMLElement>('[data-testid="' + section + '"]');
    if (!region) return;
    if (region instanceof HTMLDetailsElement) region.open = true;
    if (!item) {
      jump(section);
      return;
    }
    requestAnimationFrame(() => {
      const node = region.querySelectorAll<HTMLElement>('[data-testid="' + item + '"]')[index];
      if (!node) {
        jump(section);
        return;
      }
      for (let el: HTMLElement | null = node; el && el !== region; el = el.parentElement)
        if (el instanceof HTMLDetailsElement) el.open = true;
      if (node instanceof HTMLButtonElement) node.click();
      moveFocus(
        node.matches('button') ? node : node.querySelector<HTMLElement>('input,select,button'),
      );
    });
  }
  const canvas = () => jump(grid ? 'grid-editor' : 'block-editor');
  const inspector = () => jump('report-properties');
  function field(
    name: string,
    key: string,
    active: boolean,
    dataset: string,
    measure?: string,
  ): Entry {
    return active && bind
      ? {
          name,
          binding: key,
          activate: () => {
            bind(key);
            requestAnimationFrame(canvas);
          },
        }
      : { name, activate: () => inspect({ kind: 'model', dataset, measure }) };
  }
  function groups(): [string, Entry[]][] {
    const groups: [string, Entry[]][] = doc.datasets.map((ds, i) => {
      const active = doc.layout.kind === 'cellGrid' && doc.layout.dataset === ds.id;
      return [
        datasetCaption(ds, i, t) + (active ? ' · ' + t('当前工作表', 'Current sheet') : ''),
        [
          ...ds.fields.map((f) =>
            field(f.label, (grid ? 'field' : ds.id) + ':' + f.id, active || !grid, ds.id),
          ),
          ...doc.measures
            .filter((m) => m.dataset === ds.id)
            .map((m) =>
              field(t('指标', 'Measure') + ' · ' + m.label, 'measure:' + m.id, active, ds.id, m.id),
            ),
        ],
      ];
    });
    groups.push(
      [
        t('参数', 'Parameters'),
        doc.parameters.map((p) => ({
          name: p.label,
          activate: () => {
            const i = doc.panel?.controls.findIndex((c) => c.parameter === p.id) ?? -1;
            reveal('panel-designer', i < 0 ? undefined : 'panel-control', i);
          },
        })),
      ],
      [
        t('事件', 'Events'),
        (doc.panel?.rules ?? []).map((r, i) => ({
          name: r.title || t('规则', 'Rule') + ' ' + (i + 1),
          activate: () => reveal('panel-designer', 'panel-rule', i),
        })),
      ],
      [
        t('交互式图表', 'Interactive charts'),
        (doc.charts ?? []).map((c, i) => ({
          name: c.title,
          activate: () => reveal('chart-designer', 'report-chart', i),
        })),
      ],
    );
    const term = query.trim().toLocaleLowerCase();
    return groups
      .map(([title, items]): [string, Entry[]] => [
        title,
        items.filter((x) => (title + ' ' + x.name).toLocaleLowerCase().includes(term)),
      ])
      .filter(([, items]) => items.length);
  }
  const list = open ? groups() : [];
  return createPortal(
    <div
      className="relative rounded-lg border border-slate-200 bg-white text-sm shadow-sm"
      ref={box}
      data-testid="studio-tools"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          set(false);
          trigger.current?.focus();
        }
      }}
    >
      <fieldset disabled={host.busy} className="flex min-w-0 flex-wrap items-center gap-1.5 p-2">
        <button
          ref={trigger}
          data-studio="tree"
          className={btn + ' inline-flex items-center gap-1'}
          aria-expanded={open}
          onClick={() => {
            filter('');
            set(!open);
          }}
        >
          <FolderTree size={16} />
          {t('资源树', 'Resources')}
        </button>
        <button
          className={btn + ' inline-flex items-center gap-1'}
          onClick={() => move(-1)}
          disabled={!journal.log.past.length}
          data-report-command="undo"
          aria-label={t('撤销', 'Undo')}
          title="Ctrl / ⌘ + Z"
        >
          <Undo2 size={16} />
          {journal.log.past.length}
        </button>
        <button
          className={btn + ' inline-flex items-center gap-1'}
          onClick={() => move(1)}
          disabled={!journal.log.future.length}
          data-report-command="redo"
          aria-label={t('重做', 'Redo')}
          title="Ctrl / ⌘ + Y"
        >
          <Redo2 size={16} />
          {journal.log.future.length}
        </button>
        <button
          data-studio="canvas"
          onClick={canvas}
          className="max-w-52 truncate rounded bg-blue-50 px-2 py-1 font-medium text-blue-800"
          title={label}
        >
          {label}
        </button>
        {children}
        <button
          data-studio="properties"
          className={btn + ' inline-flex items-center gap-1'}
          onClick={inspector}
        >
          <PanelRight size={15} />
          {t('选区属性', 'Inspect selection')}
        </button>
        <div className="ml-auto flex gap-1">
          <button
            className={btn + ' inline-flex items-center gap-1'}
            onClick={host.compile}
            aria-label={t('校验设计', 'Validate design')}
            title="Ctrl / ⌘ + Enter"
          >
            <CheckCheck size={16} />
            {t('校验', 'Check')}
          </button>
          <button
            className={btn + ' inline-flex items-center gap-1'}
            onClick={host.save}
            disabled={!host.canSave}
            aria-label={t('提交设计', 'Commit design')}
            title="Ctrl / ⌘ + S"
          >
            <Save size={16} />
            {t('保存', 'Save')}
          </button>
          <button
            data-studio="preview"
            className="report-action"
            onClick={() => {
              set(false);
              host.show(true);
            }}
            title="Shift + F5"
          >
            <Eye size={16} />
            {t('预览草稿', 'Preview draft')}
          </button>
        </div>
      </fieldset>
      {open && (
        <aside
          data-testid="studio-resources"
          className="absolute left-0 z-40 max-h-[55vh] w-72 max-w-full overflow-auto rounded-lg border bg-white p-3 shadow-xl"
          onKeyDown={(e) => {
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('details[open] button:enabled'),
            );
            const i = buttons.indexOf(e.target as HTMLButtonElement);
            if (e.key === 'Enter' && e.target === search.current) {
              e.preventDefault();
              buttons[0]?.click();
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              moveFocus(buttons[i + (e.key === 'ArrowDown' ? 1 : -1)] ?? search.current);
            }
          }}
        >
          <input
            ref={search}
            className="mb-2 w-full rounded border p-2"
            type="search"
            aria-label={t('筛选资源', 'Filter resources')}
            placeholder={t(
              '字段、指标、参数、事件、图表',
              'Fields, metrics, inputs, events, charts',
            )}
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
          {!list.length && <p>{t('没有匹配的资源', 'No matching resources')}</p>}
          {list.map(([title, items]) => (
            <details key={title} open className="mb-1">
              <summary className="cursor-pointer rounded bg-slate-100 p-1 font-medium">
                {title} · {items.length}
              </summary>
              {items.map((x, i) => (
                <button
                  key={i}
                  data-resource={x.binding}
                  disabled={host.busy}
                  draggable={!!x.binding}
                  onDragStart={(e) => {
                    if (x.binding)
                      e.dataTransfer.setData(
                        grid ? 'application/x-report-binding' : 'application/x-block-field',
                        x.binding,
                      );
                  }}
                  onDragEnd={() => set(false)}
                  className="flex w-full items-center justify-between gap-1 rounded px-3 py-1 text-left hover:bg-blue-50"
                  onClick={() => {
                    set(false);
                    x.activate();
                  }}
                >
                  <span className="truncate">{x.name}</span>
                  <small className="shrink-0 text-blue-700">
                    {x.binding ? t('绑定', 'Bind') : t('定位', 'Locate')}
                  </small>
                </button>
              ))}
            </details>
          ))}
        </aside>
      )}
    </div>,
    host.dock,
  );
}
