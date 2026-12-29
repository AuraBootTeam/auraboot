import React from 'react';

type Entry = Record<string, unknown>;
const simple = (item: unknown, keys: string[]): item is Entry =>
  !!item &&
  typeof item === 'object' &&
  !Array.isArray(item) &&
  Object.entries(item).every(([key, val]) => keys.includes(key) && typeof val === 'string');

// Preserve typed values, localized labels, compound conditions and custom
// rules verbatim. Those stay in the full editor until explicitly replaced.
export function FieldConfigEditor({
  component,
  path,
  value,
  locale,
  fields,
  onChange,
}: {
  component?: string;
  path: string;
  value: unknown;
  locale: string;
  fields: { label: string; value: string }[];
  onChange: (next: unknown) => void;
}) {
  const zh = locale.startsWith('zh');
  const prefix = 'config-' + path;
  const control = 'min-w-0 w-full rounded-md border border-slate-200 bg-white p-2 text-xs';
  const add = 'text-xs font-medium text-blue-700 hover:underline';
  if (path === 'props.options') {
    const items = value ?? [];
    if (!Array.isArray(items) || !items.every((i) => simple(i, ['label', 'value']))) return null;
    return (
      <div className="space-y-2">
        <strong>{zh ? '选项' : 'Options'}</strong>
        {items.map((item, i) => (
          <div className="flex items-center gap-1" key={i}>
            {(['label', 'value'] as const).map((key) => {
              const text = key === 'label' ? (zh ? '显示名称' : 'Label') : zh ? '选项值' : 'Value';
              return (
                <input
                  key={key}
                  className={control}
                  aria-label={text + ' ' + (i + 1)}
                  placeholder={text}
                  data-testid={prefix + '-' + key + '-' + i}
                  value={String(item[key] ?? '')}
                  onChange={(e) =>
                    onChange(items.map((o, j) => (j === i ? { ...o, [key]: e.target.value } : o)))
                  }
                />
              );
            })}
            <button
              type="button"
              disabled={!i}
              className="px-1 disabled:opacity-30"
              aria-label={(zh ? '上移' : 'Move up') + ' ' + (i + 1)}
              onClick={() => {
                const next = items.slice();
                next.splice(i - 1, 0, ...next.splice(i, 1));
                onChange(next);
              }}
            >
              ↑
            </button>
            <button
              type="button"
              className="px-1"
              aria-label={(zh ? '删除' : 'Remove') + ' ' + (i + 1)}
              onClick={() =>
                onChange(items.length === 1 ? undefined : items.filter((_, j) => i !== j))
              }
            >
              ×
            </button>
          </div>
        ))}
        <button
          className={add}
          type="button"
          data-testid={prefix + '-add'}
          onClick={() => {
            let n = items.length + 1;
            while (items.some((x) => x.value === 'option' + n)) n++;
            onChange([...items, { label: (zh ? '选项 ' : 'Option ') + n, value: 'option' + n }]);
          }}
        >
          {zh ? '+ 添加选项' : '+ Add option'}
        </button>
      </div>
    );
  }
  if (path === 'props.validationRules') {
    const rules = value ?? [];
    const types = ['required'];
    if (component === 'input' || component === 'textarea') types.push('minLength', 'maxLength');
    if (
      !Array.isArray(rules) ||
      rules.some((rule, index) => {
        if (
          !rule ||
          !types.includes(rule.type) ||
          rules.findIndex((r) => r?.type === rule.type) !== index
        )
          return true;
        const { value: limit, ...rest } = rule;
        return (
          !simple(rest, ['type', 'message']) ||
          (rule.type === 'required'
            ? limit !== undefined
            : !Number.isSafeInteger(limit) || limit < 1)
        );
      })
    )
      return null;
    return (
      <div className="space-y-3">
        {types.map((type) => {
          const rule = rules.find((r) => r.type === type);
          const required = type === 'required';
          const label = required
            ? zh
              ? '自定义必填校验'
              : 'Custom required rule'
            : type === 'minLength'
              ? zh
                ? '最少字符数'
                : 'Minimum length'
              : zh
                ? '最多字符数'
                : 'Maximum length';
          const update = (patch: Entry) =>
            onChange(rules.map((r) => (r === rule ? { ...r, ...patch } : r)));
          return (
            <div className="space-y-2" key={type}>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  data-testid={prefix + '-' + type}
                  checked={!!rule}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? [
                          ...rules,
                          required
                            ? { type, message: zh ? '请填写此项' : 'Required' }
                            : {
                                type,
                                value:
                                  type === 'minLength'
                                    ? 1
                                    : Math.max(
                                        100,
                                        rules.find((r) => r.type === 'minLength')?.value ?? 1,
                                      ),
                              },
                        ]
                      : rules.filter((r) => r !== rule);
                    onChange(next.length ? next : undefined);
                  }}
                />
                {label}
              </label>
              {rule && (
                <>
                  {!required && (
                    <input
                      type="number"
                      className={control}
                      aria-label={label}
                      data-testid={prefix + '-' + type + '-limit'}
                      min={1}
                      value={rule.value}
                      onChange={(e) => {
                        const n = e.target.valueAsNumber;
                        if (Number.isSafeInteger(n) && n > 0) update({ value: n });
                      }}
                    />
                  )}
                  <input
                    className={control}
                    data-testid={prefix + (required ? '' : '-' + type) + '-message'}
                    aria-label={label + (zh ? '错误提示' : ' error message')}
                    placeholder={zh ? '错误提示' : 'Error message'}
                    value={rule.message ?? ''}
                    onChange={(e) => update({ message: e.target.value })}
                  />
                </>
              )}
            </div>
          );
        })}
      </div>
    );
  }
  if (!['props.visibleWhen', 'props.disabledWhen'].includes(path)) return null;
  const condition = value ?? {};
  if (
    !simple(condition, ['field', 'operator', 'value']) ||
    (condition.operator &&
      !['equals', 'notEquals', 'empty', 'notEmpty'].includes(String(condition.operator)))
  )
    return null;
  const disabled = path === 'props.disabledWhen';
  return (
    <div className="space-y-2">
      <strong>
        {disabled ? (zh ? '禁用条件' : 'Disable when') : zh ? '显示条件' : 'Show when'}
      </strong>
      <select
        aria-label={zh ? '关联字段' : 'Related field'}
        className={control}
        value={String(condition.field ?? '')}
        data-testid={prefix + '-field'}
        onChange={(e) =>
          onChange(
            e.target.value
              ? { operator: 'equals', value: '', ...condition, field: e.target.value }
              : undefined,
          )
        }
      >
        <option value="">{zh ? '不限制' : 'No condition'}</option>
        {fields.map((f) => (
          <option key={f.value} value={f.value}>
            {f.label}
          </option>
        ))}
      </select>
      {!!condition.field && (
        <div className="flex gap-2">
          <select
            className={control}
            aria-label={zh ? '比较方式' : 'Operator'}
            value={String(condition.operator ?? 'equals')}
            data-testid={prefix + '-operator'}
            onChange={(e) =>
              onChange(
                ['empty', 'notEmpty'].includes(e.target.value)
                  ? { field: condition.field, operator: e.target.value }
                  : { value: '', ...condition, operator: e.target.value },
              )
            }
          >
            <option value="equals">{zh ? '等于' : 'Equals'}</option>
            <option value="notEquals">{zh ? '不等于' : 'Does not equal'}</option>
            <option value="empty">{zh ? '为空' : 'Is empty'}</option>
            <option value="notEmpty">{zh ? '不为空' : 'Is not empty'}</option>
          </select>
          {!['empty', 'notEmpty'].includes(String(condition.operator)) && (
            <input
              aria-label={zh ? '比较值' : 'Compare value'}
              className={control}
              data-testid={prefix + '-value'}
              value={String(condition.value ?? '')}
              onChange={(e) => onChange({ ...condition, value: e.target.value })}
            />
          )}
        </div>
      )}
    </div>
  );
}
