/** Keep the actual ratio for text. Only the painted track is bounded. */
export function capacityRatio(value: unknown, limit: number) {
  if (!Number.isFinite(limit) || limit <= 0) return null;
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const ratio = Number(value) / limit;
  if (!Number.isFinite(ratio * 100) || ratio < 0) return null;
  return { ratio, width: Math.min(100, ratio * 100) + '%' };
}
