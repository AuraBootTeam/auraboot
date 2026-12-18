import { useState } from 'react';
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
export function polygons(input: string) {
  const data = JSON.parse(input);
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw Error();
  const result: NonNullable<NativeChart['regions']> = [];
  let count = 0;
  for (const feature of data.features) {
    const key = String(feature.properties?.name ?? feature.properties?.code ?? feature.id ?? '');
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
      result.push({ key, rings });
    }
  }
  if (!result.length) throw Error();
  return result;
}
export function Channels({
  chart,
  ds,
  update,
}: {
  chart: NativeChart;
  ds: Dataset;
  update: (patch: Partial<NativeChart>) => void;
}) {
  const t = useLabel(),
    [bad, fail] = useState(false);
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
      {geo && !chart.regions && (
        <p>
          {t(
            '坐标按分组均值投影，使用十进制度。轨迹每个点应有唯一分组。',
            'Coordinates use group means in degrees. Group by individual stops for routes.',
          )}
        </p>
      )}
      {chart.mark === 'region' && (
        <>
          <label>
            {t('区域边界 GeoJSON，按 name 匹配', 'GeoJSON polygons matched by name')}
            <input
              type="file"
              accept=".geojson,.json"
              className="max-w-full"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  if (file.size > 1800000) throw Error();
                  update({ regions: polygons(await file.text()), channels: undefined });
                  fail(false);
                } catch {
                  fail(true);
                }
              }}
            />
          </label>
          {bad && (
            <p role="alert">
              {t(
                '请检查区域名、坐标与闭合边界，最多三万个点。',
                'Check names, coordinates and closed rings. Limit 30,000 points.',
              )}
            </p>
          )}
          {chart.regions && (
            <button onClick={() => update(axes(chart.mark, ds))}>
              {chart.regions.length} · {t('移除边界', 'Remove boundaries')}
            </button>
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
