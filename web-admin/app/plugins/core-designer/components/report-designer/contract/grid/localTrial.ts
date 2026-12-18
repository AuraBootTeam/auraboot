import Decimal from 'decimal.js';
import type { CellExpr, CellGridReport } from '../report';
import { Coordinates, GridError } from './coordinates';

import { lookup, type Scalar } from './lookup';
type Value = Scalar | boolean;
export type LocalValue =
  | { kind: 'number'; value: string | null }
  | { kind: 'text'; value: string }
  | { kind: 'source' }
  | { kind: 'error'; code: string; origin: string };
type Memo = {
  members: string;
  expr: CellExpr;
  policy: string;
  inputs: string[];
  result: LocalValue;
};
export type Snapshot = {
  values: Map<string, LocalValue>;
  memo: Map<string, Memo>;
  evaluated: number;
  reused: number;
};

function number(value: Value) {
  if (typeof value === 'boolean' || typeof value === 'string') throw new GridError('TYPE');
  return value;
}

// Only template constants can be evaluated without a fresh authorized server projection.
export function localTrial(doc: CellGridReport, idx: Coordinates, previous?: Snapshot): Snapshot {
  const rounding =
    doc.policy.rounding === 'halfEven' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP;
  const D = Decimal.clone({ precision: 38, rounding, toExpNeg: -1024, toExpPos: 1024 });
  const policy = doc.policy.divisionByZero + rounding;
  const active = new Set<string>();
  const result: Snapshot = { values: new Map(), memo: new Map(), evaluated: 0, reused: 0 };
  let budget = 250000;
  function evaluate(expr: CellExpr, read: (id: string) => Scalar): Value {
    if (--budget < 0) throw new GridError('LIMIT');
    const num = (node: CellExpr) => number(evaluate(node, read));
    switch (expr.kind) {
      case 'lookup':
        return lookup(
          expr,
          idx,
          (node) => {
            const v = evaluate(node, read);
            if (typeof v === 'boolean') throw new GridError('TYPE');
            return v;
          },
          read,
          (n) => {
            if ((budget -= n) < 0) throw new GridError('LIMIT');
          },
          D,
        );
      case 'number':
        return new D(expr.value);
      case 'cell':
        return read(expr.cell);
      case 'round':
        return num(expr.value)?.toDecimalPlaces(expr.scale, rounding) ?? null;
      case 'abs':
        return num(expr.value)?.abs() ?? null;
      case 'if': {
        const test = evaluate(expr.condition, read);
        if (test !== null && typeof test !== 'boolean') throw new GridError('TYPE');
        return evaluate(test ? expr.then : expr.else, read);
      }
      case 'binary': {
        const a = num(expr.left),
          b = num(expr.right);
        if (a === null || b === null) return null;
        let v: Decimal;
        switch (expr.op) {
          case 'eq':
            return a.eq(b);
          case 'ne':
            return !a.eq(b);
          case 'lt':
            return a.lt(b);
          case 'le':
            return a.lte(b);
          case 'gt':
            return a.gt(b);
          case 'ge':
            return a.gte(b);
          case 'add':
            v = a.plus(b);
            break;
          case 'sub':
            v = a.minus(b);
            break;
          case 'mul':
            v = a.mul(b);
            break;
          case 'div':
            if (b.isZero()) {
              if (doc.policy.divisionByZero === 'error') throw new GridError('DIV_ZERO');
              return null;
            }
            v = a.div(b);
            break;
        }
        if (!v.isFinite() || Math.abs(v.sd() - v.e - 1) > 512) throw new GridError('LIMIT');
        return v;
      }
      case 'reduce': {
        const over = expr.over;
        const ids =
          over.kind === 'cell'
            ? [over.cell]
            : idx.range(over.start.cell, over.end.cell).map((c) => c.id);
        const values = ids.map(read).filter((v): v is Decimal => Decimal.isDecimal(v));
        if (expr.op === 'count') return new D(values.length);
        if (!values.length) return null;
        if (expr.op === 'min') return values.reduce((a, b) => (a.lt(b) ? a : b));
        if (expr.op === 'max') return values.reduce((a, b) => (a.gt(b) ? a : b));
        const sum = values.reduce((a, b) => a.add(b), new D(0));
        return expr.op === 'avg' ? sum.div(values.length) : sum;
      }
    }
  }
  function calculate(id: string): LocalValue {
    const known = result.values.get(id);
    if (known) return known;
    if (active.has(id)) throw new GridError('CYCLE', 0, id);
    if (active.size >= 255 || --budget < 0) throw new GridError('LIMIT', 0, id);
    const cell = idx.byId(id);
    const n = cell.content;
    if (n.kind === 'number') return { kind: 'number', value: n.value };
    if (n.kind === 'text') return { kind: 'text', value: n.text };
    if (n.kind !== 'formula') return { kind: 'source' };
    active.add(id);
    let answer: LocalValue;
    try {
      const prior = previous?.memo.get(id);
      const groups: string[][] = [];
      function collect(expr: CellExpr) {
        if (expr.kind === 'lookup') {
          for (const arg of expr.args) {
            if (arg.kind === 'range') {
              const owner = idx.owner(arg.start.cell);
              const cells = idx.range(arg.start.cell, arg.end.cell);
              if ((budget -= cells.length) < 0) throw new GridError('LIMIT');
              groups.push(cells.map((c) => JSON.stringify([c.id, owner.point(c.id)])));
            } else if (arg.kind !== 'literal' && arg.kind !== 'omitted') collect(arg);
          }
        } else if (expr.kind === 'reduce' && expr.over.kind === 'range') {
          const members = idx.range(expr.over.start.cell, expr.over.end.cell).map((c) => c.id);
          if ((budget -= members.length) < 0) throw new GridError('LIMIT');
          groups.push(members);
        } else if (expr.kind === 'binary') {
          collect(expr.left);
          collect(expr.right);
        } else if (expr.kind === 'if') {
          collect(expr.condition);
          collect(expr.then);
          collect(expr.else);
        } else if (expr.kind === 'abs' || expr.kind === 'round') collect(expr.value);
      }
      collect(n.expr);
      const members = JSON.stringify(groups);
      const inputs: string[] = [];
      const read = (ref: string) => {
        if (--budget < 0) throw new GridError('LIMIT');
        const value = calculate(ref);
        if (value.kind === 'source') throw new GridError('SOURCE');
        if (value.kind === 'error') throw new GridError(value.code, 0, value.origin);
        inputs.push(ref);
        if (value.kind === 'text') return value.value;
        return value.value === null ? null : new D(value.value);
      };
      // Inserting a new anchor inside a range changes its membership. Only reuse a
      // previously evaluated branch after checking the current coordinate map.
      if (
        prior &&
        prior.expr === n.expr &&
        prior.policy === policy &&
        prior.inputs.every((ref) => {
          const old = previous?.values.get(ref);
          const current = calculate(ref);
          return (
            (old?.kind === 'number' || old?.kind === 'text') &&
            current.kind === old.kind &&
            current.value === old.value
          );
        }) &&
        prior.members === members
      ) {
        result.reused++;
        answer = prior.result;
        result.memo.set(id, prior);
      } else {
        result.evaluated++;
        const v = evaluate(n.expr, read);
        answer =
          typeof v === 'string'
            ? { kind: 'text', value: v }
            : { kind: 'number', value: number(v)?.toFixed() ?? null };
        result.memo.set(id, { members, expr: n.expr, policy, inputs, result: answer });
      }
    } catch (e) {
      if (!(e instanceof GridError)) throw e;
      answer =
        e.code === 'SOURCE'
          ? { kind: 'source' }
          : { kind: 'error', code: e.code, origin: e.token || id };
    } finally {
      active.delete(id);
    }
    result.values.set(id, answer);
    return answer;
  }
  for (const id of idx.owners.keys()) {
    const c = idx.byId(id);
    if (c.content.kind === 'text') result.values.set(id, { kind: 'text', value: c.content.text });
    if (c.content.kind === 'number')
      result.values.set(c.id, { kind: 'number', value: c.content.value });
  }
  for (const id of idx.owners.keys()) {
    const c = idx.byId(id);
    if (c.content.kind === 'formula') {
      try {
        calculate(c.id);
      } catch (e) {
        if (!(e instanceof GridError)) throw e;
        result.values.set(c.id, { kind: 'error', code: e.code, origin: c.id });
      }
    }
  }
  return result;
}
