import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLabel, buttonClass, inputClass } from '../grid/GridSetup';
import type { NativeChart, ReportStage } from '../report';
import { type Frame, reconcile, moveFrames, styleFor } from './stageLayout';
const themes = {
  night: 'bg-slate-950',
  ocean: 'bg-gradient-to-br from-blue-950 to-teal-700',
  paper: 'bg-slate-100',
};
const grid = {
  gridTemplateColumns: 'repeat(24,minmax(0,1fr))',
  gridTemplateRows: 'repeat(16,minmax(0,1fr))',
};
export function StageEditor({
  charts,
  stage,
  onChange,
}: {
  charts: NativeChart[];
  stage?: ReportStage;
  onChange: (s?: ReportStage) => void;
}) {
  const t = useLabel(),
    [selected, pick] = useState<string[]>([]),
    [page, go] = useState(1),
    [pending, preview] = useState<Frame[]>(),
    [bad, warn] = useState(false);
  const drag = useRef<
    | { ids: string[]; x: number; y: number; frame: Frame; resize: boolean; items?: Frame[] }
    | undefined
  >(undefined);
  const canvas = useRef<HTMLDivElement>(null);
  const fresh = () =>
    reconcile(
      { seconds: 8, theme: 'night', effect: 'fade', items: [] },
      charts.map((c) => c.id),
    );
  if (!stage)
    return (
      <button className={buttonClass} disabled={!charts.length} onClick={() => onChange(fresh())}>
        {t('设计大屏', 'Design screen')}
      </button>
    );
  const items = pending ?? stage.items;
  const active = stage.items.find((f) => selected.includes(f.id) && f.page === page);
  const patch = (p: Partial<Frame>) => {
    const next = moveFrames(stage.items, selected, p);
    warn(next === stage.items);
    if (next !== stage.items) {
      onChange({ ...stage, items: next });
      if (p.page) go(p.page);
    }
  };
  return (
    <div className="space-y-2 rounded-xl border p-3" data-testid="stage-editor">
      <div className="flex flex-wrap items-center gap-2">
        <b>{t('大屏画布', 'Screen canvas')}</b>
        <select
          className={inputClass}
          value={page}
          aria-label={t('画布页', 'Screen page')}
          onChange={(e) => {
            go(+e.target.value);
            pick([]);
          }}
        >
          {Array.from({ length: 12 }, (_, i) => (
            <option value={i + 1} key={i}>
              #{i + 1} · {items.filter((f) => f.page === i + 1).length}
            </option>
          ))}
        </select>
        <select
          className={inputClass}
          value={stage.theme}
          aria-label={t('大屏主题', 'Screen theme')}
          onChange={(e) => onChange({ ...stage, theme: e.target.value as ReportStage['theme'] })}
        >
          <option value="night">{t('夜空', 'Night')}</option>
          <option value="ocean">{t('海洋', 'Ocean')}</option>
          <option value="paper">{t('白纸', 'Paper')}</option>
        </select>
        <select
          className={inputClass}
          value={stage.effect}
          aria-label={t('切换动效', 'Transition')}
          onChange={(e) => onChange({ ...stage, effect: e.target.value as ReportStage['effect'] })}
        >
          <option value="none">{t('无动效', 'None')}</option>
          <option value="fade">{t('淡入', 'Fade')}</option>
          <option value="slide">{t('滑入', 'Slide')}</option>
        </select>
        <label>
          {t('轮播秒数', 'Interval')}
          <input
            type="number"
            min={3}
            max={120}
            className={inputClass + ' w-20'}
            value={stage.seconds}
            onChange={(e) =>
              onChange({
                ...stage,
                seconds: Math.max(3, Math.min(120, Math.floor(+e.target.value))),
              })
            }
          />
        </label>
        <button
          className={buttonClass}
          onClick={() => {
            go(1);
            pick([]);
            onChange(fresh());
          }}
        >
          {t('自动排列', 'Auto arrange')}
        </button>
        <button className={buttonClass} onClick={() => onChange(undefined)}>
          {t('取消大屏', 'Disable screen')}
        </button>
      </div>
      <p>
        {t(
          '拖动标题区移动，右下角缩放。按 Shift 多选后可以组合。空白页不轮播。',
          'Drag to move or use the bottom corner to resize. Shift selects a group. Empty pages are skipped.',
        )}
      </p>
      <div
        ref={canvas}
        className={'grid aspect-video w-full rounded-xl p-1 select-none ' + themes[stage.theme]}
        style={grid}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !canvas.current) return;
          const dx = Math.round(((e.clientX - d.x) * 24) / canvas.current.clientWidth),
            dy = Math.round(((e.clientY - d.y) * 16) / canvas.current.clientHeight);
          const changes = d.resize
            ? { w: d.frame.w + dx, h: d.frame.h + dy }
            : { x: d.frame.x + dx, y: d.frame.y + dy };
          d.items = moveFrames(stage.items, d.ids, changes);
          warn(d.items === stage.items);
          preview(d.items);
        }}
        onPointerCancel={() => {
          drag.current = undefined;
          preview(undefined);
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = undefined;
          preview(undefined);
          if (d?.items && d.items !== stage.items) onChange({ ...stage, items: d.items });
        }}
      >
        {items
          .filter((f) => f.page === page)
          .map((f) => (
            <button
              key={f.id}
              data-frame={f.id}
              aria-pressed={selected.includes(f.id)}
              style={styleFor(f)}
              className={
                'relative m-1 flex touch-none flex-col items-start justify-between overflow-hidden rounded-lg border-2 p-3 text-left ' +
                (selected.includes(f.id)
                  ? 'border-cyan-400 bg-blue-100'
                  : 'border-transparent bg-white')
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ')
                  pick(
                    stage.items
                      .filter((r) => r.id === f.id || (f.bundle && r.bundle === f.bundle))
                      .map((r) => r.id),
                  );
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                const group = stage.items
                  .filter((r) => r.id === f.id || (f.bundle && r.bundle === f.bundle))
                  .map((r) => r.id);
                if (e.shiftKey) {
                  pick(
                    selected.includes(f.id)
                      ? selected.filter((k) => !group.includes(k))
                      : [...new Set([...selected, ...group])],
                  );
                  return;
                }
                const resize = (e.target as HTMLElement).dataset.resize === 'true';
                const ids = resize ? [f.id] : selected.includes(f.id) ? selected : group;
                pick(ids);
                warn(false);
                drag.current = {
                  ids,
                  x: e.clientX,
                  y: e.clientY,
                  frame: stage.items.find((r) => ids.includes(r.id))!,
                  resize,
                };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
            >
              <strong className="max-w-full truncate">
                {charts.find((c) => c.id === f.id)?.title}
              </strong>
              <small>
                {f.w} × {f.h} {f.bundle ? ' · ' + t('组合', 'Group') + f.bundle : ''}
              </small>
              <span data-resize="true" className="absolute right-0 bottom-0 cursor-se-resize p-2">
                ◢
              </span>
            </button>
          ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {active && (
          <>
            <label>
              {t('移至页', 'Move to page')}
              <select
                value={active.page}
                className={inputClass}
                onChange={(e) => patch({ page: +e.target.value })}
              >
                {Array.from({ length: 12 }, (_, i) => (
                  <option value={i + 1} key={i}>
                    #{i + 1}
                  </option>
                ))}
              </select>
            </label>
            {(['x', 'y', 'w', 'h'] as const).map((k, i) => (
              <label key={k}>
                {['X', 'Y', t('宽', 'Width'), t('高', 'Height')][i]}
                <input
                  className={inputClass + ' w-16'}
                  type="number"
                  disabled={i > 1 && selected.length > 1}
                  value={active[k]}
                  onChange={(e) => patch({ [k]: +e.target.value })}
                />
              </label>
            ))}
            <button
              className={buttonClass}
              disabled={selected.length < 2}
              onClick={() =>
                patch({
                  bundle: Array.from({ length: 12 }, (_, i) => i + 1).find(
                    (n) => !stage.items.some((f) => f.bundle === n),
                  ),
                })
              }
            >
              {t('组合组件', 'Group tiles')}
            </button>
            <button
              className={buttonClass}
              disabled={!active.bundle}
              onClick={() => patch({ bundle: undefined })}
            >
              {t('取消组合', 'Ungroup')}
            </button>
          </>
        )}
        {bad && (
          <span role="alert">{t('超出边界或与其他组件重叠', 'Out of bounds or overlapping')}</span>
        )}
      </div>
    </div>
  );
}
type Position = { index: number; paused: boolean };
export type Rotation = [
  Position,
  import('react').Dispatch<import('react').SetStateAction<Position>>,
];
export function StageView({
  stage,
  children,
  rotation,
}: {
  rotation: Rotation;
  stage?: ReportStage;
  children: ReactNode[];
}) {
  const t = useLabel(),
    host = useRef<HTMLDivElement>(null);
  const [{ index, paused }, setRotation] = rotation;
  const [small, compact] = useState(true);
  const pause = (next: boolean) =>
    setRotation((prev) => (prev.paused === next ? prev : { ...prev, paused: next }));
  const pages = Array.from(new Set(stage?.items.map((i) => i.page))).sort((a, b) => a - b);
  const seconds = stage?.seconds;
  const page = pages[index % pages.length];
  useEffect(() => {
    const root = host.current;
    if (!root) return;
    const ob = new ResizeObserver(([r]) => compact(r.contentRect.width < 800));
    ob.observe(root);
    return () => ob.disconnect();
  }, [seconds]);
  useEffect(() => {
    if (!seconds || paused || pages.length < 2) return;
    const timer = setInterval(() => {
      if (!document.hidden)
        setRotation((prev) =>
          prev.paused ? prev : { ...prev, index: (prev.index + 1) % pages.length },
        );
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [seconds, paused, pages.length, setRotation]);
  if (!stage)
    return (
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,330px),1fr))' }}
      >
        {children}
      </div>
    );
  return (
    <div
      ref={host}
      data-testid="stage-view"
      data-page={page}
      className={'space-y-2 overflow-auto rounded-xl p-3 ' + themes[stage.theme]}
    >
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-white p-2">
        {pages.map((n, i) => (
          <button
            key={n}
            className={buttonClass}
            aria-pressed={page === n}
            onClick={() => {
              setRotation({ index: i, paused: true });
            }}
          >
            {t('大屏', 'Screen')} {n}
          </button>
        ))}
        {pages.length > 1 && (
          <button className={buttonClass} onClick={() => pause(!paused)}>
            {paused ? t('恢复轮播', 'Resume rotation') : t('暂停轮播', 'Pause rotation')}
          </button>
        )}
        <button
          className={buttonClass}
          onClick={() =>
            void (
              document.fullscreenElement
                ? document.exitFullscreen()
                : host.current?.requestFullscreen()
            )?.catch(() => {})
          }
        >
          {t('切换全屏', 'Toggle fullscreen')}
        </button>
      </div>
      <div
        key={page}
        className={
          'grid gap-2 ' +
          (stage.effect === 'none'
            ? ''
            : 'motion-safe:animate-in ' +
              (stage.effect === 'slide' ? 'slide-in-from-right-6' : 'fade-in'))
        }
        style={small ? undefined : { ...grid, height: 'max(680px,calc(100vh - 120px))' }}
        onPointerDown={() => pause(true)}
        onFocus={() => pause(true)}
      >
        {stage.items
          .filter((f) => f.page === page)
          .sort((a, b) => a.y - b.y || a.x - b.x)
          .map((f) => (
            <div
              key={f.id}
              data-tile={f.id}
              className="min-w-0 overflow-auto rounded-xl bg-white"
              style={small ? undefined : styleFor(f)}
            >
              {children[stage.items.indexOf(f)]}
            </div>
          ))}
      </div>
    </div>
  );
}
