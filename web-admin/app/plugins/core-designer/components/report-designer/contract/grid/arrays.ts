import Decimal from 'decimal.js';
import type { ArrayExpr, CellExpr, CellSet } from '../report';
import { GridError } from './coordinates';
import { compare, type Matrix, type Scalar } from './lookup';

function transpose(t: Matrix): Matrix {
  return {
    rows: t.cols,
    cols: t.rows,
    data: t.data.map((_, i) => t.data[(i % t.rows) * t.cols + Math.floor(i / t.rows)]),
  };
}
export function arrayValue(
  n: ArrayExpr,
  read: (arg: CellSet) => Matrix,
  evaluate: (arg: CellExpr) => Scalar,
  spend: (count: number) => void,
): Matrix {
  const src = n.input.kind === 'array' ? arrayValue(n.input, read, evaluate, spend) : read(n.input);
  spend(src.data.length);
  const mask = n.op === 'filter' ? read(n.include) : undefined;
  const horizontal =
    n.op === 'filter' ? mask!.rows === 1 && mask!.cols === src.cols && src.cols > 1 : n.byColumn;
  const t = horizontal ? transpose(src) : src;
  const row = (i: number) => t.data.slice(i * t.cols, (i + 1) * t.cols);
  const all = Array.from({ length: t.rows }, (_, i) => i);
  let selected: number[];
  if (n.op === 'filter') {
    if (!mask || mask.data.length !== t.rows || (!horizontal && mask.cols !== 1))
      throw new GridError('FILTER_SHAPE');
    const scalar = (a: CellExpr | { kind: 'literal'; text: string }) =>
      a.kind === 'literal' ? a.text : evaluate(a);
    const rhs = n.criterion ? scalar(n.criterion) : null;
    selected = all.filter((i) => {
      const v = mask.data[i],
        c = compare(v, rhs);
      switch (n.compare) {
        case 'eq':
          return !c;
        case 'ne':
          return !!c;
        case 'lt':
          return c < 0;
        case 'le':
          return c <= 0;
        case 'gt':
          return c > 0;
        case 'ge':
          return c >= 0;
        default:
          return Decimal.isDecimal(v) && !v.isZero();
      }
    });
    if (!selected.length && n.fallback) return { rows: 1, cols: 1, data: [scalar(n.fallback)] };
  } else if (n.op === 'unique') {
    const keys = new Map<string, number>();
    for (const i of all) {
      const key = JSON.stringify(
        row(i).map((v) =>
          typeof v === 'string' ? v.toUpperCase() : v === null ? null : [v.toString()],
        ),
      );
      if (!keys.has(key)) keys.set(key, i);
      else if (n.once) keys.set(key, -1);
    }
    selected = [...keys.values()].filter((i) => i >= 0);
  } else {
    const col = (n.index ?? 1) - 1;
    if (col < 0 || col >= t.cols) throw new GridError('SORT_INDEX');
    selected = all.sort((a, b) => {
      const x = t.data[a * t.cols + col],
        y = t.data[b * t.cols + col];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return (n.order ?? 1) * compare(x, y);
    });
  }
  if (!selected.length) throw new GridError('ARRAY_EMPTY');
  const result = { rows: selected.length, cols: t.cols, data: selected.flatMap(row) };
  return horizontal ? transpose(result) : result;
}
