import type { InputCondition, InputGroup, InputTest, Parameter } from '../report';
import { buttonClass as button, inputClass as input, useLabel } from '../grid/GridSetup';

type Props = {
  label: string;
  sources: Parameter[];
  rule?: InputCondition;
  change: (next?: InputCondition) => void;
};
export function InputConditions({ label, sources, rule, change }: Props) {
  const t = useLabel();
  const fresh = (): InputTest => ({ source: sources[0]?.id ?? '', op: 'present' });
  const operators: Record<InputTest['op'], string> = {
    present: t('有值', 'Has value'),
    empty: t('为空', 'Empty'),
    eq: t('等于', 'Equals'),
    ne: t('不等于', 'Does not equal'),
    gt: t('大于', 'Greater than'),
    ge: t('大于等于', 'At least'),
    lt: t('小于', 'Less than'),
    le: t('小于等于', 'At most'),
    contains: t('包含选项', 'Includes choice'),
  };
  function test(name: string, current: InputTest | undefined, save: (v?: InputTest) => void) {
    const source = sources.find((x) => x.id === current?.source);
    const peers = sources.filter(
      (x) => x.kind === source?.kind && x.id !== source?.id && !(x.kind === 'text' && x.multiple),
    );
    const ops: InputTest['op'][] = ['present', 'empty'];
    if (source?.kind === 'text' && source.multiple) ops.push('contains');
    else if (source && source.kind !== 'dateRange') {
      ops.push('eq', 'ne');
      if (source.kind === 'number' || (source.kind === 'date' && peers.length))
        ops.push('gt', 'ge', 'lt', 'le');
    }
    return (
      <div className="flex flex-wrap items-end gap-1">
        <label className="grid min-w-0 gap-1 text-xs">
          {name}
          <select
            aria-label={name}
            className={input}
            value={current?.source ?? ''}
            onChange={(e) =>
              save(e.target.value ? { source: e.target.value, op: 'present' } : undefined)
            }
          >
            <option value="">{t('不设置', 'None')}</option>
            {sources.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        {current && (
          <>
            <select
              className={input}
              aria-label={name + t('运算符', ' operator')}
              value={current.op}
              onChange={(e) => {
                const op = e.target.value as InputTest['op'];
                save({
                  source: current.source,
                  op,
                  ...(op === 'present' || op === 'empty'
                    ? {}
                    : source?.kind === 'date' && !['eq', 'ne'].includes(op)
                      ? { compareTo: peers[0]?.id }
                      : { value: current.value ?? '' }),
                });
              }}
            >
              {ops.map((op) => (
                <option key={op} value={op}>
                  {operators[op]}
                </option>
              ))}
            </select>
            {current.op !== 'present' && current.op !== 'empty' && (
              <>
                {current.op !== 'contains' && peers.length > 0 && (
                  <select
                    aria-label={name + t('比较来源', ' comparison source')}
                    className={input}
                    value={current.compareTo ?? ''}
                    onChange={(e) =>
                      save({
                        source: current.source,
                        op: current.op,
                        ...(e.target.value ? { compareTo: e.target.value } : { value: '' }),
                      })
                    }
                  >
                    {(source?.kind !== 'date' || ['eq', 'ne'].includes(current.op)) && (
                      <option value="">{t('固定值', 'Constant')}</option>
                    )}
                    {peers.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                )}
                {!current.compareTo && (
                  <input
                    className={input + ' w-32'}
                    aria-label={name + t('比较值', ' value')}
                    placeholder={t('比较值', 'Value')}
                    value={current.value ?? ''}
                    maxLength={2000}
                    onChange={(e) => save({ ...current, value: e.target.value })}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>
    );
  }
  function group(
    name: string,
    match: InputGroup['match'],
    terms: (InputTest | InputGroup)[],
    depth: number,
    save: (mode: InputGroup['match'], rows: (InputTest | InputGroup)[]) => void,
  ) {
    return (
      <fieldset className="min-w-0 space-y-2 rounded-md border border-slate-300 bg-white p-2">
        <legend className="px-1 text-xs font-medium">{name}</legend>
        <div className="flex flex-wrap gap-1">
          <select
            className={input}
            aria-label={name + t('匹配方式', ' match')}
            value={match}
            onChange={(e) => save(e.target.value as InputGroup['match'], terms)}
          >
            <option value="all">{t('全部满足', 'Match all')}</option>
            <option value="any">{t('任一满足', 'Match any')}</option>
            <option value="none">{t('均不满足', 'Match none')}</option>
          </select>
          <button
            type="button"
            className={button}
            disabled={terms.length >= 8}
            onClick={() => save(match, [...terms, fresh()])}
          >
            {t('添加条件', 'Add condition')}
          </button>
          {depth < 6 && (
            <button
              type="button"
              className={button}
              disabled={terms.length >= 8}
              onClick={() => save(match, [...terms, { match: 'any', terms: [fresh()] }])}
            >
              {t('添加条件组', 'Add group')}
            </button>
          )}
          <button type="button" className={button} onClick={() => save(match, [])}>
            {depth > 1 ? t('删除组', 'Remove group') : t('清空条件', 'Clear conditions')}
          </button>
        </div>
        {terms.map((term, i) => {
          const key = name + ' ' + (i + 1);
          const update = (value?: InputTest | InputGroup) =>
            save(
              match,
              value ? terms.map((v, j) => (i === j ? value : v)) : terms.filter((_, j) => i !== j),
            );
          return (
            <div key={key}>
              {'terms' in term
                ? group(key, term.match, term.terms, depth + 1, (mode, rows) =>
                    update(rows.length ? { match: mode, terms: rows } : undefined),
                  )
                : test(key, term, update)}
            </div>
          );
        })}
      </fieldset>
    );
  }
  if (rule && 'terms' in rule)
    return group(label, rule.match, rule.terms, 1, (match, terms) =>
      change(terms.length ? { match, terms } : undefined),
    );
  return (
    <div className="flex flex-wrap items-end gap-1">
      {test(label, rule, change)}
      {rule && (
        <button
          type="button"
          className={button}
          aria-label={label + t('添加条件', ' add condition')}
          onClick={() => change({ match: 'all', terms: [rule, fresh()] })}
        >
          {t('添加条件', 'Add condition')}
        </button>
      )}
    </div>
  );
}
