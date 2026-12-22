import { Tools } from './Tools';
import { useEffect, useState } from 'react';
import {
  inputClass as input,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import type { Dashboard } from '../types';
import { Canvas, useTileLabel } from './Canvas';
import { createTile, fit, height, reorder, type Deck, type Slide, type Tile } from './deck';
import { control } from './controls';
import { reports, type Published } from './ReportTile';

type Props = {
  board: Dashboard;
  deck: Deck;
  slide: number;
  index: (n: number) => void;
  change: (d: Deck) => void;
};

export function Editor({ board, deck, slide, index, change }: Props) {
  const t = useLabel(),
    name = useTileLabel(board);
  const [chosen, choose] = useState<string>(),
    [snap, toggle] = useState(true),
    [catalog, set] = useState<Published[] | null>();
  const page = deck.slides[slide],
    items = page.items,
    H = height(deck.ratio);
  const select = (i: number) => choose(items[i]?.uid);
  const selected = items.length
      ? Math.max(
          0,
          items.findIndex((item) => item.uid === chosen),
        )
      : -1,
    active = items[selected];
  const widget = active?.shared ? undefined : board.widgets.find((w) => w.id === active?.ref);
  const exploration = widget?.config.visualization?.exploration as
    | { ds?: { fields?: { id: string; label: string }[] } }
    | undefined;
  const fields = exploration?.ds?.fields;
  useEffect(() => {
    const ctl = new AbortController();
    reports(ctl.signal)
      .then((list) => {
        if (!ctl.signal.aborted) set(list);
      })
      .catch(() => {
        if (!ctl.signal.aborted) set(null);
      });
    return () => ctl.abort();
  }, []);
  function patch(part: Partial<Deck>) {
    change({ ...deck, ...part });
  }
  function update(part: Partial<Slide>) {
    patch({ slides: deck.slides.map((s, i) => (i === slide ? { ...s, ...part } : s)) });
  }
  function navigate(n: number) {
    index(n);
    choose(undefined);
  }
  function insert(next: Slide) {
    patch({
      slides: [
        ...deck.slides.slice(0, slide + 1),
        { ...next, uid: crypto.randomUUID() },
        ...deck.slides.slice(slide + 1),
      ],
    });
    navigate(slide + 1);
  }
  function add(tile: Tile) {
    if (items.length >= 60) return;
    const uid = crypto.randomUUID();
    choose(uid);
    update({
      items: [
        ...items,
        fit(
          {
            ...tile,
            uid,
            x: tile.x + (items.length % 8) * 16,
            y: tile.y + (items.length % 8) * 16,
          },
          H,
        ),
      ],
    });
  }
  function edit(part: Partial<Tile>, i = selected) {
    select(i);
    update({ items: items.map((item, k) => (i === k ? fit({ ...item, ...part }, H) : item)) });
  }
  const label = 'grid min-w-0 gap-1 text-xs text-slate-600',
    row = 'flex flex-wrap gap-1',
    box = input + ' w-full min-w-0';
  const palette = board.widgets.map((w) => createTile('widget', w.id, ''));
  return (
    <div className="grid min-h-full grid-cols-1 items-start gap-3 p-3 text-sm lg:grid-cols-[13rem_minmax(0,1fr)_17rem]">
      <aside className="grid gap-3 rounded-lg border bg-white p-3">
        <h3 className="font-semibold">{t('放映页', 'Slides')}</h3>
        <ol className="max-h-48 overflow-y-auto">
          {deck.slides.map((s, i) => (
            <li key={i}>
              <button
                className={
                  'w-full truncate rounded px-2 py-2 text-left ' +
                  (i === slide ? 'bg-blue-50 font-medium text-blue-800' : 'hover:bg-slate-50')
                }
                onClick={() => navigate(i)}
              >
                {i + 1} · {s.title}
              </button>
            </li>
          ))}
        </ol>
        <div className={row}>
          <button
            data-testid="add-slide"
            className={control}
            disabled={deck.slides.length >= 30}
            onClick={() => insert({ title: t('新放映页', 'New slide'), items: [] })}
          >
            {t('新增页', 'Add slide')}
          </button>
          <button
            data-testid="copy-slide"
            className={control}
            disabled={deck.slides.length >= 30}
            onClick={() =>
              insert({ ...page, title: (page.title + t(' 副本', ' copy')).slice(0, 160) })
            }
          >
            {t('复制页', 'Copy slide')}
          </button>
          {[-1, 1].map((d) => (
            <button
              key={d}
              className={control}
              disabled={!deck.slides[slide + d]}
              onClick={() => {
                patch({ slides: reorder(deck.slides, slide, slide + d) });
                navigate(slide + d);
              }}
            >
              {d < 0 ? t('前移', 'Earlier') : t('后移', 'Later')}
            </button>
          ))}
          <button
            className={control}
            disabled={deck.slides.length === 1}
            onClick={() => {
              patch({ slides: deck.slides.filter((_, i) => i !== slide) });
              navigate(Math.max(0, slide - 1));
            }}
          >
            {t('删页', 'Remove slide')}
          </button>
        </div>
        <h3 className="border-t pt-3 font-semibold">{t('复用看板组件', 'Reuse widgets')}</h3>
        <div className="grid max-h-48 gap-1 overflow-auto">
          {palette.map((w) => (
            <button
              className={control + ' truncate text-left'}
              key={w.ref}
              disabled={items.length >= 60}
              onClick={() => add(w)}
            >
              ＋ {name(w)}
            </button>
          ))}
          <button
            className={control}
            disabled={items.length >= 60}
            onClick={() => add(createTile('heading', '', t('标题', 'Heading')))}
          >
            ＋ {t('标题', 'Heading')}
          </button>
        </div>
        <label className={label}>
          {t('添加发布报表', 'Add published report')}
          <select
            data-testid="add-report"
            value=""
            className={box}
            disabled={!catalog?.length || items.length >= 60}
            onChange={(e) => {
              const r = catalog?.find((x) => x.pid === e.target.value);
              if (r)
                add({
                  ...createTile('report', r.pid, r.title),
                  publication: r.analysis ? r.generation : undefined,
                });
            }}
          >
            <option value="">
              {catalog === null
                ? t('无权访问', 'Unavailable')
                : catalog?.length
                  ? t('选择报表', 'Choose report')
                  : t('暂无报表', 'No reports')}
            </option>
            {catalog?.map((r) => (
              <option key={r.pid} value={r.pid}>
                {r.title}
              </option>
            ))}
          </select>
        </label>
        <h3 className="border-t pt-3 font-semibold">{t('图层', 'Layers')}</h3>
        {items
          .map((i, k) => (
            <button
              key={k}
              className={
                control + ' truncate text-left ' + (selected === k ? 'ring-2 ring-blue-500' : '')
              }
              onClick={() => select(k)}
            >
              {k + 1} · {name(i)}
            </button>
          ))
          .reverse()}
      </aside>
      <main className="min-w-0 space-y-3">
        <Tools
          board={board}
          deck={deck}
          slide={slide}
          index={selected}
          change={change}
          edit={edit}
          add={add}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>1200 × {H}</span>
          <label>
            <input type="checkbox" checked={snap} onChange={(e) => toggle(e.target.checked)} />{' '}
            {t('吸附网格', 'Snap to grid')}
          </label>
        </div>
        <Canvas
          deck={deck}
          board={board}
          slide={slide}
          generation={0}
          editing={{ selected, select, snap, commit: (i, item) => edit(item, i) }}
        />
        <p className="text-xs text-slate-600">
          {t(
            '拖动组件或右下角调整大小。方向键微调，Shift 加速，Alt 调整大小。窄屏按从上到下、从左到右排列。',
            'Drag or resize at the corner. Arrows nudge, Shift accelerates and Alt resizes. Narrow screens follow reading order.',
          )}
        </p>
      </main>
      <aside className="grid gap-3 rounded-lg border bg-white p-3">
        <label className={label}>
          {t('页名', 'Slide title')}
          <input
            data-testid="slide-title"
            className={box}
            maxLength={160}
            value={page.title}
            onChange={(e) => update({ title: e.target.value })}
          />
        </label>
        <div className={row}>
          <select
            aria-label={t('画幅', 'Aspect ratio')}
            className={input}
            value={deck.ratio}
            onChange={(e) => {
              const ratio = e.target.value as Deck['ratio'];
              patch({
                ratio,
                slides: deck.slides.map((s) => ({
                  ...s,
                  items: s.items.map((i) =>
                    fit(
                      { ...i, y: (i.y * height(ratio)) / H, h: (i.h * height(ratio)) / H },
                      height(ratio),
                    ),
                  ),
                })),
              });
            }}
          >
            <option value="wide">16:9</option>
            <option value="standard">4:3</option>
          </select>
          <select
            aria-label={t('背景', 'Background')}
            className={input}
            value={deck.theme}
            onChange={(e) => patch({ theme: e.target.value as Deck['theme'] })}
          >
            <option value="ink">{t('深色', 'Dark')}</option>
            <option value="marine">{t('深海', 'Ocean')}</option>
            <option value="forest">{t('松绿', 'Forest')}</option>
            <option value="sunset">{t('霞光', 'Sunset')}</option>
            <option value="light">{t('浅色', 'Light')}</option>
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(['rotate', 'refresh'] as const).map((k) => (
            <label className={label} key={k}>
              {k === 'rotate' ? t('轮播间隔', 'Rotation') : t('自动刷新', 'Refresh')}
              <select
                data-testid={'screen-' + k + '-interval'}
                className={box}
                value={deck[k]}
                onChange={(e) => patch({ [k]: Number(e.target.value) })}
              >
                {[0, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].map((n) => (
                  <option key={n} value={n}>
                    {n ? n + 's' : t('关闭', 'Off')}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <label className={label}>
          {t('全局筛选名称', 'Global filter label')}
          <input
            className={box}
            data-testid="screen-filter"
            maxLength={160}
            value={deck.filter}
            placeholder={t('例如 区域', 'Region')}
            onChange={(e) => patch({ filter: e.target.value })}
          />
        </label>
        {deck.filter && (
          <label className={label}>
            {t(
              '候选值，逗号分隔，留空可自由输入',
              'Choices separated by commas, empty for free text',
            )}
            <input
              data-testid="screen-choices"
              className={box}
              maxLength={1024}
              value={deck.choices}
              onChange={(e) => patch({ choices: e.target.value })}
            />
          </label>
        )}
        {active && (
          <>
            <h3 className="truncate border-t pt-3 font-semibold">{name(active)}</h3>
            {active.source === 'widget' && exploration && (
              <label>
                {t('展示方式', 'View')}
                <select
                  data-testid="screen-view"
                  className={input}
                  value={active.view ?? ''}
                  onChange={(e) => edit({ view: (e.target.value || undefined) as Tile['view'] })}
                >
                  <option value="">{t('跟随原组件', 'Use original view')}</option>
                  <option value="table">{t('表格', 'Table')}</option>
                  <option value="bar">{t('柱状图', 'Bar')}</option>
                  <option value="line">{t('折线图', 'Line')}</option>
                </select>
              </label>
            )}
            {active.source === 'heading' ? (
              <input
                aria-label={t('标题内容', 'Heading text')}
                className={box}
                value={active.title}
                maxLength={160}
                onChange={(e) => edit({ title: e.target.value })}
              />
            ) : (
              <label className={label}>
                {active.source === 'report'
                  ? t('报表路由参数', 'Report route parameter')
                  : t('组件联动字段', 'Linked field')}
                {Array.isArray(fields) ? (
                  <select
                    data-testid="screen-field"
                    className={box}
                    value={active.field}
                    onChange={(e) => edit({ field: e.target.value })}
                  >
                    <option value="">{t('不联动', 'Not linked')}</option>
                    {fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    data-testid="screen-field"
                    className={box}
                    maxLength={160}
                    value={active.field}
                    onChange={(e) => edit({ field: e.target.value })}
                  />
                )}
              </label>
            )}
            <div className="grid grid-cols-2 gap-2">
              {(['x', 'y', 'w', 'h'] as const).map((k) => (
                <label className={label} key={k}>
                  {{ x: 'X', y: 'Y', w: t('宽', 'Width'), h: t('高', 'Height') }[k]}
                  <input
                    type="number"
                    data-testid={'screen-' + k}
                    className={box}
                    disabled={active.locked}
                    value={active[k]}
                    onChange={(e) => edit({ [k]: Number(e.target.value) })}
                  />
                </label>
              ))}
            </div>
            <div className={row}>
              <button className={control} onClick={() => edit({ locked: !active.locked })}>
                {active.locked ? t('解锁', 'Unlock') : t('锁定', 'Lock')}
              </button>
              <button
                className={control}
                disabled={items.length >= 60}
                onClick={() => add({ ...active, locked: false })}
              >
                {t('复制', 'Duplicate')}
              </button>
              <button
                className={control}
                disabled={active.locked}
                onClick={() => update({ items: items.filter((_, i) => i !== selected) })}
              >
                {t('移除', 'Remove')}
              </button>
              {[-1, 1].map((d) => (
                <button
                  key={d}
                  className={control}
                  disabled={active.locked || !items[selected + d]}
                  onClick={() => {
                    update({ items: reorder(items, selected, selected + d) });
                    choose(active.uid);
                  }}
                >
                  {d > 0 ? t('上移一层', 'Raise') : t('下移一层', 'Lower')}
                </button>
              ))}
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
