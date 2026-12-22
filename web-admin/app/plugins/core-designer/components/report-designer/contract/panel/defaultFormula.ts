import Decimal from 'decimal.js';
import type { Values } from './engine';

// The same bounded decimal language is parsed by ParameterFormula.java.
const Num = Decimal.clone({ precision: 128 });
type Expr = (values: Values) => Decimal | undefined;
const arity = new Map(
  Object.entries({
    ADD: 2,
    SUB: 2,
    MUL: 2,
    DIV: 2,
    MIN: 2,
    MAX: 2,
    ROUND: 2,
    COALESCE: 2,
    IFGT: 4,
  }),
);
function fail(): never {
  throw Error('PARAMETER_FORMULA');
}
function bounded(n: Decimal) {
  if (!n.isFinite() || n.abs().gte('1e38') || n.dp() > 18) fail();
  return n;
}
export function parseDefault(text: string) {
  if (!text || text.length > 512) fail();
  const tokens = text.match(/[A-Za-z][A-Za-z0-9_]*|-?\d+(?:\.\d+)?|[^ ]/g) ?? [];
  if (tokens.length > 256 || /[\r\n]/.test(text)) fail();
  const refs = new Set<string>();
  let pos = 0;
  function expect(s: string) {
    if (tokens[pos++] !== s) fail();
  }
  function parse(depth: number): Expr {
    if (depth > 12) fail();
    const token = tokens[pos++] ?? '';
    if (token === '$') {
      const id = tokens[pos++] ?? '';
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(id)) fail();
      refs.add(id);
      return (values) => {
        const raw = values[id];
        if (raw === undefined || raw === '') return;
        if (typeof raw !== 'string' || !/^[-]?\d{1,38}(?:\.\d{1,18})?$/.test(raw)) fail();
        return bounded(new Num(raw));
      };
    }
    if (/^-?\d{1,38}(?:\.\d{1,18})?$/.test(token)) return () => new Num(token);
    const size = arity.get(token);
    if (!size) fail();
    expect('(');
    const args: Expr[] = [];
    for (let i = 0; i < size; i++) {
      if (i) expect(',');
      args.push(parse(depth + 1));
    }
    expect(')');
    return (values) => {
      const a = args[0](values);
      if (token === 'COALESCE') return a ?? args[1](values);
      if (!a) return;
      const b = args[1](values);
      if (!b) return;
      switch (token) {
        case 'IFGT':
          return args[a.gt(b) ? 2 : 3](values);
        case 'ADD':
          return bounded(a.plus(b));
        case 'SUB':
          return bounded(a.minus(b));
        case 'MUL':
          return bounded(a.mul(b));
        case 'DIV':
          return bounded(a.div(b).toDP(18));
        case 'MIN':
          return Num.min(a, b);
        case 'MAX':
          return Num.max(a, b);
        case 'ROUND':
          if (!b.isInteger() || b.lt(0) || b.gt(18)) fail();
          return bounded(a.toDP(b.toNumber()));
        default:
          return fail();
      }
    };
  }
  const expr = parse(0);
  if (pos !== tokens.length) fail();
  return { refs: [...refs], evaluate: (values: Values) => expr(values)?.toFixed() };
}
