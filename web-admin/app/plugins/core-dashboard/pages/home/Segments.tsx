import { useState } from 'react';
import {
  buttonClass as button,
  inputClass as input,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { dimensions, type Plan } from './exploration';

export function Segments({ p, change }: { p: Plan; change: (patch: Partial<Plan>) => void }) {
  const t = useLabel();
  const [id, field] = useState(''),
    [text, edit] = useState(''),
    [label, name] = useState(''),
    [mode, choose] = useState('group');
  const fields = p.ds.fields.filter((f) => f.type === 'string');
  const candidates = p.ds.fields.filter(
    (f) => !dimensions(p).includes(f.id) && !p.levels?.includes(f.id),
  );
  const selected = fields.find((f) => f.id === id)?.id ?? fields[0]?.id;
  const members = [
    ...new Set(
      text
        .split(/[,，\n]/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  const rules = p.buckets ?? [];
  const conflict = rules.some(
    (r) =>
      r.field === selected &&
      (mode === 'set' ? !r.label : !!r.label && r.members.some((m) => members.includes(m))),
  );
  const display = (s: string) => p.ds.fields.find((f) => f.id === s)?.label ?? s;
  const canFold =
    p.top > 0 &&
    dimensions(p).length > 0 &&
    dimensions(p).every((a) => fields.some((f) => f.id === a));
  return (
    <details
      className="min-w-0 rounded-lg border bg-white p-3 text-sm"
      data-testid="explore-segments"
    >
      <summary className="cursor-pointer font-medium">
        {t('分组、集合与下钻层级', 'Groups, sets and drill levels')} · {rules.length} /{' '}
        {p.levels?.length ?? 0}
      </summary>
      {selected && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            className={input}
            value={mode}
            aria-label={t('规则类型', 'Rule type')}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="group">{t('合并成员', 'Group members')}</option>
            <option value="set">{t('只保留集合', 'Keep set only')}</option>
          </select>
          <select
            className={input + ' max-w-full'}
            aria-label={t('成员字段', 'Member field')}
            value={selected}
            onChange={(e) => field(e.target.value)}
          >
            {fields.map((f) => (
              <option value={f.id} key={f.id}>
                {f.label}
              </option>
            ))}
          </select>
          {mode === 'group' && (
            <input
              className={input}
              aria-label={t('分组名称', 'Group name')}
              placeholder={t('分组名称', 'Group name')}
              value={label}
              maxLength={128}
              onChange={(e) => name(e.target.value)}
            />
          )}
          <textarea
            className={input + ' grow'}
            aria-label={t('原始成员', 'Original members')}
            placeholder={t(
              '每行一个原始值，或用逗号分隔',
              'One original value per line or comma-separated',
            )}
            value={text}
            onChange={(e) => edit(e.target.value)}
          />
          <button
            className={button}
            type="button"
            disabled={
              conflict ||
              !members.length ||
              members.length > 256 ||
              members.some((m) => m.length > 256) ||
              (mode === 'group' && !label.trim()) ||
              rules.length >= 64
            }
            onClick={() => {
              change({
                buckets: [
                  ...rules,
                  {
                    field: selected,
                    members,
                    ...(mode === 'group' ? { label: label.trim() } : {}),
                  },
                ],
              });
              edit('');
              name('');
            }}
          >
            {t('添加规则', 'Add rule')}
          </button>
          {conflict && (
            <p role="alert">
              {t(
                '成员已分组或该字段已有集合，请先移除原规则。',
                'Overlapping group or duplicate set. Remove the old rule first.',
              )}
            </p>
          )}
        </div>
      )}
      {rules.map((r, i) => (
        <div className="mt-2 flex flex-wrap items-center gap-2 break-all" key={i}>
          <span>
            {display(r.field)} · {r.label ?? t('仅保留', 'Only')} ← {r.members.join('、')}
          </span>
          <button
            type="button"
            className={button}
            onClick={() => change({ buckets: rules.filter((_, j) => j !== i) })}
          >
            {t('移除规则', 'Remove rule')}
          </button>
        </div>
      ))}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label>
          {t('下钻顺序', 'Drill path')}{' '}
          <select
            className={input + ' max-w-full'}
            value=""
            onChange={(e) => change({ levels: [...(p.levels ?? []), e.target.value] })}
          >
            <option value="" disabled>
              {t('添加下一级', 'Add next level')}
            </option>
            {candidates.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        {p.levels?.map((s, i) => (
          <button
            className={button}
            type="button"
            key={s}
            onClick={() => change({ levels: p.levels?.filter((x) => x !== s) })}
          >
            {i + 1} · {display(s)} ×
          </button>
        ))}
      </div>
      <label className="mt-3 block">
        <input
          type="checkbox"
          checked={!!p.remainder}
          disabled={!p.remainder && !canFold}
          onChange={(e) => change({ remainder: e.target.checked ? t('其他', 'Other') : undefined })}
        />{' '}
        {t('将排名之外的文本维度组合合并为其他', 'Combine remaining text groups as Other')}
      </label>
      {p.remainder && (
        <p>
          {t(
            '其他按授权明细重算。取消合并可逐项下钻。',
            'Other is recomputed from authorized rows. Clear this option to drill into omitted items.',
          )}
        </p>
      )}
    </details>
  );
}
