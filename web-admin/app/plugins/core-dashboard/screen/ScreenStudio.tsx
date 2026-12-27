import { useEffect, useRef, useState } from 'react';
import { AccessFallback } from '~/plugins/core-designer/components/report-designer/contract/ReaderAccess';
import { trackPlayback, type Playback } from './playback';
import { usePush } from './Live';
import { reconcile, position } from './studio';
import { dashboardService } from '../services/dashboardService';
import { createPortal } from 'react-dom';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import {
  PanelFields,
  usePanel,
} from '~/plugins/core-designer/components/report-designer/contract/panel/Panel';
import type { Dashboard } from '../types';
import type { DashboardViewerProps } from '../components/DashboardViewer';
import { Canvas } from './Canvas';
import { Editor } from './Editor';
import { advance, binding, height, readDeck, seed, type Deck } from './deck';

type Props = {
  board: Dashboard;
  playback?: Playback;
  exit: () => void;
  applyToDraft?: boolean;
  save?: (deck: Deck) => Promise<Deck | void>;
  link?: DashboardViewerProps['reportLink'];
};
import { control, primary } from './controls';

function useClock(seconds: number, enabled: boolean, fire: () => void) {
  const callback = useRef(fire);
  useEffect(() => {
    callback.current = fire;
  }, [fire]);
  useEffect(() => {
    if (!seconds || !enabled) return;
    const timer = setInterval(() => callback.current(), seconds * 1000);
    return () => clearInterval(timer);
  }, [seconds, enabled]);
}

export default function ScreenStudio(props: Props) {
  const { code } = props.board;
  if (props.applyToDraft || !code) return <Content {...props} />;
  return (
    <AccessFallback
      key={code}
      probe={async (signal) => (await dashboardService.findByCode(code, signal))?.code === code}
    >
      <Content {...props} />
    </AccessFallback>
  );
}
function Content({ board, playback, exit, applyToDraft, save, link }: Props) {
  const t = useLabel(),
    root = useRef<HTMLDialogElement>(null);
  const [saved, remember] = useState(() => readDeck(board.layoutConfig?.screen) ?? seed(board));
  const [editing, edit] = useState(false),
    [preview, show] = useState(false),
    [busy, wait] = useState(false);
  const [history, record] = useState([saved]),
    [cursor, seek] = useState(0);
  const [slide, index] = useState(() => position(saved, playback?.slide)),
    [paused, pause] = useState(playback?.paused ?? false),
    [hidden, hide] = useState(document.hidden);
  const [generation, refresh] = useState(0),
    [error, warn] = useState(''),
    [message, notice] = useState('');
  const deck = history[cursor],
    count = deck.slides.length;
  const changed = JSON.stringify(saved) !== JSON.stringify(deck);
  const designing = editing && !preview;
  const { panel, params } = binding(deck);
  const ctx = usePanel(panel, params, undefined, playback?.values);
  const [zoom, enlarge] = useState<string>();
  const current = deck.slides[slide];
  useEffect(() => {
    if (zoom && !current.items.some((item) => item.uid === zoom)) enlarge(undefined);
  }, [current, zoom]);
  useEffect(() => {
    if (!playback) return;
    playback.pid = board.pid;
    playback.slide = current.uid;
    playback.values = ctx.state.values;
    playback.paused = paused;
  }, [playback, board.pid, current.uid, ctx.state.values, paused]);
  useEffect(() => playback && trackPlayback(playback), [playback]);
  const raw = link?.value ?? String(ctx.state.values.selection ?? '');
  const [value, set] = useState(raw);
  useEffect(() => {
    if (link || deck.choices || !raw) {
      set(raw);
      return;
    }
    const timer = setTimeout(() => set(raw), 350);
    return () => clearTimeout(timer);
  }, [raw, deck.choices, link]);
  const multiple = link?.multiple ?? ctx.state.region?.keys;
  const active = !designing && !hidden && !busy;
  const tick = () => refresh((n) => n + 1);
  const push = usePush(deck.live, active, tick);
  const [remote, receive] = useState<Deck>();
  const [offline, disconnect] = useState(false);
  const [choices, choose] = useState<Record<string, 'mine' | 'theirs'>>({});
  const [liveBoard, display] = useState(board);
  useEffect(() => {
    if (applyToDraft || busy || !board.pid) return;
    const pid = board.pid;
    let stopped = false,
      checking = false;
    const accept = (latest: Dashboard) => {
      if (stopped || latest.pid !== pid) return;
      const other = readDeck(latest.layoutConfig?.screen);
      if (other && other.revision !== saved.revision) {
        display(playback ? latest : { ...board, layoutConfig: latest.layoutConfig });
        receive((prev) => (prev?.revision === other.revision ? prev : other));
      }
      disconnect(false);
    };
    if (playback) playback.update = accept;
    async function check() {
      if (checking || document.hidden) return;
      checking = true;
      try {
        accept(await dashboardService.findByPid(pid));
      } catch {
        if (!stopped) disconnect(true);
      } finally {
        checking = false;
      }
    }
    if (!playback) void check();
    const timer = playback ? undefined : setInterval(check, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
      if (playback) playback.update = undefined;
    };
  }, [editing, applyToDraft, busy, board, playback, saved.revision]);
  const difference = remote && reconcile(saved, deck, remote, choices);
  useEffect(() => choose({}), [remote, deck]);
  function integrate(merged: Deck) {
    if (!remote) return;
    const dirty = JSON.stringify(remote) !== JSON.stringify(merged);
    record(dirty ? [remote, merged] : [remote]);
    remember(remote);
    seek(dirty ? 1 : 0);
    index(position(merged, current.uid, slide));
    receive(undefined);
    warn('');
    if (editing) notice(t('已合并协作者的修改', 'Merged collaborator changes'));
  }
  useEffect(() => {
    if (remote && difference?.deck && !difference.conflicts.length) integrate(difference.deck);
  });
  const go = (delta: number) => index((n) => advance(n, count, delta));
  useClock(deck.refresh, active, tick);
  useClock(deck.rotate, active && !paused && !zoom && count > 1, () => go(1));
  useEffect(() => {
    const element = root.current!;
    element.showModal();
    const update = () => hide(document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => {
      element.close();
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  function close() {
    if (zoom) {
      enlarge(undefined);
      return;
    }
    if (busy) return;
    if (preview) {
      show(false);
      return;
    }
    if (
      !changed ||
      window.confirm(t('放弃未保存的大屏修改？', 'Discard unsaved presentation changes?'))
    )
      exit();
  }
  function change(next: Deck) {
    const items = [...history.slice(0, cursor + 1), next].slice(-60);
    record(items);
    seek(items.length - 1);
    notice('');
    warn('');
  }
  function jump(n: number) {
    seek(n);
    index(Math.min(slide, history[n].slides.length - 1));
    warn('');
    notice('');
  }
  async function commit() {
    if (!save || busy) return;
    const valid = readDeck(deck);
    if (
      !valid ||
      valid.slides.some(
        (s) =>
          !s.items.length ||
          !s.title.trim() ||
          s.items.some((i) => i.source === 'heading' && !i.title.trim()),
      )
    ) {
      warn(
        t(
          '请填写页名、添加内容并检查刷新及轮播间隔',
          'Name each slide, add content and check the intervals',
        ),
      );
      return;
    }
    wait(true);
    warn('');
    try {
      const committed = (await save(valid)) || valid;
      display({ ...board, layoutConfig: { ...board.layoutConfig, screen: committed } });
      remember(committed);
      receive(undefined);
      record([committed]);
      seek(0);
      edit(false);
      show(false);
      notice(
        applyToDraft
          ? t('已应用，请保存看板', 'Applied. Save the dashboard.')
          : t('大屏已保存', 'Presentation saved'),
      );
    } catch (e) {
      warn(
        e instanceof Error && /CHANGED|SCREEN_REVISION_CONFLICT/.test(e.message)
          ? t('布局已变更，请合并最新版本', 'Layout changed. Merge the latest version.')
          : t('保存失败，请检查权限后重试', 'Save failed. Check permissions and retry.'),
      );
    } finally {
      wait(false);
    }
  }
  const label = deck.slides[slide].title;
  const external = link
    ? { value: link.value, multiple: link.multiple, emit: link.emit }
    : undefined;
  const screen =
    external ??
    (panel
      ? {
          value,
          multiple,
          emit: (v: string, keys?: string[]) => {
            ctx.send({
              event: 'pick',
              source: 'screen',
              value: keys?.length ? '' : v,
              region: keys?.length ? { group: 'screen', keys } : undefined,
            });
          },
        }
      : undefined);
  const dimensions = Object.fromEntries(
    (deck.dimensions ?? []).map((d) => [d.id, String(ctx.state.values[d.id] ?? '')]),
  );
  return createPortal(
    <dialog
      ref={root}
      data-testid="big-screen-mode"
      aria-label={t('看板大屏', 'Dashboard presentation')}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (
          zoom ||
          designing ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLTextAreaElement
        )
          return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          go(e.key === 'ArrowRight' ? 1 : -1);
        }
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-slate-100 p-0 text-slate-900"
    >
      <div className="flex h-full flex-col">
        <header
          inert={!!zoom}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-white px-3 py-2"
        >
          <h2 className="mr-auto max-w-full min-w-0 truncate text-base font-semibold">
            {label || board.title}
            {changed ? ' *' : ''}
          </h2>
          {designing ? (
            <>
              <button
                className={control}
                disabled={!cursor || busy}
                onClick={() => jump(cursor - 1)}
              >
                {t('撤销', 'Undo')}
              </button>
              <button
                className={control}
                disabled={cursor >= history.length - 1 || busy}
                onClick={() => jump(cursor + 1)}
              >
                {t('重做', 'Redo')}
              </button>
              <button className={control} disabled={busy} onClick={() => show(true)}>
                {t('试播', 'Preview')}
              </button>
              <button
                data-testid="screen-save"
                className={primary}
                disabled={busy || !!remote}
                onClick={() => void commit()}
              >
                {applyToDraft
                  ? t('应用到看板', 'Apply to dashboard')
                  : t('保存大屏', 'Save presentation')}
              </button>
            </>
          ) : (
            <>
              {count > 1 && (
                <>
                  <button
                    data-testid="screen-prev"
                    className={control}
                    aria-label={t('上一屏', 'Previous slide')}
                    onClick={() => go(-1)}
                  >
                    ←
                  </button>
                  <span data-testid="screen-page" className="text-sm tabular-nums">
                    {slide + 1} / {count}
                  </span>
                  <button
                    data-testid="screen-next"
                    className={control}
                    aria-label={t('下一屏', 'Next slide')}
                    onClick={() => go(1)}
                  >
                    →
                  </button>
                  {deck.rotate > 0 && (
                    <button
                      className={control}
                      data-testid="screen-pause"
                      onClick={() => pause(!paused)}
                    >
                      {paused ? t('继续轮播', 'Resume') : t('暂停轮播', 'Pause')}
                    </button>
                  )}
                </>
              )}
              <button className={control} data-testid="screen-refresh" onClick={tick}>
                {t('刷新数据', 'Refresh data')}
                {deck.refresh ? ' · ' + deck.refresh + 's' : ''}
              </button>
              {save && (
                <button
                  className={control}
                  data-testid="screen-edit"
                  onClick={() => {
                    edit(true);
                    show(false);
                    notice('');
                  }}
                >
                  {preview ? t('返回编排', 'Back to editor') : t('编排大屏', 'Edit presentation')}
                </button>
              )}
              {document.fullscreenEnabled && (
                <button
                  className={control}
                  onClick={() =>
                    void (
                      document.fullscreenElement
                        ? document.exitFullscreen()
                        : root.current!.firstElementChild!.requestFullscreen()
                    ).catch(() => warn(t('浏览器未允许全屏', 'Fullscreen unavailable')))
                  }
                >
                  {t('全屏', 'Fullscreen')}
                </button>
              )}
            </>
          )}
          <button data-testid="big-screen-exit" onClick={close} className={control}>
            {t('退出大屏', 'Exit presentation')}
          </button>
        </header>
        {designing && !applyToDraft && (
          <div
            className="flex max-h-[35dvh] shrink-0 flex-wrap items-center gap-2 overflow-auto bg-blue-50 px-3 py-1 text-sm"
            data-testid="coedit"
          >
            {remote && difference ? (
              <>
                {t('协作者已保存新版本', 'Another editor saved a new revision')} ·{' '}
                {difference.conflicts.length} {t('处冲突', 'conflicts')}
                {difference.details.map(({ path, label, mine, theirs }) => {
                  const field = path.split('.').at(-1)!;
                  const names: Record<string, string> = {
                    title: t('标题', 'Title'),
                    filter: t('筛选', 'Filter'),
                    order: t('顺序', 'Order'),
                    theme: t('主题', 'Theme'),
                    rotate: t('轮播', 'Rotation'),
                    refresh: t('刷新', 'Refresh'),
                    x: 'X',
                    y: 'Y',
                    w: t('宽', 'Width'),
                    h: t('高', 'Height'),
                    field: t('绑定字段', 'Binding'),
                  };
                  const describe = (v: unknown) =>
                    v === undefined
                      ? t('删除', 'Delete')
                      : typeof v === 'object'
                        ? Array.isArray(v) && v.every((x) => typeof x === 'string')
                          ? v.join(' → ')
                          : t('保留配置', 'Keep configuration')
                        : String(v) || t('空', 'Empty');
                  return (
                    <div
                      className="flex w-full flex-wrap items-center gap-2"
                      key={path}
                      data-testid="merge-item"
                    >
                      <span className="max-w-xs truncate font-medium">
                        {label} · {names[field] ?? t('配置', 'Configuration')}
                      </span>
                      {(['mine', 'theirs'] as const).map((side) => {
                        const value = describe(side === 'mine' ? mine : theirs);
                        return (
                          <button
                            key={side}
                            type="button"
                            data-testid={'choose-' + side}
                            aria-pressed={choices[path] === side}
                            className={
                              (choices[path] === side ? primary : control) + ' max-w-xs truncate'
                            }
                            title={value}
                            onClick={() => choose({ ...choices, [path]: side })}
                          >
                            {side === 'mine' ? t('保留我的', 'Mine') : t('采用远端', 'Remote')} ·{' '}
                            {value}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
                {difference.conflicts.length > 0 && (
                  <button
                    className={primary}
                    data-testid="merge"
                    disabled={
                      !difference.deck || difference.conflicts.some((path) => !choices[path])
                    }
                    onClick={() => difference.deck && integrate(difference.deck)}
                  >
                    {t('确认合并', 'Confirm merge')}
                  </button>
                )}
                {!difference.deck && (
                  <span role="alert">
                    {t(
                      '合并后配置无效，请调整冲突项或本地布局',
                      'Invalid combination. Adjust choices or layout.',
                    )}
                  </span>
                )}
              </>
            ) : offline ? (
              t('无法核对远端版本', 'Cannot check remote revision')
            ) : (
              t('协同编辑 · 自动检查已保存的更改', 'Collaboration · checking committed edits')
            )}
          </div>
        )}
        {deck.live && !designing && (
          <p className="px-3 text-xs" data-testid="live-events">
            {push.state === 'ready'
              ? t('推送订阅', 'Live subscription')
              : push.state === 'error'
                ? t('订阅失败', 'Subscription failed')
                : t('等待推送连接', 'Waiting for push')}{' '}
            · {push.events}
          </p>
        )}
        {error && (
          <p role="alert" className="bg-red-50 p-2 text-red-800">
            {error}
          </p>
        )}
        {message && (
          <p role="status" className="bg-emerald-50 p-2 text-emerald-800">
            {message}
          </p>
        )}
        {designing ? (
          <fieldset disabled={busy} className="min-h-0 min-w-0 flex-1 overflow-auto">
            <Editor board={liveBoard} deck={deck} change={change} slide={slide} index={index} />
          </fieldset>
        ) : (
          <div
            className={
              'min-h-0 flex-1 overflow-auto p-2 ' +
              (deck.theme === 'ink' ? 'bg-slate-900' : 'bg-slate-100')
            }
            data-generation={generation + ctx.state.refresh}
          >
            {link ? (
              <div className="mb-2 flex flex-wrap items-center gap-3 rounded bg-white p-2">
                {t('报表联动', 'Report filter')} ·{' '}
                {multiple?.join(' / ') || value || t('全部', 'All')}
                {current.items.length > 0 &&
                  current.items.every(
                    (item) =>
                      item.source === 'widget' &&
                      !item.shared &&
                      liveBoard.widgets.some(
                        (w) => w.id === item.ref && w.type === 'smart-filter-bar',
                      ),
                  ) && (
                    <span className="text-sm text-slate-600">
                      {t(
                        '此页仅用于筛选，退出大屏后可查看报表图表。',
                        'This slide only contains filters. Exit presentation to see report results.',
                      )}
                    </span>
                  )}
                <button className={control} onClick={() => link.emit('')}>
                  {t('清除', 'Clear')}
                </button>
              </div>
            ) : (
              panel && (
                <div inert={!!zoom} className="mb-2">
                  <PanelFields compact ctx={ctx} />
                  {multiple?.length && (
                    <button className={control} onClick={ctx.reset}>
                      {multiple.join(' / ')} ×
                    </button>
                  )}
                </div>
              )
            )}
            <div
              className="mx-auto"
              style={{
                maxWidth:
                  'max(800px, calc((100dvh - ' +
                  (panel || link ? 210 : 80) +
                  'px) * ' +
                  1200 / height(deck.ratio) +
                  '))',
              }}
            >
              <Canvas
                board={liveBoard}
                zoom={zoom}
                enlarge={enlarge}
                deck={deck}
                slide={slide}
                generation={generation + ctx.state.refresh}
                screen={screen && { ...screen, dimensions }}
                reportLink={link}
              />
            </div>
          </div>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
