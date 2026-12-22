import atlas from './newEngland.json';
import { layer } from './layers';
import { useRef, useState } from 'react';
import type { Dataset, NativeChart } from '../report';
import { useLabel, inputClass } from '../grid/GridSetup';
type Mark = NativeChart['mark'];
type Axis = keyof NonNullable<NativeChart['channels']>;
const channels: Partial<Record<Mark, Axis[]>> = {
  scatter: ['x'],
  bubble: ['x', 'size'],
  region: ['x', 'y'],
  track: ['x', 'y', 'order'],
  flow: ['x', 'y', 'toX', 'toY'],
};
const numbers = (ds: Dataset) => ds.fields.filter((f) => ['decimal', 'integer'].includes(f.type));
export function axes(mark: Mark, ds?: Dataset): Partial<NativeChart> {
  const fields = ds ? numbers(ds) : [];
  return {
    mark,
    regions: undefined,
    goal: mark === 'gauge' ? 100 : undefined,
    channels: channels[mark]
      ? Object.fromEntries(channels[mark].map((axis, i) => [axis, fields[i % fields.length]?.id]))
      : undefined,
  };
}
type MatchField = 'name' | 'code' | 'adcode' | 'id';
type Regions = NonNullable<NativeChart['regions']>;
// US Census Bureau, 2024 Cartographic Boundary Files, 1:20m, New England subset.
export function exampleBoundaries(levels: string[]): Regions {
  return atlas
    .filter((r) => !r.parent || levels.length > 1)
    .map((r) => ({ ...r, level: levels[r.parent ? 1 : 0] }));
}
export function replaceLayer(
  chart: NativeChart,
  level: string,
  added: Regions,
  ds: Dataset,
): Partial<NativeChart> {
  const regions = [
    ...(chart.regions ?? []).filter((r) => (r.level ?? chart.levels[0]) !== level),
    ...added,
  ];
  if (!regions.length) return axes('region', ds);
  if (
    regions.length > 250 ||
    regions.reduce((count, r) => count + r.rings.reduce((n, ring) => n + ring.length, 0), 0) > 30000
  )
    throw Error();
  for (const r of regions) {
    if (!r.parent) continue;
    const idx = chart.levels.indexOf(r.level ?? chart.levels[0]);
    if (
      idx < 1 ||
      !layer(regions, chart.levels, chart.levels[idx - 1]).some((parent) => parent.key === r.parent)
    )
      throw Error();
  }
  return { regions, channels: undefined };
}
export function polygons(input: string, match: MatchField = 'name', level?: string) {
  const data = JSON.parse(input);
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw Error();
  const result: NonNullable<NativeChart['regions']> = [];
  const names = new Map<string, string>();
  let count = 0;
  for (const feature of data.features) {
    const raw = match === 'id' ? feature.id : feature.properties?.[match];
    if (typeof raw !== 'string' && !Number.isSafeInteger(raw)) throw Error();
    const key = String(raw).trim();
    const label =
      typeof feature.properties?.name === 'string' ? feature.properties.name.trim() : '';
    const rawParent = feature.properties?.parentCode;
    if (
      rawParent !== undefined &&
      typeof rawParent !== 'string' &&
      !Number.isSafeInteger(rawParent)
    )
      throw Error();
    const parent = rawParent === undefined ? undefined : String(rawParent).trim();
    if (parent !== undefined && (!parent || parent.length > 120)) throw Error();
    const identity = JSON.stringify([label, parent]);
    if (label.length > 120 || (names.has(key) && names.get(key) !== identity)) throw Error();
    names.set(key, identity);
    const geom = feature.geometry;
    if (!key || key.length > 120 || !['Polygon', 'MultiPolygon'].includes(geom.type)) throw Error();
    for (const poly of geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates) {
      if (!Array.isArray(poly) || !poly.length || poly.length > 60 || result.length >= 250)
        throw Error();
      const rings = poly.map((ring: unknown[]) => {
        if (!Array.isArray(ring) || ring.length < 4 || ring.length > 5000) throw Error();
        const points = ring.map((pair) => {
          if (
            !Array.isArray(pair) ||
            !Number.isFinite(pair[0]) ||
            !Number.isFinite(pair[1]) ||
            Math.abs(pair[0]) > 180 ||
            Math.abs(pair[1]) > 90 ||
            ++count > 30000
          )
            throw Error();
          return [pair[0], pair[1]];
        });
        if (String(points[0]) !== String(points.at(-1))) throw Error();
        return points;
      });
      result.push({
        key,
        rings,
        ...(level ? { level } : {}),
        ...(parent ? { parent } : {}),
        ...(label && label !== key ? { label } : {}),
      });
    }
  }
  if (!result.length) throw Error();
  return result;
}
export function Channels({
  chart,
  ds,
  level,
  setTarget,
  update,
}: {
  chart: NativeChart;
  ds: Dataset;
  level: string;
  setTarget: (target: string) => void;
  update: (patch: Partial<NativeChart>) => void;
}) {
  const t = useLabel(),
    [bad, fail] = useState(false),
    [match, setMatch] = useState<MatchField>('name');
  const current = layer(chart.regions ?? [], chart.levels, level);
  const keys = new Set(current.map((r) => r.key));
  const sequence = useRef(0);
  const geo = ['region', 'track', 'flow'].includes(chart.mark);
  const titles = {
    x: geo ? t('经度', 'Longitude') : t('横轴均值', 'Mean X'),
    y: t('纬度', 'Latitude'),
    size: t('气泡大小合计', 'Bubble total'),
    order: t('顺序最小值', 'Minimum order'),
    toX: t('终点经度', 'End longitude'),
    toY: t('终点纬度', 'End latitude'),
  };
  if (chart.mark === 'gauge')
    return (
      <label>
        {t('仪表上限', 'Gauge maximum')}
        <input
          className={inputClass}
          type="number"
          min="0.000001"
          value={chart.goal ?? 100}
          onChange={(e) => update({ goal: Number(e.target.value) })}
        />
      </label>
    );
  if (!channels[chart.mark]) return null;
  return (
    <div className="space-y-2 rounded-lg bg-slate-50 p-2">
      {chart.mark === 'flow' && (
        <p>
          {t(
            '按业务分组和起终点分别汇总，坐标使用十进制度。同组路线共享联动。',
            'Aggregate by category and directed endpoints in degrees. Links select the entire category.',
          )}
        </p>
      )}
      {geo && chart.mark !== 'flow' && !chart.regions && (
        <p>
          {t(
            '坐标按分组均值投影，使用十进制度。轨迹每个点应有唯一分组。',
            'Coordinates use group means in degrees. Group by individual stops for routes.',
          )}
        </p>
      )}
      {chart.mark === 'region' && (
        <>
          <div className="rounded border bg-slate-50 p-2 text-xs">
            <p>
              {t(
                '按代码精确匹配，前导零需要保留。子区可用 parentCode 关联上一层代码，先导入父区。',
                'Use exact codes including leading zeros. Import parents first and use parentCode on child features.',
              )}
            </p>
            {!chart.regions?.length && (
              <button
                type="button"
                data-testid="map-example"
                className="mt-2 rounded border bg-white px-2 py-1 text-blue-700"
                onClick={() => {
                  sequence.current++;
                  fail(false);
                  update({ regions: exampleBoundaries(chart.levels), channels: undefined });
                  setTarget(chart.levels[0]);
                }}
              >
                {t('载入真实边界示例 · 美国新英格兰', 'Load real boundaries · New England')}
              </button>
            )}
            <p className="mt-1 text-slate-600">
              {t(
                '美国人口普查局 2024 · 州代码 25 → 县代码 25017、25025。前两级按州、县配置。',
                'US Census 2024 · State 25 → counties 25017, 25025. Configure state and county as the first two levels.',
              )}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label>
              {t('边界层级', 'Boundary level')}
              <select
                data-testid="boundary-level"
                className={inputClass}
                value={level}
                onChange={(e) => {
                  setTarget(e.target.value);
                  fail(false);
                }}
              >
                {chart.levels.map((id, i) => (
                  <option key={id} value={id}>
                    {i + 1} · {ds.fields.find((f) => f.id === id)?.label ?? id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('匹配属性', 'Match property')}
              <select
                data-testid="boundary-key"
                className={inputClass}
                value={match}
                onChange={(e) => {
                  setMatch(e.target.value as MatchField);
                  fail(false);
                }}
              >
                <option value="name">{t('名称', 'Name')} · name</option>
                <option value="adcode">{t('区划代码', 'Division')} · adcode</option>
                <option value="code">{t('编码', 'Code')} · code</option>
                <option value="id">{t('要素 ID', 'Feature ID')}</option>
              </select>
            </label>
          </div>
          <p>
            {t(
              '导入 GeoJSON 时仅替换当前层级。编码逐字匹配，前导零需用文本保留。',
              'Import GeoJSON to replace this level only. Match exact codes and use text for leading zeros.',
            )}
          </p>
          <label>
            {t('区域边界 GeoJSON', 'GeoJSON boundaries')}
            <input
              key={JSON.stringify([level, match, chart.levels])}
              type="file"
              accept=".geojson,.json"
              className="max-w-full"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const input = e.currentTarget;
                const seq = ++sequence.current;
                input.value = '';
                try {
                  if (file.size > 1800000) throw Error();
                  const regions = polygons(await file.text(), match, level);
                  if (!input.isConnected || seq !== sequence.current) return;
                  update(replaceLayer(chart, level, regions, ds));
                  fail(false);
                } catch {
                  if (input.isConnected && seq === sequence.current) fail(true);
                }
              }}
            />
          </label>
          {bad && (
            <p role="alert">
              {t(
                '未替换边界。请检查父级代码、匹配属性、同码异名、坐标与闭合边界。各层合计最多 250 个多边形、三万个点。',
                'Boundaries unchanged. Check parent codes, keys, conflicting names and closed rings. Limit 250 polygons and 30,000 points across levels.',
              )}
            </p>
          )}
          {current.length > 0 && (
            <div>
              <p data-testid="boundary-summary">
                {keys.size} {t('个区域', 'regions')} · {Array.from(keys).slice(0, 3).join(' / ')}
              </p>
              <button
                type="button"
                onClick={() => {
                  sequence.current++;
                  try {
                    update(replaceLayer(chart, level, [], ds));
                    fail(false);
                  } catch {
                    fail(true);
                  }
                }}
              >
                {current.length} · {t('移除边界', 'Remove boundaries')}
              </button>
            </div>
          )}
        </>
      )}
      {!chart.regions &&
        channels[chart.mark]?.map((k) => (
          <label key={k}>
            {titles[k]}
            <select
              className={inputClass}
              value={chart.channels?.[k] ?? ''}
              onChange={(e) => update({ channels: { ...chart.channels, [k]: e.target.value } })}
            >
              {!numbers(ds).length && (
                <option value="">{t('缺少数值字段', 'Numeric field required')}</option>
              )}
              {numbers(ds).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        ))}
    </div>
  );
}
