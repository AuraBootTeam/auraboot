import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import { useI18n } from '~/contexts/I18nContext';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { DashboardViewer, type DashboardViewerProps } from '../components/DashboardViewer';
import type { Dashboard, Widget } from '../types';
import { flow, height, present, move, type Deck, type Tile } from './deck';
import { Shared, Motion } from './Live';
import { mapped, themes, stack } from './studio';
import { ReportTile } from './ReportTile';

export function useTileLabel(board: Dashboard) {
  const { locale, t } = useI18n(),
    l = useLabel();
  return (tile: Tile) => {
    const index = board.widgets.findIndex((w) => w.id === tile.ref);
    return (
      tile.title ||
      (index >= 0 && getLocalizedText(board.widgets[index].config.title, locale, t)) ||
      (index >= 0 ? l('组件 ', 'Widget ') + (index + 1) : l('组件缺失', 'Missing widget'))
    );
  };
}
type Editing = {
  selected: number;
  select: (index: number) => void;
  snap: boolean;
  commit: (index: number, item: Tile) => void;
};
type Props = {
  board: Dashboard;
  deck: Deck;
  slide: number;
  editing?: Editing;
  zoom?: string;
  enlarge?: (id?: string) => void;
  generation: number;
  reportLink?: DashboardViewerProps['reportLink'];
  screen?: DashboardViewerProps['screen'];
};

export function Canvas({
  board,
  deck,
  slide,
  editing,
  screen,
  generation,
  reportLink,
  zoom,
  enlarge,
}: Props) {
  const t = useLabel(),
    name = useTileLabel(board);
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useEffect(() => {
    const box = root.current!;
    const resize = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    resize.observe(box);
    return () => resize.disconnect();
  }, []);
  const H = height(deck.ratio),
    narrow = !editing && width < 800;
  const drag = useRef<{
    x: number;
    y: number;
    i: number;
    resize: boolean;
    item: Tile;
    next: Tile;
  } | null>(null);
  const [ghost, draw] = useState<{ i: number; item: Tile }>();
  function begin(e: PointerEvent<HTMLButtonElement>, i: number, item: Tile, resize: boolean) {
    if (!editing || e.button !== 0) return;
    editing.select(i);
    if (item.locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, i, item, next: item, resize };
  }
  function update(e: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || !editing || !root.current) return;
    const box = root.current.getBoundingClientRect();
    start.next = move(
      start.item,
      ((e.clientX - start.x) * 1200) / box.width,
      ((e.clientY - start.y) * H) / box.height,
      H,
      start.resize,
      editing.snap ? 10 : 1,
    );
    draw({ i: start.i, item: start.next });
  }
  function end(commit: boolean) {
    const state = drag.current;
    drag.current = null;
    draw(undefined);
    if (commit && state && state.next !== state.item) editing?.commit(state.i, state.next);
  }
  const items = deck.slides[slide].items;
  useEffect(() => {
    if (zoom && narrow && items.some((item) => item.uid === zoom && item.mobile?.hidden))
      enlarge?.(undefined);
  }, [zoom, narrow, items, enlarge]);
  const paint = themes[deck.theme][0];
  const gradient = paint.startsWith('linear-') ? paint : undefined;
  const custom = narrow && items.some((i) => i.mobile);
  function tile(
    item: Tile,
    i: number,
    render: (w: Widget, filters?: Record<string, string>) => ReactNode,
  ) {
    const filters = mapped(item, screen?.dimensions);
    const widget = board.widgets.find((w) => w.id === item.ref);
    const expanded = !!zoom && zoom === item.uid;
    const position: CSSProperties = expanded
      ? { position: 'fixed', inset: 0, zIndex: 100, backgroundColor: 'white', paddingTop: 48 }
      : narrow
        ? {
            height:
              item.mobile?.height ??
              (item.source === 'heading' ? 70 : Math.max(310, Math.min(420, item.h))),
          }
        : {
            position: 'absolute',
            left: item.x / 12 + '%',
            top: (item.y * 100) / H + '%',
            width: item.w / 12 + '%',
            height: (item.h * 100) / H + '%',
            zIndex: i + 1,
          };
    const selected = editing?.selected === i;
    const enabled = !!screen && !!item.field;
    const label = name(item);
    const events = (resize: boolean) => ({
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => begin(e, i, item, resize),
      onPointerMove: update,
      onPointerUp: () => end(true),
      onPointerCancel: () => end(false),
      onLostPointerCapture: () => end(false),
    });
    return (
      <section
        key={
          (item.source === 'report' ? 0 : generation) +
          ':' +
          deck.slides[slide].uid +
          ':' +
          item.uid +
          ':' +
          item.source +
          ':' +
          item.ref
        }
        style={{
          ...position,
          borderTop: !['ink', 'light'].includes(deck.theme)
            ? '3px solid ' + themes[deck.theme][1]
            : undefined,
        }}
        inert={!!zoom && !expanded}
        data-testid="screen-tile"
        className={
          'relative min-w-0 rounded-lg ' +
          (selected ? 'outline-2 outline-offset-2 outline-cyan-500' : '')
        }
      >
        {enlarge && item.source !== 'heading' && (
          <button
            type="button"
            className="absolute top-2 right-2 z-10 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 shadow-sm"
            data-testid="screen-zoom"
            aria-pressed={expanded}
            onClick={() => enlarge(expanded ? undefined : item.uid)}
          >
            {expanded ? t('返回大屏', 'Back to presentation') : t('放大', 'Expand')}
          </button>
        )}
        <div
          className={
            'h-full overflow-auto rounded-lg ' +
            (item.source === 'heading'
              ? 'flex items-center px-4 text-2xl font-semibold'
              : 'bg-white text-slate-800 shadow-sm')
          }
          inert={!!editing}
        >
          <Motion effect={editing ? 'off' : deck.motion}>
            {item.shared ? (
              <Shared tile={item} filters={filters} screen={screen} />
            ) : item.source === 'heading' ? (
              label
            ) : item.source === 'report' ? (
              editing ? (
                <div className="grid h-full place-items-center text-center text-sm">
                  {t('已发布报表', 'Published report')} · {label}
                </div>
              ) : (
                <ReportTile
                  expanded={expanded}
                  key={JSON.stringify([item.field, screen?.value, screen?.multiple, filters])}
                  item={item}
                  filters={filters}
                  value={screen?.value ?? ''}
                  multiple={screen?.multiple}
                  generation={generation}
                />
              )
            ) : widget ? (
              render(present(widget, item, enabled), filters)
            ) : (
              <p role="alert">
                {t('原组件已移除，请重新绑定', 'Original widget removed. Rebind it in the editor.')}
              </p>
            )}
          </Motion>
        </div>
        {editing && (
          <>
            <button
              type="button"
              aria-label={label}
              data-testid="screen-move"
              className={
                'absolute inset-0 z-10 touch-none rounded-lg hover:ring-2 hover:ring-cyan-500 ' +
                (item.locked ? 'cursor-pointer' : 'cursor-move')
              }
              onClick={() => editing.select(i)}
              {...events(false)}
              onKeyDown={(e) => {
                const arrows: Record<string, number[]> = {
                  ArrowLeft: [-1, 0],
                  ArrowRight: [1, 0],
                  ArrowUp: [0, -1],
                  ArrowDown: [0, 1],
                };
                const delta = arrows[e.key];
                if (!delta || item.locked) return;
                e.preventDefault();
                const step = e.shiftKey ? 10 : 1;
                editing.commit(i, move(item, delta[0] * step, delta[1] * step, H, e.altKey, 1));
              }}
            />
            {selected && !item.locked && (
              <button
                data-testid="screen-resize"
                aria-label={t('缩放组件', 'Resize widget')}
                className="absolute right-0 bottom-0 z-20 size-5 cursor-se-resize touch-none rounded bg-blue-600 text-white"
                {...events(true)}
              >
                ↘
              </button>
            )}
          </>
        )}
      </section>
    );
  }
  return (
    <div
      ref={root}
      data-testid="screen-canvas"
      data-flow={narrow ? 'stack' : 'free'}
      className={
        'relative mx-auto w-full ' +
        (narrow ? (width < 640 ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-2 gap-3') : '') +
        ' ' +
        (deck.theme !== 'light' ? 'bg-slate-950 text-white' : 'bg-slate-100 text-slate-900')
      }
      style={{
        backgroundColor: gradient ? undefined : paint,
        aspectRatio: narrow ? undefined : '1200 / ' + H,
        backgroundImage: editing
          ? ['radial-gradient(#94a3b855 1px, transparent 1px)', gradient].filter(Boolean).join(',')
          : gradient,
        backgroundSize: editing ? '1.66667% ' + 2000 / H + '%, cover' : undefined,
      }}
    >
      <DashboardViewer
        widgets={board.widgets}
        dashboardPid={board.extension?.analyticsOrigin ? board.pid : undefined}
        layoutConfig={board.layoutConfig}
        hideWidgetActions
        screen={screen}
        reportLink={reportLink}
        surface={(render) =>
          (custom ? stack(items) : flow(items, narrow ? width : 1200)).map(({ item, i }) =>
            tile(ghost?.i === i ? ghost.item : item, i, render),
          )
        }
      />
      {!items.length && (
        <div className="grid min-h-40 place-items-center">
          {t('本页尚未添加组件', 'No widgets on this slide')}
        </div>
      )}
    </div>
  );
}
