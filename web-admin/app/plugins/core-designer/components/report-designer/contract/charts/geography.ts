type Point = [number, number];

// Choose a cut through the largest gap between samples. Each connected
// component stays continuous even when a global route crosses that cut.
export function projectPaths(paths: number[][][], polygonIds?: number[]): Point[][] {
  const longitudes = paths.flatMap((path) => path.map(([x]) => x)).sort((a, b) => a - b);
  if (!longitudes.length) return paths.map(() => []);
  const first = longitudes[0],
    last = longitudes[longitudes.length - 1];
  let gap = first + 360 - last,
    center = (first + last) / 2;
  for (let i = 1; i < longitudes.length; i++) {
    const distance = longitudes[i] - longitudes[i - 1];
    if (distance > gap) {
      gap = distance;
      center = (longitudes[i] + longitudes[i - 1]) / 2 + 180;
    }
  }
  let west = Infinity,
    east = -Infinity,
    south = 90,
    north = -90;
  // Keep holes in the same world copy as their exterior ring.
  const anchors = new Map<number, number>();
  const continuous = paths.map((path, index) => {
    let offset = 0,
      min = Infinity,
      max = -Infinity;
    const points = path.map(([lng, lat], i): Point => {
      const delta = i ? lng - path[i - 1][0] : 0;
      if (delta > 180) offset -= 360;
      if (delta < -180) offset += 360;
      const x = lng + offset;
      min = Math.min(min, x);
      max = Math.max(max, x);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
      return [x, lat];
    });
    if (!points.length) return points;
    const polygon = polygonIds?.[index];
    const target = polygon === undefined ? center : (anchors.get(polygon) ?? center);
    const midpoint = (min + max) / 2;
    const shift = 360 * Math.round((target - midpoint) / 360);
    if (polygon !== undefined && !anchors.has(polygon)) anchors.set(polygon, midpoint + shift);
    west = Math.min(west, min + shift);
    east = Math.max(east, max + shift);
    return points.map(([x, y]): Point => [x + shift, y]);
  });
  const k = Math.min(480 / Math.max(0.01, east - west), 196 / Math.max(0.01, north - south));
  return continuous.map((path) =>
    path.map(
      ([x, y]): Point => [300 + k * (x - (west + east) / 2), 141 - k * (y - (north + south) / 2)],
    ),
  );
}

export const validPoint = (x: number, y: number) =>
  Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 90;

// Offset overlapping directed links perpendicular to their common axis.
// Use a canonical segment orientation so reverse trips occupy different lanes.
export function separateRoutes(paths: Point[][]): Point[][] {
  const groups = new Map<string, number[]>();
  paths.forEach(([a, b], i) => {
    const key = [a.join(','), b.join(',')].sort().join('|');
    const ids = groups.get(key) ?? [];
    ids.push(i);
    groups.set(key, ids);
  });
  const result = paths.slice();
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const [[x, y], [tx, ty]] = paths[ids[0]],
      len = Math.hypot(tx - x, ty - y);
    if (!len) continue;
    const gap = Math.min(16, 40 / (ids.length - 1), len / 3);
    ids.forEach((id, i) => {
      const distance = (i - (ids.length - 1) / 2) * gap;
      result[id] = paths[id].map(
        ([px, py]): Point => [px - ((ty - y) * distance) / len, py + ((tx - x) * distance) / len],
      );
    });
  }
  return result;
}
