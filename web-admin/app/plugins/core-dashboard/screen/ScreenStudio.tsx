import { useEffect, useRef, useState } from 'react';
import { AccessFallback } from '~/plugins/core-designer/components/report-designer/contract/ReaderAccess';
import { usePush } from './Live';
import { reconcile } from './studio';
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
function Content({ board, exit, applyToDraft, save, link }: Props) {
  const t = useLabel(),
    root = useRef<HTMLDialogElement>(null);
  const [saved, remember] = useState(() => readDeck(board.layoutConfig?.screen) ?? seed(board));
  const [editing, edit] = useState(false),
    [preview, show] = useState(false),
    [busy, wait] = useState(false);
  const [history, record] = useState([saved]),
    [cursor, seek] = useState(0);
  const [slide, index] = useState(0),
    [paused, pause] = useState(false),
    [hidden, hide] = useState(document.hidden);
  const [generation, refresh] = useState(0),
    [error, warn] = useState(''),
    [message, notice] = useState('');
  const deck = history[cursor],
    count = deck.slides.length;
  const changed = JSON.stringify(saved) !== JSON.stringify(deck);
  const designing = editing && !preview;
  const { panel, params } = binding(deck);
  const ctx = usePanel(panel, params);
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
  useEffect(() => {
    if (!editing || applyToDraft || busy || !board.pid) return;
    const pid = board.pid;
    let stopped = false,
      checking = false;
    async function check() {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const latest = await dashboardService.findByPid(pid);
        if (stopped) return;
        const other = readDeck(latest.layoutConfig?.screen);
        receive(other?.revision !== saved.revision ? other : undefined);
        disconnect(false);
      } catch {
        if (!stopped) disconnect(true);
      } finally {
        checking = false;
      }
    }
    void check();
    const timer = setInterval(check, 5000);
    window.addEventListener('focus', check);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [editing, applyToDraft, busy, board.pid, saved.revision]);
  const difference = remote && reconcile(saved, deck, remote);
  function integrate(side?: 'mine' | 'theirs') {
    if (!remote) return;
    const merged = reconcile(saved, deck, remote, side).deck;
    if (!merged) {
      warn(t('合并后的配置无效', 'Invalid merged layout'));
      return;
    }
    record([remote, merged]);
    remember(remote);
    seek(1);
    index(Math.min(slide, merged.slides.length - 1));
    receive(undefined);
    warn('');
  }
  const go = (delta: number) => index((n) => advance(n, count, delta));
  useClock(deck.refresh, active, tick);
  useClock(deck.rotate, active && !paused && count > 1, () => go(1));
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
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-white px-3 py-2">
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
                disabled={busy}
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
            className="flex flex-wrap items-center gap-2 bg-blue-50 px-3 py-1 text-sm"
            data-testid="coedit"
          >
            {remote && difference ? (
              <>
                {t('协作者已保存新版本', 'Another editor saved a new revision')} ·{' '}
                {difference.conflicts.length} {t('处冲突', 'conflicts')}
                {!difference.conflicts.length ? (
                  <button className={control} data-testid="merge" onClick={() => integrate()}>
                    {t('合并修改', 'Merge changes')}
                  </button>
                ) : (
                  <>
                    <button className={control} onClick={() => integrate('mine')}>
                      {t('冲突处保留我的', 'Keep my conflicting edits')}
                    </button>
                    <button className={control} onClick={() => integrate('theirs')}>
                      {t('冲突处采用远端', 'Use remote conflicting edits')}
                    </button>
                  </>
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
            <Editor board={board} deck={deck} change={change} slide={slide} index={index} />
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
              <div className="mb-2 flex items-center gap-3 rounded bg-white p-2">
                {t('报表联动', 'Report filter')} ·{' '}
                {multiple?.join(' / ') || value || t('全部', 'All')}
                <button className={control} onClick={() => link.emit('')}>
                  {t('清除', 'Clear')}
                </button>
              </div>
            ) : (
              panel && (
                <div className="mb-2">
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
                board={board}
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
