import Decimal from 'decimal.js';
export function testWatch(rule?: string, raw?: string, limit?: string) {
  if (!raw || !decimal.test(raw)) return;
  if (rule === 'PRESENT') return true;
  if (!limit || !decimal.test(limit)) return;
  if (rule === 'GT') return new Decimal(raw).gt(limit);
  if (rule === 'LT') return new Decimal(raw).lt(limit);
}
import type { Box } from './grid/PaperSheet';

const decimal = /^-?[0-9]{1,64}(?:\.[0-9]{1,32})?$/;
export function validWatch(
  { rule, cell, limit }: { rule?: string; cell?: string; limit?: string },
  once: boolean,
) {
  if (!rule) return true;
  if (!cell?.trim() || cell.trim().length > 128) return false;
  if (rule === 'GT' || rule === 'LT') return decimal.test(limit ?? '');
  return rule === 'PRESENT' || (!once && (rule === 'RISE' || rule === 'FALL'));
}

// Match MetricWatch.value for the loaded page. The sealed run checks all pages.
export function watchCells(boxes: Pick<Box, 'id' | 'raw' | 'row' | 'column'>[]) {
  const values = new Map<string, { key: string; raw: string } | null>();
  for (const { id, raw, row, column } of boxes) {
    const key = JSON.stringify([row, column, raw]);
    if (
      !id ||
      id.trim() !== id ||
      id.length > 128 ||
      !raw ||
      !decimal.test(raw) ||
      (values.has(id) && values.get(id)?.key !== key)
    )
      values.set(id, null);
    else values.set(id, { key, raw });
  }
  return [...values].flatMap(([id, v]) => (v ? [{ id, raw: v.raw }] : []));
}
