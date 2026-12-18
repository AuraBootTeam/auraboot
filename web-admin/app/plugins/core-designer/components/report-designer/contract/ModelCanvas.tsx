import { appended } from './preparation';
import { useRef, useState } from 'react';
import { useMetaModels } from '~/shared/designer/datasource/useMetaModels';
import { buttonClass as btn, inputClass as input, useLabel } from './grid/GridSetup';
import { uid } from './grid/commands';
import {
  joinOptions,
  arrange,
  connect,
  parentOf,
  type Recipe,
  type Inspection,
  type Point,
} from './catalog';

type Props = {
  recipe?: Recipe;
  change: (r: Recipe) => void;
  result?: Inspection;
  pick: (code: string, p: Point) => void;
  enabled: boolean;
};
type Drag =
  | { kind: 'model'; code: string }
  | { kind: 'move'; id: string; offset: Point }
  | { kind: 'field'; id: string; key: string };
const bound = (n: number) => Math.max(0, Math.min(5000, Math.round(n)));
export function ModelCanvas({ recipe: r, change, result, pick, enabled }: Props) {
  const t = useLabel();
  const { models, isLoading } = useMetaModels();
  const [query, search] = useState('');
  const [message, warn] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  const [offsets, scroll] = useState<Record<string, number>>({});
  const [zoom, scale] = useState(1);
  const [advice, suggest] = useState<Recipe>();
  const [last, record] = useState<{ before: Recipe; after: Recipe }>();
  const [focus, select] = useState('');
  const [start, arm] = useState<{ id: string; key: string }>();
  const drag = useRef<Drag | undefined>(undefined);
  const points = r ? { ...arrange(r), ...r.positions } : {};
  const width = Math.max(690, ...Object.values(points).map((p) => p.x + 210));
  const height = Math.max(280, ...Object.values(points).map((p) => p.y + 230));
  const items = models.filter((m) =>
    (m.name + ' ' + m.code).toLowerCase().includes(query.trim().toLowerCase()),
  );
  function wire(from: { id: string; key: string }, id: string, key: string) {
    if (!r) return;
    const next = connect(r, from.id, id, from.key, key);
    arm(undefined);
    if (!next) {
      warn(
        t(
          '无法连接。请选择不同表的同类型非空字段，避免回路或指向主表。',
          'Choose matching non-null fields on different tables. Avoid cycles and inbound links to the root.',
        ),
      );
      return;
    }
    warn('');
    select(id);
    change(next);
  }
  function begin(e: React.DragEvent, d: Drag) {
    drag.current = d;
    e.dataTransfer.setData('text/plain', d.kind === 'model' ? d.code : d.id);
    warn('');
  }
  const fields = (id: string) => r?.document.datasets.find((d) => d.id === id)?.fields ?? [];
  return (
    <section
      data-testid="model-canvas"
      className="overflow-hidden rounded-xl border bg-white text-sm"
    >
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <strong className="mr-auto">
          {t('关联画布', 'Relationship canvas')} · {r?.document.datasets.length ?? 0}/8
        </strong>
        <button
          className={btn}
          disabled={!r}
          onClick={() => {
            warn('');
            if (r) {
              const positions = arrange(r);
              change({ ...r, positions });
              if (viewport.current) {
                const span = Math.max(...Object.values(positions).map((p) => p.x + 210));
                scale(
                  Math.min(
                    1,
                    Math.max(0.4, Math.floor((100 * viewport.current.clientWidth) / span) / 100),
                  ),
                );
                viewport.current.scrollTo(0, 0);
              }
            }
          }}
        >
          {t('自动布局', 'Arrange')}
        </button>
        <button
          className={btn}
          aria-label={t('缩小', 'Zoom out')}
          disabled={zoom <= 0.55}
          onClick={() => scale(zoom - 0.15)}
        >
          −
        </button>
        <button onClick={() => scale(1)}>{Math.round(zoom * 100)}%</button>
        <button
          className={btn}
          aria-label={t('放大', 'Zoom in')}
          disabled={zoom >= 1.45}
          onClick={() => scale(zoom + 0.15)}
        >
          ＋
        </button>
      </div>
      <div className="grid grid-cols-[158px_minmax(0,1fr)]">
        <aside className="border-r p-2">
          <input
            className={input + ' w-full'}
            placeholder={t('搜索模型', 'Find models')}
            aria-label={t('搜索模型', 'Find models')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="mt-1 h-64 overflow-auto">
            {!items.length && (isLoading ? t('加载中…', 'Loading…') : t('无匹配项', 'No results'))}
            {items.map((m) => (
              <button
                data-testid={'palette-' + m.code}
                key={m.pid}
                disabled={!enabled}
                draggable={enabled}
                onDragStart={(e) => begin(e, { kind: 'model', code: m.code })}
                onDragEnd={() => (drag.current = undefined)}
                onClick={() => pick(m.code, { x: 20, y: height })}
                className="block w-full cursor-grab truncate rounded px-2 py-2 text-left hover:bg-blue-50 disabled:opacity-50"
                title={m.name + ' · ' + m.code}
              >
                {m.name}
                <small className="block truncate text-slate-500">{m.code}</small>
              </button>
            ))}
          </div>
        </aside>
        <div
          ref={viewport}
          className="overflow-auto bg-slate-50"
          style={{
            height: Math.min(540, Math.max(320, height * zoom)),
            backgroundImage: 'radial-gradient(#cbd5e1 1px, transparent 1px)',
            backgroundSize: '16px 16px',
          }}
        >
          <div
            style={{
              width: width * zoom,
              height: height * zoom,
              minWidth: '100%',
              minHeight: '100%',
            }}
            className="relative overflow-hidden"
            data-testid="model-board"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const d = drag.current;
              drag.current = undefined;
              if (!d) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const x = (e.clientX - rect.left) / zoom,
                y = (e.clientY - rect.top) / zoom;
              if (d.kind === 'model') pick(d.code, { x: bound(x - 86), y: bound(y - 18) });
              if (d.kind === 'move' && r)
                change({
                  ...r,
                  positions: {
                    ...points,
                    [d.id]: { x: bound(x - d.offset.x), y: bound(y - d.offset.y) },
                  },
                });
            }}
          >
            {!r && (
              <div className="absolute top-28 left-8 rounded-lg border border-dashed border-blue-300 bg-white p-5 text-blue-800">
                {enabled
                  ? t(
                      '从左侧拖入模型，选择字段与粒度',
                      'Drop a model here to select fields and grain',
                    )
                  : t('填写共享编码与名称后开始建模', 'Enter a code and name to begin')}
              </div>
            )}
            <div
              style={{
                width,
                height,
                transform: 'scale(' + zoom + ')',
                transformOrigin: 'top left',
              }}
              className="relative"
            >
              <svg width={width} height={height} className="absolute inset-0">
                <defs>
                  <marker
                    id="edge-tip"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M0 0L10 5L0 10Z" fill="#2563eb" />
                  </marker>
                </defs>
                {r?.joins.map((j) => {
                  const p = parentOf(r, j).id,
                    a = points[p],
                    b = points[j.dataset];
                  const q = result?.quality.find((x) => x.dataset === j.dataset);
                  const union = appended(r, j.dataset);
                  const good = j.keys.every((k) => k.detail);
                  const bad =
                    q &&
                    ((q.duplicateKeys && j.unique) ||
                      (q.orphans && j.rejectOrphans) ||
                      (!j.splitEqually && !j.weightField && q.cardinality?.startsWith('N')));
                  const port = (id: string, key: string) => {
                    const index = fields(id).findIndex((f) => f.id === key);
                    return index < 0
                      ? 20
                      : Math.max(40, Math.min(192, 49 + index * 24 - (offsets[id] ?? 0)));
                  };
                  const reverse = b.x < a.x;
                  const x = a.x + (reverse ? 0 : 184),
                    y = a.y + port(p, j.keys[0].master),
                    u = b.x + (reverse ? 184 : 0),
                    v = b.y + port(j.dataset, j.keys[0].detail);
                  const mid = (x + u) / 2;
                  return (
                    <g
                      key={j.dataset}
                      className="cursor-pointer"
                      onClick={() => {
                        select(j.dataset);
                        document
                          .getElementById('mapping-' + j.dataset)
                          ?.scrollIntoView({ block: 'center' });
                      }}
                    >
                      <title>{j.keys.map((k) => k.master + ' → ' + k.detail).join(' + ')}</title>
                      <path
                        d={`M${x} ${y} C${mid} ${y},${mid} ${v},${u} ${v}`}
                        stroke={bad ? '#dc2626' : good ? '#2563eb' : '#94a3b8'}
                        strokeWidth="2"
                        strokeDasharray={good ? undefined : '5 4'}
                        fill="none"
                        markerEnd="url(#edge-tip)"
                      />
                      <rect
                        x={mid - 21}
                        y={(y + v) / 2 - 11}
                        width={42}
                        height="22"
                        rx="6"
                        fill={bad ? '#fee2e2' : '#dbeafe'}
                      />
                      <text
                        x={mid}
                        y={(y + v) / 2 + 4}
                        fontSize="12"
                        fill="#1e3a8a"
                        textAnchor="middle"
                      >
                        {union ? '∪' : (q?.cardinality ?? (good ? '…' : '?'))}
                      </text>
                    </g>
                  );
                })}
              </svg>
              {r?.document.datasets.map((d, i) => (
                <div
                  key={d.id}
                  data-testid={'node-' + d.id}
                  className={
                    'absolute w-[184px] overflow-hidden rounded-lg border bg-white shadow-sm ' +
                    (focus === d.id ? 'ring-2 ring-blue-400' : '')
                  }
                  style={{ left: points[d.id].x, top: points[d.id].y }}
                >
                  <button
                    draggable
                    className={
                      'w-full cursor-move truncate px-3 py-2 text-left font-semibold text-white ' +
                      (i ? 'bg-slate-700' : 'bg-blue-700')
                    }
                    onClick={() => select(d.id)}
                    onDragStart={(e) => {
                      const a = e.currentTarget.getBoundingClientRect();
                      begin(e, {
                        kind: 'move',
                        id: d.id,
                        offset: { x: (e.clientX - a.left) / zoom, y: (e.clientY - a.top) / zoom },
                      });
                    }}
                    onDragEnd={() => (drag.current = undefined)}
                  >
                    {i ? '' : '◆ '}
                    {d.id}
                  </button>
                  <div
                    className="max-h-40 overflow-auto"
                    onScroll={(e) => scroll({ ...offsets, [d.id]: e.currentTarget.scrollTop })}
                  >
                    {fields(d.id).map((f) => (
                      <button
                        key={f.id}
                        data-testid={'port-' + d.id + '-' + f.id}
                        className="flex h-6 w-full items-center gap-1 px-2 py-1 text-xs hover:bg-blue-50 disabled:text-slate-400 aria-pressed:bg-blue-100"
                        aria-pressed={start?.id === d.id && start.key === f.id}
                        disabled={f.nullable || appended(r, d.id)}
                        draggable={!f.nullable && !appended(r, d.id)}
                        title={f.id + ' · ' + f.type}
                        onDragStart={(e) => begin(e, { kind: 'field', id: d.id, key: f.id })}
                        onDragEnd={() => (drag.current = undefined)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          const from = drag.current;
                          if (from?.kind === 'field') {
                            e.stopPropagation();
                            e.preventDefault();
                            wire(from, d.id, f.id);
                          }
                        }}
                        onClick={() =>
                          start ? wire(start, d.id, f.id) : arm({ id: d.id, key: f.id })
                        }
                      >
                        <span className="text-blue-600">{d.grain.includes(f.id) ? '◆' : '○'}</span>
                        <span className="truncate">{f.label}</span>
                        <small className="ml-auto">{f.type}</small>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      {r && r.joins.length > 0 && (
        <div className="space-y-2 border-t p-2 text-sm" data-testid="join-guidance">
          <button
            className={btn}
            type="button"
            onClick={() => suggest(advice === r ? undefined : r)}
          >
            {advice === r
              ? t('放弃关联建议', 'Dismiss mappings')
              : t('推荐关联键', 'Suggest join keys')}
          </button>
          {last && last.after === r && (
            <button
              type="button"
              className={btn}
              onClick={() => {
                change(last.before);
                record(undefined);
              }}
            >
              {t('撤销推荐映射', 'Undo suggested mapping')}
            </button>
          )}
          {advice === r && (
            <>
              <p>
                {t(
                  '仅列主表单一粒度键与明细粒度中的同类型非空字段。应用后请预检匹配率和基数。',
                  'Single parent key, compatible non-null detail grain fields. Check matches and cardinality after applying.',
                )}
              </p>
              {!joinOptions(r).length && (
                <p>{t('无可用建议，请手动配置。', 'No candidate. Configure manually.')}</p>
              )}
              {joinOptions(r).map((o) => (
                <button
                  className={btn}
                  key={o.child + '.' + o.detail}
                  type="button"
                  onClick={() => {
                    const next = connect(r, o.parent, o.child, o.master, o.detail);
                    if (next) {
                      record({ before: r, after: next });
                      change(next);
                      suggest(undefined);
                    }
                  }}
                >
                  {o.parent}.{o.master} → {o.child}.{o.detail} · {o.type}{' '}
                  {o.exact && t('同名', 'matching name')}
                </button>
              ))}
            </>
          )}
        </div>
      )}
      <div className="border-t p-2 text-xs text-slate-600">
        {message ? (
          <span role="alert" className="text-red-700">
            {message}
          </span>
        ) : start ? (
          <button onClick={() => arm(undefined)}>
            {start.id} · {start.key} →{' '}
            {t('请选择目标字段，点此取消', 'Choose a target or click to cancel')}
          </button>
        ) : (
          t(
            '拖动表头调整位置，拖动或依次点击两个字段连线。点击连线编辑映射。',
            'Move headers, drag or click fields to connect. Click an edge to edit mappings.',
          )
        )}
      </div>
    </section>
  );
}

export function Calculations({
  recipe: r,
  change,
}: {
  recipe: Recipe;
  change: (r: Recipe) => void;
}) {
  const t = useLabel();
  const [label, name] = useState(''),
    [left, a] = useState(''),
    [right, b] = useState(''),
    [method, toggle] = useState<'ratio' | 'distinct' | 'weighted' | 'opening' | 'closing'>('ratio');
  const distinct = method === 'distinct',
    summary = !distinct && method !== 'ratio',
    weighted = method === 'weighted';
  const options =
    method !== 'ratio'
      ? r.document.datasets.flatMap((d) =>
          d.fields
            .filter((f) => distinct || ['decimal', 'integer'].includes(f.type))
            .map((f) => ({ id: d.id + '.' + f.id, label: d.id + ' · ' + f.label })),
        )
      : [
          ...r.document.datasets[0].fields.filter((f) => ['decimal', 'integer'].includes(f.type)),
          ...r.document.measures.filter(
            (m) =>
              m.kind === 'metric' ||
              m.kind === 'countRows' ||
              (m.kind === 'aggregate' && m.op === 'sum'),
          ),
        ];
  const labelOf = (id: string) =>
    r.document.datasets[0].fields.find((f) => f.id === id)?.label ??
    r.document.measures.find((m) => m.id === id)?.label ??
    t('来源已变化', 'Source changed');
  const dataset = r.document.datasets.find((d) => d.id === left.split('.')[0]);
  const bases =
    dataset?.fields.filter((f) =>
      weighted ? ['decimal', 'integer'].includes(f.type) : f.type === 'date',
    ) ?? [];
  const valid = (id: string) => options.some((o) => o.id === id);
  const select = (id: string, set: (s: string) => void, title: string) => (
    <select
      aria-label={title}
      className={input + ' max-w-48'}
      value={id}
      onChange={(e) => set(e.target.value)}
    >
      <option value="">{title}</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
  return (
    <section className="space-y-2 rounded-xl border bg-white p-4">
      <strong>{t('非可加指标', 'Non-additive measures')}</strong>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className={input}
          aria-label={t('计算方式', 'Calculation')}
          value={method}
          onChange={(e) => {
            toggle(e.target.value as typeof method);
            a('');
            b('');
          }}
        >
          <option value="ratio">{t('合计比率', 'Ratio of sums')}</option>
          <option value="weighted">{t('加权均值', 'Weighted average')}</option>
          <option value="opening">{t('期初余额', 'Opening balance')}</option>
          <option value="closing">{t('期末余额', 'Closing balance')}</option>
          <option value="distinct">{t('去重计数', 'Distinct count')}</option>
        </select>
        <input
          className={input + ' w-36'}
          aria-label={t('指标名称', 'Measure name')}
          placeholder={t('指标名称', 'Measure name')}
          maxLength={128}
          value={label}
          onChange={(e) => name(e.target.value)}
        />
        {select(
          left,
          (value) => {
            a(value);
            if (summary) b('');
          },
          summary
            ? t('计量字段', 'Measure field')
            : distinct
              ? t('去重字段', 'Distinct field')
              : t('分子', 'Numerator'),
        )}
        {summary && (
          <select
            aria-label={weighted ? t('权重字段', 'Weight field') : t('快照日期', 'Snapshot date')}
            className={input}
            value={right}
            onChange={(e) => b(e.target.value)}
          >
            <option value="">
              {weighted ? t('权重字段', 'Weight field') : t('快照日期', 'Snapshot date')}
            </option>
            {bases.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        )}
        {method === 'ratio' && <>÷ {select(right, b, t('分母', 'Denominator'))}</>}
        <button
          className={btn}
          disabled={
            !label.trim() ||
            !valid(left) ||
            (summary ? !bases.some((f) => f.id === right) : !distinct && !valid(right)) ||
            (r.ratios?.length ?? 0) + (r.distincts?.length ?? 0) + (r.summaries?.length ?? 0) >= 32
          }
          onClick={() => {
            const base = { id: uid(), label: label.trim() };
            if (method !== 'ratio' && method !== 'distinct') {
              const [source, field] = left.split('.');
              change({
                ...r,
                summaries: [
                  ...(r.summaries ?? []),
                  { ...base, dataset: source, field, basis: right, op: method },
                ],
              });
            } else if (distinct) {
              const [dataset, field] = left.split('.');
              change({ ...r, distincts: [...(r.distincts ?? []), { ...base, dataset, field }] });
            } else
              change({
                ...r,
                ratios: [...(r.ratios ?? []), { ...base, numerator: left, denominator: right }],
              });
            name('');
            a('');
            b('');
          }}
        >
          {t('添加计算', 'Add calculation')}
        </button>
      </div>
      <p className="text-xs text-slate-500">
        {t(
          '每个分组重新计算，分母为零时留空。去重忽略空值。',
          'Recomputed per group. Zero divisors return null. Nulls are excluded from distinct counts.',
        )}
      </p>
      <p className="text-xs text-slate-500">
        {t(
          '期初和期末分别汇总分组内最早和最晚有效日期的金额。加权均值按原始权重重新计算。',
          'Balances sum all values on the earliest or latest valid day in the group. Averages use original weights.',
        )}
      </p>
      {[
        ...(r.ratios ?? []),
        ...(r.distincts ?? []).map((m) => ({ ...m, distinct: true })),
        ...(r.summaries ?? []),
      ].map((m) => (
        <div key={m.id} className="flex gap-2">
          {m.label} ·{' '}
          {'basis' in m
            ? (m.op === 'weighted'
                ? t('加权均值', 'Weighted average')
                : m.op === 'opening'
                  ? t('期初余额', 'Opening balance')
                  : t('期末余额', 'Closing balance')) +
              ' · ' +
              [m.field, m.basis]
                .map(
                  (id) =>
                    r.document.datasets
                      .find((d) => d.id === m.dataset)
                      ?.fields.find((f) => f.id === id)?.label ?? t('来源已变化', 'Source changed'),
                )
                .join(' / ')
            : 'field' in m
              ? m.dataset + '.' + m.field
              : [m.numerator, m.denominator].map(labelOf).join(' ÷ ')}
          <button
            className="ml-auto text-blue-700"
            onClick={() =>
              change({
                ...r,
                ratios: r.ratios?.filter((x) => x.id !== m.id),
                summaries: r.summaries?.filter((x) => x.id !== m.id),
                distincts: r.distincts?.filter((x) => x.id !== m.id),
              })
            }
          >
            {t('删除计算', 'Remove calculation')}
          </button>
        </div>
      ))}
    </section>
  );
}
