import { useState } from 'react';
import {
  inputClass,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import type { Dashboard } from '../types';
import { dashboardService } from '../services/dashboardService';
import { Canvas } from './Canvas';
import { readDeck, createTile, type Tile, type Deck, binding } from './deck';
import { capture, applyLayout, arrange, available, mobile, publish, themes } from './studio';
import { control } from './controls';

const box = inputClass + ' min-w-0 w-full';
const group = 'grid min-w-0 gap-2 border-t pt-2';
type Props = {
  board: Dashboard;
  deck: Deck;
  slide: number;
  index: number;
  change: (d: Deck) => void;
  edit: (tile: Partial<Tile>) => void;
  add: (tile: Tile) => void;
};
export function Tools({ board, deck, slide, index, change, edit, add }: Props) {
  const t = useLabel();
  const [tab, set] = useState(0);
  const [catalog, load] = useState<Dashboard[] | null>();
  const [query, search] = useState('');
  const item = deck.slides[slide].items[index];
  const widget = !item?.shared && board.widgets.find((w) => w.id === item?.ref);
  const assets = deck.assets ?? [],
    dimensions = deck.dimensions ?? [],
    rules = deck.rules ?? [];
  const { params } = binding(deck);
  const update = (part: Partial<Deck>) => change({ ...deck, ...part });
  const templates = deck.templates ?? [];
  const market = (catalog ?? [])
    .filter((d) => d.pid !== board.pid && d.status === 'published')
    .flatMap((d) =>
      (readDeck(d.layoutConfig.screen)?.templates ?? []).map((template) => ({
        name: d.title,
        template,
      })),
    );
  const m = item && mobile(item, index);
  const options = params.map((p) => (
    <option key={p.id} value={p.id}>
      {p.label}
    </option>
  ));
  const actions = {
    clear: t('清空', 'Clear'),
    set: t('赋值', 'Set'),
    hide: t('隐藏', 'Hide'),
    show: t('显示', 'Show'),
    disable: t('禁用', 'Disable'),
    enable: t('启用', 'Enable'),
    refresh: t('刷新', 'Refresh'),
  };
  const entries = catalog
    ?.flatMap((d) => (d.pid && d.pid !== board.pid ? available(d).map((a) => ({ a, d })) : []))
    .filter(({ d, a }) => (d.title + ' ' + a.name).toLowerCase().includes(query.toLowerCase()));
  return (
    <div className="grid gap-2 rounded-lg border bg-white p-2">
      <div className="flex flex-wrap gap-1">
        {[
          t('模板市场', 'Templates'),
          t('组件库', 'Library'),
          t('多维联动', 'Linkage'),
          t('移动端', 'Mobile'),
          t('实时', 'Live'),
        ].map((title, i) => (
          <button
            key={title}
            data-testid={'studio-tab-' + (i + 1)}
            className={control + ' aria-pressed:bg-blue-100'}
            aria-pressed={tab === i + 1}
            onClick={() => {
              set(tab === i + 1 ? 0 : i + 1);
              if (i <= 1) {
                load(undefined);
                void dashboardService
                  .list({ status: 'published', pageSize: 100 })
                  .then(load)
                  .catch(() => load(null));
              }
            }}
          >
            {title}
          </button>
        ))}
      </div>
      {tab === 1 && (
        <div className="grid gap-2 sm:grid-cols-3">
          {(['focus', 'grid', 'brief'] as const).map((style, i) => {
            const preview = arrange(deck, slide, style);
            return (
              <button
                data-testid={'template-' + style}
                key={style}
                className="rounded-md p-2 text-left text-white"
                style={{ background: themes[preview.theme][0] }}
                onClick={() => change(preview)}
              >
                <div className="mb-1 grid h-16 grid-flow-col grid-rows-2 gap-1">
                  {[0, 1, 2, 3].map((n) => (
                    <span
                      key={n}
                      className={
                        'rounded bg-white/30 ' + (style !== 'grid' && !n ? 'row-span-2' : '')
                      }
                      style={{ borderTop: '2px solid ' + themes[preview.theme][1] }}
                    />
                  ))}
                </div>
                {
                  [
                    t('深海 · 核心指标', 'Ocean · Focus'),
                    t('松绿 · 矩阵', 'Forest · Matrix'),
                    t('霞光 · 简报', 'Sunset · Brief'),
                  ][i]
                }
              </button>
            );
          })}
          <p className="col-span-full text-xs">
            {t(
              '应用到当前页，沿用组件和绑定。主题作用于整套大屏。',
              'Apply layout to this slide and theme to all slides. Bindings are kept.',
            )}
          </p>
          <button
            data-testid="template-publish"
            className={control}
            disabled={!item || templates.length >= 12}
            onClick={() => update({ templates: [...templates, capture(deck, slide)] })}
          >
            {t('分享当前页布局', 'Share page layout')}
          </button>
          <p className="col-span-full text-xs">
            {t(
              '保存并发布看板后，授权用户可以复用布局。只分享位置、移动排版和主题。',
              'Publish the saved board to share geometry, mobile layout and theme with readers.',
            )}
          </p>
          {templates.map((v, i) => (
            <button
              className={control}
              key={i}
              onClick={() => update({ templates: templates.filter((_, j) => i !== j) })}
            >
              {t('撤下', 'Remove')} · {v.name}
            </button>
          ))}
          {market.map(({ name, template }, i) => (
            <button
              className={control}
              key={'m' + i}
              data-testid="template-use"
              disabled={template.slots.length !== deck.slides[slide].items.length}
              onClick={() => change(applyLayout(deck, slide, template))}
            >
              {name} · {template.name} ({template.slots.length})
            </button>
          ))}
        </div>
      )}
      {tab === 2 && (
        <div className={group}>
          <p>
            {t(
              '保存大屏并发布源看板后，授权读者可跨看板引用指定版本。',
              'Save and publish the source dashboard to share versions with its readers.',
            )}
          </p>
          {widget && (
            <button
              className={control}
              data-testid="asset-publish"
              disabled={assets.length >= 48}
              onClick={() =>
                change(
                  publish(
                    deck,
                    widget,
                    typeof widget.config.title === 'string' ? widget.config.title : board.title,
                  ),
                )
              }
            >
              {t('发布所选组件新版本', 'Release selected widget')}
            </button>
          )}
          {assets.map((a, i) => (
            <div key={i}>
              {a.name} · v{a.version}{' '}
              <button
                className={control}
                onClick={() =>
                  update({
                    assets: assets.map((b, j) => (j === i ? { ...b, retired: !b.retired } : b)),
                  })
                }
              >
                {a.retired ? t('恢复', 'Restore') : t('下架', 'Retire')}
              </button>
            </div>
          ))}
          <input
            className={box}
            placeholder={t('搜索已发布看板及组件', 'Find published boards or widgets')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {catalog === null
            ? t('无法访问组件库', 'Library unavailable')
            : !entries
              ? t('正在加载…', 'Loading…')
              : !entries.length
                ? t('暂无可引用版本', 'No shared versions')
                : entries.map(({ a, d }) => {
                    const replace = item?.shared?.pid === d.pid && item.ref === a.id;
                    return (
                      <button
                        key={d.pid + ':' + a.id + ':' + a.version}
                        data-testid="asset-use"
                        className={control}
                        onClick={() => {
                          const shared = { pid: d.pid!, version: a.version };
                          const title = (a.name + ' · v' + a.version).slice(0, 160);
                          if (replace) edit({ shared, title });
                          else add({ ...createTile('widget', a.id, title), shared });
                        }}
                      >
                        {replace ? t('切换', 'Switch') : t('引用', 'Use')} · {d.title} / {a.name} ·
                        v{a.version}
                      </button>
                    );
                  })}
        </div>
      )}
      {tab === 3 && (
        <div className={group}>
          <p>
            {t(
              '各维度的筛选同时生效。映射当前组件的字段或报表参数，留空则忽略。',
              'Filters combine. Map a field or report parameter on the selected tile, or leave blank.',
            )}
          </p>
          {dimensions.map((d, i) => {
            const patch = (part: Partial<typeof d>) =>
              update({
                dimensions: dimensions.map((v) => (v.id === d.id ? { ...v, ...part } : v)),
              });
            return (
              <div key={d.id} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-1">
                <input
                  className={box}
                  data-testid="dimension-label"
                  value={d.label}
                  maxLength={160}
                  onChange={(e) => patch({ label: e.target.value })}
                />
                <input
                  className={box}
                  data-testid="dimension-options"
                  placeholder={t('逗号分隔选项', 'Choices, CSV')}
                  value={d.choices}
                  maxLength={1024}
                  onChange={(e) => patch({ choices: e.target.value })}
                />
                <input
                  className={box}
                  data-testid="dimension-map"
                  disabled={!item || item.source === 'heading'}
                  placeholder={t('目标字段', 'Target field')}
                  value={item?.fields?.[d.id] ?? ''}
                  maxLength={160}
                  onChange={(e) => edit({ fields: { ...item?.fields, [d.id]: e.target.value } })}
                />
                <button
                  className={control}
                  onClick={() =>
                    update({
                      dimensions: dimensions.filter((_, j) => j !== i),
                      rules: rules.filter((r) => r.source !== d.id && r.target !== d.id),
                    })
                  }
                >
                  ×
                </button>
              </div>
            );
          })}
          <button
            className={control}
            data-testid="dimension-add"
            disabled={dimensions.length >= 8}
            onClick={() =>
              update({
                dimensions: [
                  ...dimensions,
                  {
                    id: 'd' + crypto.randomUUID().replaceAll('-', ''),
                    label: t('维度', 'Dimension') + (dimensions.length + 1),
                    choices: '',
                  },
                ],
              })
            }
          >
            {t('添加筛选维度', 'Add dimension')}
          </button>
          {rules.map((r, i) => {
            const patch = (part: Partial<typeof r>) =>
              update({ rules: rules.map((v, j) => (i === j ? { ...v, ...part } : v)) });
            return (
              <div key={i} className="grid grid-cols-3 gap-1 rounded bg-slate-50 p-2">
                <select
                  className={box}
                  value={r.source}
                  onChange={(e) => patch({ source: e.target.value })}
                >
                  {options}
                </select>
                <select
                  className={box}
                  value={r.condition}
                  onChange={(e) => patch({ condition: e.target.value as typeof r.condition })}
                >
                  {['eq', 'ne', 'empty', 'filled'].map((k, j) => (
                    <option key={k} value={k}>
                      {
                        [
                          t('等于', 'Equals'),
                          t('不等于', 'Not equal'),
                          t('为空', 'Empty'),
                          t('非空', 'Filled'),
                        ][j]
                      }
                    </option>
                  ))}
                </select>
                <input
                  className={box}
                  data-testid="rule-test"
                  maxLength={160}
                  value={r.test}
                  onChange={(e) => patch({ test: e.target.value })}
                />
                <select
                  className={box}
                  data-testid="rule-action"
                  value={r.action}
                  onChange={(e) => patch({ action: e.target.value as typeof r.action })}
                >
                  {Object.entries(actions).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                {r.action !== 'refresh' && (
                  <select
                    className={box}
                    value={r.target}
                    onChange={(e) => patch({ target: e.target.value })}
                  >
                    {options}
                  </select>
                )}
                {r.action === 'set' && (
                  <input
                    className={box}
                    maxLength={160}
                    data-testid="rule-value"
                    value={r.value}
                    onChange={(e) => patch({ value: e.target.value })}
                  />
                )}
                <button
                  className={control}
                  onClick={() => update({ rules: rules.filter((_, j) => j !== i) })}
                >
                  {t('删除规则', 'Remove rule')}
                </button>
              </div>
            );
          })}
          <button
            className={control}
            data-testid="rule-add"
            disabled={!params.length || rules.length >= 32}
            onClick={() =>
              update({
                rules: [
                  ...rules,
                  {
                    source: params[0].id,
                    condition: 'eq',
                    test: '',
                    target: params[params.length - 1].id,
                    action: 'clear',
                    value: '',
                  },
                ],
              })
            }
          >
            {t('参数变化时执行…', 'On parameter change…')}
          </button>
        </div>
      )}
      {tab === 4 && m && (
        <div className="flex flex-wrap gap-2">
          <label>
            {t('移动端顺序', 'Mobile order')}
            <input
              data-testid="mobile-order"
              type="number"
              className={box}
              value={m.order}
              onChange={(e) =>
                edit({
                  mobile: { ...m, order: Math.max(0, Math.min(1200, Math.round(+e.target.value))) },
                })
              }
            />
          </label>
          <label>
            {t('高度', 'Height')}
            <input
              data-testid="mobile-height"
              className={box}
              type="number"
              value={m.height}
              onChange={(e) =>
                edit({
                  mobile: {
                    ...m,
                    height: Math.max(72, Math.min(1200, Math.round(+e.target.value))),
                  },
                })
              }
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={m.hidden}
              onChange={(e) => edit({ mobile: { ...m, hidden: e.target.checked } })}
            />
            {t('手机隐藏', 'Hide on mobile')}
          </label>
          <button className={control} onClick={() => edit({ mobile: undefined })}>
            {t('恢复自动布局', 'Use automatic layout')}
          </button>
        </div>
      )}
      {tab === 4 && (
        <div
          data-testid="mobile-preview"
          className="mx-auto max-h-96 w-full max-w-[390px] overflow-auto rounded-2xl border-4 border-slate-800"
        >
          <Canvas board={board} deck={deck} slide={slide} generation={0} />
        </div>
      )}
      {tab === 5 && (
        <div className={group}>
          <label>
            {t(
              '推送模型编码，逗号分隔，留空停用',
              'Live model codes, comma separated. Clear to disable.',
            )}
            <input
              className={box}
              maxLength={1024}
              data-testid="live-model"
              value={deck.live ?? ''}
              onChange={(e) => update({ live: e.target.value })}
            />
          </label>
          <label>
            {t('刷新动画', 'Refresh effect')}
            <select
              className={box}
              value={deck.motion ?? 'off'}
              onChange={(e) => update({ motion: e.target.value as Deck['motion'] })}
            >
              <option value="off">{t('关闭', 'Off')}</option>
              <option value="rise">{t('上浮', 'Rise')}</option>
              <option value="fade">{t('淡入', 'Fade')}</option>
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
