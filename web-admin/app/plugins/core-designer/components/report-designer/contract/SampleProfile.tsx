import { useState } from 'react';
import { useLabel } from './grid/GridSetup';

export function profile(values: unknown[]) {
  const filled = values.filter((x) => x != null && !(typeof x === 'string' && !x.trim()));
  return { missing: values.length - filled.length, distinct: new Set(filled).size };
}

export function SampleProfile({
  rows,
  fields,
}: {
  rows: Record<string, unknown>[];
  fields: { id: string; label: string }[];
}) {
  const t = useLabel(),
    [only, limit] = useState(false);
  if (!rows.length)
    return <p>{t('样本为空，检查筛选和关联条件', 'No sample. Check filters and joins.')}</p>;
  const stats = fields.map((f) => ({ ...f, ...profile(rows.map((r) => r[f.id])) }));
  const gaps = stats.filter((f) => f.missing);
  return (
    <details className="my-2 rounded-lg border px-3 py-2 text-sm">
      <summary className="cursor-pointer">
        {t('样本质量', 'Sample quality')} · {rows.length} {t('行', 'rows')} · {gaps.length}{' '}
        {t('列存在空值', 'columns with blanks')}
      </summary>
      <label>
        <input type="checkbox" checked={only} onChange={(e) => limit(e.target.checked)} />{' '}
        {t('仅看缺失', 'Only incomplete fields')}
      </label>
      <div className="grid max-h-48 gap-2 overflow-auto py-2 sm:grid-cols-2">
        {(only ? gaps : stats).map((f) => (
          <div key={f.id} className="min-w-0 break-words">
            <strong>{f.label}</strong> · {t('非空不同值', 'Distinct filled')} {f.distinct} ·{' '}
            {t('缺失', 'Missing')} {f.missing}
            <meter
              className="block w-full"
              aria-label={f.label + ' ' + t('完整度', 'Completeness')}
              max={rows.length}
              value={rows.length - f.missing}
            />
          </div>
        ))}
        {only && !gaps.length && t('样本无缺失', 'No gaps in sample')}
      </div>
    </details>
  );
}
