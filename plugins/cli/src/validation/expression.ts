// Portable subset of CommandSpelEvaluator. Parse only, never run user input.
type Value = {
  kind: string;
  optional?: boolean;
  ref?: string;
  zero?: boolean;
  whenTrue?: string;
  whenFalse?: string;
};
type Token = { text: string; pos: number };
const precedence = new Map<string, number>([
  ['||', 1],
  ['or', 1],
  ['&&', 2],
  ['and', 2],
  ['==', 3],
  ['!=', 3],
  ['<', 4],
  ['>', 4],
  ['<=', 4],
  ['>=', 4],
  ['+', 5],
  ['-', 5],
  ['*', 6],
  ['/', 6],
  ['%', 6],
]);
export function valueType(f: any, required?: boolean): Value {
  const t = f?.dataType?.toLowerCase();
  const kind = ['decimal', 'number', 'integer', 'long', 'money', 'float', 'double'].includes(t)
    ? 'number'
    : ['text', 'string', 'enum', 'reference', 'textarea'].includes(t)
      ? 'string'
      : t === 'boolean'
        ? 'boolean'
        : 'unknown';
  return { kind, optional: (required ?? f?.constraints?.required) === false };
}
export function expression(
  source: unknown,
  lookup: (field: string) => Value | undefined,
  expected: Value,
  report: (code: string, message: string, fix: string) => void,
) {
  const refs: string[] = [];
  const text = typeof source === 'string' ? source : '';
  const tokens: Token[] = Array.from(
    text.matchAll(/'(?:''|[^'])*'|"(?:""|[^"])*"|\d+(?:\.\d+)?|#?[a-zA-Z_]\w*|==|!=|<=|>=|&&|\|\||\?:|\S/g),
    (m) => ({ text: m[0], pos: m.index! }),
  );
  let i = 0;
  const peek = (): Token => tokens[i] ?? { text: '', pos: text.length };
  function error(
    token: Token,
    reason: string,
    code = 'S-EXPRESSION',
    fix = 'Use a complete expression with balanced operands.',
  ): never {
    report(code, reason + ' at offset ' + token.pos, fix);
    throw invalid;
  }
  const invalid = Symbol();
  function take(value: string) {
    if (peek().text !== value) error(peek(), 'Expected ' + value);
    i++;
  }
  function requireType(v: Value, t: Token, type?: string) {
    if (v.optional || v.kind === 'null')
      error(
        t,
        'Possibly null operand',
        'S-EXPRESSION-NULL',
        'Guard the field against null or supply a fallback with ?:.',
      );
    if (type && type !== 'unknown' && v.kind !== 'unknown' && type !== v.kind)
      error(
        t,
        'Expected ' + type + ', found ' + v.kind,
        'S-EXPRESSION-TYPE',
        'Use operands and a result compatible with ' + type + '.',
      );
  }
  function combine(a: Value, b: Value, t: Token): Value {
    const kind = a.kind === 'null' ? b.kind : a.kind;
    if (!['null', 'unknown', b.kind].includes(kind) && !['null', 'unknown'].includes(b.kind))
      error(t, 'Incompatible branches', 'S-EXPRESSION-TYPE', 'Return the same type from both branches.');
    return { kind, optional: a.optional || b.optional || a.kind === 'null' || b.kind === 'null' };
  }
  function parse(min = 0, known = new Set<string>(), depth = 0): Value {
    const t = peek();
    if (depth > 96 || !t.text) error(t, 'Expected a bounded operand');
    i++;
    const sub = (level: number, guard?: string) =>
      parse(level, guard ? new Set([...known, guard]) : known, depth + 1);
    let a: Value;
    const word = t.text;
    if (word === '(') {
      a = sub(0);
      take(')');
    } else if (['-', '+', '!', 'not'].includes(word)) {
      const kind = ['!', 'not'].includes(word) ? 'boolean' : 'number';
      const v = sub(7);
      requireType(v, t, kind);
      a = { kind, zero: v.zero };
    } else if (/^\d/.test(word)) a = { kind: 'number', zero: Number(word) === 0 };
    else if (/^['"]/.test(word) && word.length > 1) a = { kind: 'string' };
    else if (['true', 'false', 'null'].includes(word)) a = { kind: word === 'null' ? 'null' : 'boolean' };
    else {
      let name = word.replace(/^#/, '');
      if (word === '#payload') {
        if (peek().text === '[') {
          i++;
          const key = peek();
          if (!/^['"]\w+['"]$/.test(key.text)) error(key, 'Expected literal payload key');
          name = key.text.slice(1, -1);
          i++;
          take(']');
        } else {
          take('.');
          name = peek().text;
          i++;
        }
      }
      if (peek().text === '(' || peek().text === '.')
        error(
          t,
          'Unsupported function or member access',
          'S-EXPRESSION-FUNCTION',
          'Use field arithmetic. Command expressions register no functions or methods.',
        );
      if (!/^[a-zA-Z_]\w*$/.test(name)) error(t, 'Invalid operand');
      refs.push(name);
      const v = lookup(name);
      if (!v)
        error(
          t,
          'Unknown field ' + name,
          'S-FIELD-SCOPE',
          'Choose an available field in this command scope.',
        );
      a = { ...v, ref: name, optional: v.optional && !known.has(name) };
    }
    while (true) {
      const op = peek(),
        s = op.text;
      const level = precedence.get(s);
      if (level === undefined || level < min) break;
      i++;
      const b = sub(level + 1, level === 2 ? a.whenTrue : level === 1 ? a.whenFalse : undefined);
      if (level === 3) {
        const ref = b.kind === 'null' ? a.ref : a.kind === 'null' ? b.ref : undefined;
        if (!ref && a.kind !== 'null' && b.kind !== 'null')
          requireType({ ...b, optional: false }, op, a.kind);
        a = { kind: 'boolean', [s === '!=' ? 'whenTrue' : 'whenFalse']: ref };
      } else {
        const type =
          level <= 2
            ? 'boolean'
            : level === 4
              ? a.kind
              : s === '+' && (a.kind === 'string' || b.kind === 'string')
                ? undefined
                : 'number';
        requireType(a, op, type);
        requireType(b, op, type);
        if ((s === '/' || s === '%') && b.zero)
          error(op, 'Division by zero', 'S-EXPRESSION-TYPE', 'Use a nonzero divisor.');
        a = { kind: level <= 4 ? 'boolean' : (type ?? 'string') };
      }
    }
    if (min === 0 && peek().text === '?') {
      const op = peek();
      i++;
      requireType(a, op, 'boolean');
      const yes = sub(0, a.whenTrue);
      take(':');
      a = combine(yes, sub(0, a.whenFalse), op);
    } else if (min === 0 && peek().text === '?:') {
      const op = peek();
      i++;
      const fallback = sub(0);
      a = a.kind === 'null' ? fallback : combine({ ...a, optional: false }, fallback, op);
    }
    return a;
  }
  try {
    const value = parse();
    if (i !== tokens.length) error(peek(), 'Unexpected token');
    if (!expected.optional || value.kind !== 'null')
      requireType({ ...value, optional: value.optional && !expected.optional }, tokens[0], expected.kind);
  } catch (e) {
    if (e !== invalid) throw e;
  }
  return refs;
}
