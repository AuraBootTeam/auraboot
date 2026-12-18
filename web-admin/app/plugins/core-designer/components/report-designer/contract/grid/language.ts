import type { CellExpr, CellRef, MetricExpr } from '../report';
import { Coordinates, GridError } from './coordinates';

const symbols = {
  add: '+',
  sub: '-',
  mul: '*',
  div: '/',
  eq: '=',
  ne: '<>',
  lt: '<',
  le: '<=',
  gt: '>',
  ge: '>=',
};
type Op = keyof typeof symbols;
const operators = new Map(Object.entries(symbols).map(([op, s]) => [s, op as Op]));
const levels: Record<Op, number> = {
  add: 2,
  sub: 2,
  mul: 3,
  div: 3,
  eq: 1,
  ne: 1,
  lt: 1,
  le: 1,
  gt: 1,
  ge: 1,
};
const reductions = ['sum', 'avg', 'min', 'max', 'count'] as const;
const advanced = ['VLOOKUP', 'XLOOKUP', 'SUMIFS', 'INDEX', 'MATCH'] as const;
type Lookup = Extract<CellExpr, { kind: 'lookup' }>;
export const functions = [
  ...advanced,
  'IF',
  'ABS',
  'ROUND',
  ...reductions.map((x) => x.toUpperCase()),
];
type Token = { value: string; at: number };

function tokenize(source: string) {
  if (source.length > 4096) throw new GridError('LIMIT', 4096);
  const tokens: Token[] = [];
  const pattern =
    /\s+|"(?:[^"]|"")*"|(?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!\$?[a-zA-Z]+\$?[0-9]+|@[A-Za-z][A-Za-z0-9_]*|\$?[A-Za-z]+\$?[0-9]+|[A-Za-z]+|[0-9]+(?:\.[0-9]+)?|<>|<=|>=|[-+*/=<>:,()&]/guy;
  let i = 0;
  while (i < source.length) {
    const token = pattern.exec(source)?.[0];
    if (!token) throw new GridError('SYNTAX', i, source[i]);
    if (token.trim())
      tokens.push({ value: token.startsWith('"') ? token : token.toUpperCase(), at: i });
    i += token.length;
  }
  tokens.push({ value: '', at: i });
  return tokens;
}

type Expr = CellExpr | MetricExpr;
type Value = { expr: Expr; test: boolean; depth: number };
export type Reference = { at: number; length: number; id: string };

export function parseFormula(
  source: string,
  symbols: Coordinates,
  condition?: boolean,
): { expr: CellExpr; references: Reference[] };
export function parseFormula(
  source: string,
  symbols: string[],
): { expr: MetricExpr; references: Reference[] };
export function parseFormula(source: string, symbols: Coordinates | string[], condition = false) {
  const tokens = tokenize(source);
  const references: Reference[] = [];
  let pos = 0,
    count = 0;
  const peek = () => tokens[pos];
  function take(value?: string) {
    const tok = peek();
    if (!tok.value || (value && tok.value !== value))
      throw new GridError('SYNTAX', tok.at, value ?? tok.value);
    pos++;
    return tok;
  }
  function node(expr: Expr, at: number, children: Value[] = [], test = false): Value {
    const depth = 1 + Math.max(0, ...children.map((x) => x.depth));
    if (depth > 48 || ++count > 256) throw new GridError('LIMIT', at);
    return { expr, test, depth };
  }
  function cell(tok: Token, prefix = '') {
    if (!(symbols instanceof Coordinates)) throw new GridError('METRIC_ONLY', tok.at);
    const ref = symbols.ref(prefix + tok.value, tok.at);
    references.push({ at: tok.at, length: tok.value.length, id: ref.cell });
    return ref;
  }
  function binary(op: Op, a: Value, b: Value, at: number) {
    if (a.test || b.test) throw new GridError('TYPE', at);
    return node(
      { kind: 'binary', op, left: a.expr, right: b.expr } as Expr,
      at,
      [a, b],
      levels[op] === 1,
    );
  }
  function primary(depth: number): Value {
    if (depth > 48) throw new GridError('LIMIT', peek().at);
    const tok = take(),
      { value, at } = tok;
    if (value === '(') {
      const a = expression(depth + 1);
      take(')');
      return a;
    }
    if (value === '-')
      return binary('sub', node({ kind: 'number', value: '0' }, at), primary(depth + 1), at);
    if (/^\d/.test(value)) {
      if (
        /^0\d/.test(value) ||
        value.length > 48 ||
        value.replace('.', '').replace(/^0+/, '').length > 38
      )
        throw new GridError('NUMBER', at, value);
      return node({ kind: 'number', value }, at);
    }
    if (value.startsWith('@')) {
      if (!Array.isArray(symbols)) throw new GridError('CELL_ONLY', at);
      const matches = symbols.filter((x) => x.toUpperCase() === value.slice(1));
      if (matches.length !== 1) throw new GridError('METRIC', at, value);
      references.push({ at, length: value.length, id: matches[0] });
      return node({ kind: 'measure', measure: matches[0] }, at);
    }
    if (/\d$/.test(value)) return node(cell(tok), at);
    if (!functions.includes(value)) throw new GridError('FUNCTION', at, value);
    take('(');
    if ((advanced as readonly string[]).includes(value)) {
      if (!(symbols instanceof Coordinates)) throw new GridError('CELL_ONLY', at);
      const args: Lookup['args'] = [],
        nested: Value[] = [];
      const op = value.toLowerCase() as Lookup['op'];
      for (;;) {
        const i = args.length;
        if (i >= 33) throw new GridError('LIMIT', at);
        const array =
          op === 'index'
            ? i === 0
            : op === 'sumifs'
              ? i === 0 || i % 2 === 1
              : i === 1 || (op === 'xlookup' && i === 2);
        if (array) {
          const token = take(),
            start = cell(token);
          if (peek().value === ':') {
            take(':');
            const last = take(),
              prefix = token.value.slice(0, token.value.lastIndexOf('!') + 1);
            const end = cell(last, last.value.includes('!') ? '' : prefix);
            if (symbols.owner(start.cell) !== symbols.owner(end.cell))
              throw new GridError('REF', at);
            args.push({ kind: 'range', start, end });
          } else args.push(start);
        } else if (op === 'xlookup' && (i === 3 || i === 4) && peek().value === ',') {
          args.push({ kind: 'omitted' });
        } else if (peek().value.startsWith('"')) {
          const text = take().value.slice(1, -1).replaceAll('""', '"');
          if (text.length > 1024) throw new GridError('LIMIT', at);
          if (peek().value === '&') {
            if (op !== 'sumifs' || i % 2 !== 0 || !['>=', '<=', '<>', '=', '>', '<'].includes(text))
              throw new GridError('TYPE', at);
            take('&');
            args.push({ kind: 'literal', text, operand: cell(take()) });
          } else args.push({ kind: 'literal', text });
        } else if (['TRUE', 'FALSE'].includes(peek().value)) {
          args.push({ kind: 'number', value: take().value === 'TRUE' ? '1' : '0' });
        } else {
          const arg = expression(depth + 1);
          if (arg.test) throw new GridError('TYPE', at);
          nested.push(arg);
          args.push(arg.expr as CellExpr);
        }
        if (peek().value !== ',') break;
        take(',');
      }
      take(')');
      const n = args.length;
      if (
        !(op === 'sumifs'
          ? n >= 3 && n % 2 === 1
          : op === 'xlookup'
            ? n >= 3 && n <= 6
            : op === 'vlookup'
              ? n === 3 || n === 4
              : n === 2 || n === 3)
      )
        throw new GridError('ARGUMENTS', at);
      return node({ kind: 'lookup', op, args }, at, nested);
    }
    const op = reductions.find((name) => name.toUpperCase() === value);
    if (op) {
      const startToken = take();
      const start = cell(startToken);
      if (peek().value === ':') {
        take(':');
        const next = take();
        const prefix = startToken.value.slice(0, startToken.value.lastIndexOf('!') + 1);
        const end = cell(next, next.value.includes('!') ? '' : prefix);
        if (symbols instanceof Coordinates && symbols.owner(start.cell) !== symbols.owner(end.cell))
          throw new GridError('REF', at);
        take(')');
        return node({ kind: 'reduce', op, over: { kind: 'range', start, end } }, at);
      }
      take(')');
      return node({ kind: 'reduce', op, over: start }, at);
    }
    const a = expression(depth + 1);
    if (value === 'IF') {
      take(',');
      const yes = expression(depth + 1);
      take(',');
      const no = expression(depth + 1);
      take(')');
      if (!a.test || yes.test !== no.test) throw new GridError('TYPE', at);
      return node(
        { kind: 'if', condition: a.expr, then: yes.expr, else: no.expr } as Expr,
        at,
        [a, yes, no],
        yes.test,
      );
    }
    if (a.test) throw new GridError('TYPE', at);
    if (value === 'ROUND') {
      take(',');
      const scale = take();
      if (!/^(?:[0-9]|1[012])$/.test(scale.value)) throw new GridError('SCALE', scale.at);
      take(')');
      return node({ kind: 'round', value: a.expr, scale: Number(scale.value) } as Expr, at, [a]);
    }
    take(')');
    return node({ kind: 'abs', value: a.expr } as Expr, at, [a]);
  }
  function expression(depth: number, min = 1): Value {
    let left = primary(depth);
    for (;;) {
      const op = operators.get(peek().value);
      if (!op || levels[op] < min) return left;
      const tok = take();
      left = binary(op, left, expression(depth + 1, levels[op] + 1), tok.at);
    }
  }
  take('=');
  const result = expression(0);
  if (peek().value) throw new GridError('SYNTAX', peek().at, peek().value);
  if (result.test !== condition) throw new GridError('TYPE', tokens[1].at);
  return { expr: result.expr, references };
}

export function formulaText(expr: MetricExpr): string;
export function formulaText(expr: Expr, grid: Coordinates): string;
export function formulaText(expr: Expr, grid?: Coordinates) {
  function show(n: Expr, min = 0): string {
    switch (n.kind) {
      case 'number':
        return n.value;
      case 'cell':
        if (!grid) throw new GridError('METRIC_ONLY');
        return grid.display(n);
      case 'measure':
        return '@' + n.measure;
      case 'binary': {
        const level = levels[n.op];
        const raw = show(n.left, level) + symbols[n.op] + show(n.right, level + 1);
        return level < min ? '(' + raw + ')' : raw;
      }
      case 'if':
        return 'IF(' + show(n.condition) + ',' + show(n.then) + ',' + show(n.else) + ')';
      case 'abs':
        return 'ABS(' + show(n.value) + ')';
      case 'round':
        return 'ROUND(' + show(n.value) + ',' + n.scale + ')';
      case 'lookup':
        return (
          n.op.toUpperCase() +
          '(' +
          n.args
            .map((arg) =>
              arg.kind === 'omitted'
                ? ''
                : arg.kind === 'literal'
                  ? '"' +
                    arg.text.replaceAll('"', '""') +
                    '"' +
                    (arg.operand ? '&' + grid!.display(arg.operand) : '')
                  : arg.kind === 'range'
                    ? grid!.display(arg.start) + ':' + grid!.owner(arg.end.cell).display(arg.end)
                    : show(arg),
            )
            .join(',') +
          ')'
        );
      case 'reduce': {
        if (!grid) throw new GridError('METRIC_ONLY');
        const over = n.over;
        const range =
          over.kind === 'cell'
            ? grid.display(over)
            : grid.display(over.start) + ':' + grid.owner(over.end.cell).display(over.end);
        return n.op.toUpperCase() + '(' + range + ')';
      }
    }
  }
  return '=' + show(expr);
}

export function mapRefs(expr: CellExpr, fn: (ref: CellRef) => CellRef): CellExpr {
  const map = (e: CellExpr) => mapRefs(e, fn);
  switch (expr.kind) {
    case 'lookup':
      return {
        ...expr,
        args: expr.args.map((a) =>
          a.kind === 'omitted'
            ? a
            : a.kind === 'literal'
              ? a.operand
                ? { ...a, operand: fn(a.operand) }
                : a
              : a.kind === 'range'
                ? { kind: 'range', start: fn(a.start), end: fn(a.end) }
                : map(a),
        ),
      };
    case 'cell':
      return fn(expr);
    case 'number':
      return expr;
    case 'binary':
      return { ...expr, left: map(expr.left), right: map(expr.right) };
    case 'if':
      return {
        ...expr,
        condition: map(expr.condition),
        then: map(expr.then),
        else: map(expr.else),
      };
    case 'round':
    case 'abs':
      return { ...expr, value: map(expr.value) };
    case 'reduce': {
      const over = expr.over;
      return {
        ...expr,
        over:
          over.kind === 'cell'
            ? fn(over)
            : { kind: 'range', start: fn(over.start), end: fn(over.end) },
      };
    }
  }
}
