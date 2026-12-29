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
  path,
  value,
  locale,
  fields,
  onChange,
}: {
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
    if (
      !Array.isArray(rules) ||
      rules.length > 1 ||
      (rules.length && (!simple(rules[0], ['type', 'message']) || rules[0].type !== 'required'))
    )
      return null;
    return (
      <div className="space-y-2">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            data-testid={prefix + '-required'}
            checked={!!rules.length}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? [{ type: 'required', message: zh ? '请填写此项' : 'Required' }]
                  : undefined,
              )
            }
          />
          {zh ? '自定义必填校验' : 'Custom required rule'}
        </label>
        {!!rules.length && (
          <input
            className={control}
            data-testid={prefix + '-message'}
            aria-label={zh ? '错误提示' : 'Error message'}
            value={String(rules[0].message ?? '')}
            onChange={(e) => onChange([{ type: 'required', message: e.target.value }])}
          />
        )}
      </div>
    );
  }
  if (!['props.visibleWhen', 'props.disabledWhen'].includes(path)) return null;
  const condition = value ?? {};
  if (
    !simple(condition, ['field', 'operator', 'value']) ||
    (condition.operator && !['equals', 'notEquals'].includes(String(condition.operator)))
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
            onChange={(e) => onChange({ ...condition, operator: e.target.value })}
          >
            <option value="equals">{zh ? '等于' : 'Equals'}</option>
            <option value="notEquals">{zh ? '不等于' : 'Does not equal'}</option>
          </select>
          <input
            aria-label={zh ? '比较值' : 'Compare value'}
            className={control}
            data-testid={prefix + '-value'}
            value={String(condition.value ?? '')}
            onChange={(e) => onChange({ ...condition, value: e.target.value })}
          />
        </div>
      )}
    </div>
  );
}
