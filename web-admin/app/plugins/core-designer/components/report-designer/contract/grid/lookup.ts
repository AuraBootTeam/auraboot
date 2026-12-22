import Decimal from 'decimal.js';
import type { CellExpr, CellSet } from '../report';
import { Coordinates, GridError, rectangle } from './coordinates';
type Expr = Extract<CellExpr, { kind: 'lookup' }>;
export type Scalar = Decimal | string | null;
export function compare(a: Scalar, b: Scalar) {
  if (a === null || b === null) return a === b ? 0 : a === null ? -1 : 1;
  if (typeof a !== 'string') return typeof b === 'string' ? -1 : a.cmp(b);
  if (typeof b !== 'string') return 1;
  const x = a.toUpperCase(),
    y = b.toUpperCase();
  return x === y ? 0 : x < y ? -1 : 1;
}
function matches(v: Scalar, pattern: string) {
  if (typeof v !== 'string') return false;
  let i = 0,
    j = 0,
    star = -1,
    from = 0;
  while (i < v.length) {
    if (pattern[j] === '*') {
      star = ++j;
      from = i;
      continue;
    }
    const escape = pattern[j] === '~' && j + 1 < pattern.length && '*?~'.includes(pattern[j + 1]);
    const p = escape ? j + 1 : j;
    if (
      p < pattern.length &&
      ((!escape && pattern[p] === '?') || v[i].toUpperCase() === pattern[p].toUpperCase())
    ) {
      i++;
      j = p + 1;
    } else if (star !== -1) {
      i = ++from;
      j = star;
    } else return false;
  }
  while (pattern[j] === '*') j++;
  return j === pattern.length;
}
function criterion(v: Scalar, rhs: Scalar) {
  if (typeof rhs !== 'string') return compare(v, rhs) === 0;
  const prefix = /^(>=|<=|<>|<|>|=)/.exec(rhs)?.[0] ?? '';
  const text = rhs.slice(prefix.length);
  const op = prefix || '=';
  if (!text && v === null) v = '';
  if (/^[+-]?[0-9]+(?:[.][0-9]+)?$/.test(text)) rhs = new Decimal(text);
  else if (op === '=' || op === '<>') return matches(v, text) === (op === '=');
  else rhs = text;
  if (Decimal.isDecimal(v) !== Decimal.isDecimal(rhs)) return op === '<>';
  const c = compare(v, rhs);
  switch (op) {
    case '>':
      return c > 0;
    case '<':
      return c < 0;
    case '>=':
      return c >= 0;
    case '<=':
      return c <= 0;
    case '<>':
      return c !== 0;
    default:
      return c === 0;
  }
}
export type Matrix = { rows: number; cols: number; data: Scalar[] };
export function matrix(
  arg: CellSet,
  idx: Coordinates,
  read: (id: string) => Scalar,
  spend: (n: number) => void,
  spill: (id: string) => Matrix,
): Matrix {
  if (arg.kind === 'cell' && arg.spill) {
    const t = spill(arg.cell);
    spend(t.data.length);
    return t;
  }
  if (arg.kind === 'cell') return { rows: 1, cols: 1, data: [read(arg.cell)] };
  if (arg.kind !== 'range') throw new GridError('TYPE');
  const sheet = idx.owner(arg.start.cell);
  const { top, bottom, left, right } = rectangle(
    sheet.point(arg.start.cell),
    sheet.point(arg.end.cell),
  );
  const rows = bottom - top + 1,
    cols = right - left + 1;
  spend(rows * cols);
  const data: Scalar[] = [];
  for (let r = top; r <= bottom; r++)
    for (let c = left; c <= right; c++) {
      const ref = sheet.get({ r, c });
      data.push(ref ? read(ref.id) : null);
    }
  return { rows, cols, data };
}
export function lookup(
  expr: Expr,
  idx: Coordinates,
  evaluate: (node: CellExpr) => Scalar,
  read: (id: string) => Scalar,
  spend: (n: number) => void,
  D: typeof Decimal,
  spill: (id: string) => Matrix,
) {
  const { args, op } = expr;
  function scalar(i: number): Scalar {
    const arg = args[i];
    if (arg.kind === 'range') throw new GridError('TYPE');
    if (arg.kind === 'omitted') throw new GridError('NOT_FOUND');
    if (arg.kind === 'literal')
      return arg.operand ? arg.text + (read(arg.operand.cell) ?? '') : arg.text;
    return evaluate(arg);
  }
  function int(i: number, def: number) {
    if (i >= args.length || args[i].kind === 'omitted') return def;
    const v = scalar(i);
    if (!Decimal.isDecimal(v) || !v.isInteger()) throw new GridError('TYPE');
    return v.toNumber();
  }
  function table(i: number) {
    const arg = args[i];
    if (arg.kind !== 'cell' && arg.kind !== 'range') throw new GridError('TYPE');
    return matrix(arg, idx, read, spend, spill);
  }
  const base = table(op === 'sumifs' || op === 'index' ? 0 : 1);
  function same(i: number) {
    const other = table(i);
    if (other.rows !== base.rows || other.cols !== base.cols) throw new GridError('ARRAY_SHAPE');
    return other.data;
  }
  if (op === 'index') {
    const horizontal = args.length === 2 && base.rows === 1;
    const row = horizontal ? 1 : int(1, 1),
      col = horizontal ? int(1, 1) : int(2, 1);
    if (row < 1 || col < 1 || row > base.rows || col > base.cols)
      throw new GridError('INDEX_BOUNDS');
    return base.data[(row - 1) * base.cols + col - 1];
  }
  if (op === 'sumifs') {
    const tests: { data: Scalar[]; rhs: Scalar }[] = [];
    for (let i = 1; i < args.length; i += 2) tests.push({ data: same(i), rhs: scalar(i + 1) });
    let sum = new D(0);
    base.data.forEach((v, i) => {
      if (Decimal.isDecimal(v) && tests.every((t) => criterion(t.data[i], t.rhs))) sum = sum.add(v);
    });
    return sum;
  }
  const key = scalar(0);
  const x = op === 'xlookup',
    vertical = op === 'vlookup';
  const raw = x ? int(4, 0) : vertical ? int(3, 1) : int(2, 1);
  const mode = x ? raw : raw === 0 ? 2 : -raw;
  const direction = x ? int(5, 1) : 1;
  if (
    ![-2, -1, 1, 2].includes(direction) ||
    mode < -1 ||
    mode > 2 ||
    (!x && (raw < (vertical ? 0 : -1) || raw > 1))
  )
    throw new GridError('MATCH_MODE');
  if (!vertical && base.rows !== 1 && base.cols !== 1) throw new GridError('ARRAY_SHAPE');
  const returns = x ? same(2) : base.data;
  const col = vertical ? int(2, 1) : 1;
  if (col < 1 || col > base.cols) throw new GridError('INDEX_BOUNDS');
  const stride = vertical ? base.cols : 1;
  let best = -1;
  if (Math.abs(direction) === 2) {
    if (mode === 2) throw new GridError('MATCH_MODE');
    const sign = direction > 0 ? 1 : -1;
    let low = 0,
      high = base.data.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (compare(base.data[mid], key) * sign < 0) low = mid + 1;
      else high = mid;
    }
    if (low < base.data.length && compare(base.data[low], key) === 0) best = low;
    else if (mode !== 0) best = mode === sign ? low : low - 1;
    if (best >= base.data.length) best = -1;
  } else
    for (let t = 0; t < base.data.length; t += stride) {
      const i = direction === 1 ? t : base.data.length - 1 - t;
      const v = base.data[i],
        cmp = compare(v, key);
      if (mode === 2 && typeof key === 'string' ? matches(v, key) : cmp === 0) {
        best = i;
        if (x || raw === 0) break;
      } else if (
        ((mode === -1 && cmp < 0) || (mode === 1 && cmp > 0)) &&
        v !== null &&
        Decimal.isDecimal(v) === Decimal.isDecimal(key) &&
        (best < 0 || compare(v, base.data[best]) * mode < 0)
      )
        best = i;
    }
  if (best < 0) {
    if (x && args.length >= 4) return scalar(3);
    throw new GridError('NOT_FOUND');
  }
  return op === 'match' ? new D(best + 1) : returns[best + col - 1];
}
