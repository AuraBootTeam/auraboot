import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { useNames } from '~/plugins/core-designer/components/report-designer/contract/PreparationPanel';
import type { Plan } from './exploration';

export type ProofRow = {
  _comparison?: {
    metric: string;
    actual: string;
    reference: string;
    baseline: string;
    difference: string;
  };
  _origin?: number;
  _instance?: { run: string; position: string; value: string };
  _release?: { code: string; version: number };
  _proof?: {
    inputs: number;
    selected: number;
    origins: number;
    effects: number;
    reconciled?: string;
    stages: { kind: string; input: number; output: number; grain?: string[]; matched: number }[];
  };
  _verification?: { before: string; current: string; delta: string };
  _resolved?: string;
  _fields?: Plan['ds']['fields'];
  _filters?: Plan['ds']['filters'];
};
export function TraceProof({ row }: { row: ProofRow }) {
  const t = useLabel();
  const names: Record<string, string> = {
    ...useNames(),
    main: t('主数据集', 'Primary dataset'),
    join: t('关联 · 明细到分组', 'Join · details to groups'),
    scope: t('当前筛选', 'Current filters'),
  };
  const { _proof: proof, _verification: check, _instance: instance } = row;
  const pair = row._comparison;
  if (!proof) return null;
  return (
    <section
      className="space-y-2 rounded-md border border-blue-100 bg-blue-50/50 p-3 text-sm break-words"
      data-testid="trace-proof"
    >
      <h4 className="font-medium">{t('加工与贡献核对', 'Transformation and contributions')}</h4>
      {pair && (
        <div data-testid="published-comparison" className="rounded border bg-white p-3">
          <strong>{t('同组指标核对', 'Same-group comparison')}</strong>
          <p>
            {pair.metric} {pair.actual} − {pair.reference} {pair.baseline} ={' '}
            {t('差额', 'Difference')} {pair.difference}
          </p>
          <p>
            {t(
              '按当前筛选与权限计算。下方边际影响不可相加。',
              'Uses current filters and permissions. Do not add marginal effects.',
            )}
          </p>
        </div>
      )}
      {row._release && (
        <p>
          {row._release.code} · v{row._release.version}
        </p>
      )}
      {instance && (
        <p>
          {t('原封存实例', 'Original sealed instance')} · {instance.run.slice(0, 8)} ·{' '}
          {instance.position} · {t('封存值', 'Sealed value')} {instance.value}
        </p>
      )}
      {row._filters?.map((f, i) => (
        <span key={i} className="mr-3">
          {row._fields?.find((x) => x.id === f.field)?.label}{' '}
          {({ eq: '=', ne: '≠', ge: '≥', le: '≤', gt: '>', lt: '<' } as Record<string, string>)[
            f.operator
          ] ?? t('筛选', 'Filter')}{' '}
          {'value' in f.value ? String(f.value.value) : '—'}
        </span>
      ))}
      <ol className="list-inside list-decimal space-y-1">
        {proof.stages.map((s, i) => (
          <li key={i}>
            {names[s.kind] ?? t('数据加工', 'Transform')} · {s.input} → {s.output}{' '}
            {!!s.grain?.length && (
              <span>
                {' '}
                · {t('粒度', 'Grain')} {s.grain.join(' / ')}
              </span>
            )}
            {s.matched >= 0 && (
              <span>
                {' '}
                · {t('匹配', 'Matched')} {s.matched}
              </span>
            )}
          </li>
        ))}
      </ol>
      <p>
        {t('输入记录', 'Inputs')} {proof.inputs} · {t('命中行', 'Selected')} {proof.selected} ·{' '}
        {t('独立来源记录', 'Distinct records')} {proof.origins} · {t('影响项', 'Effects')}{' '}
        {proof.effects}
      </p>
      {proof.reconciled != null ? (
        <p>
          {t('可加贡献核对值', 'Reconciled sum')} <strong>{proof.reconciled}</strong>
        </p>
      ) : (
        <p>
          {t(
            '影响可能重叠或证据不足，不能汇总为贡献金额。',
            'Effects can overlap or be incomplete. Do not add their values.',
          )}
        </p>
      )}
      {check && (
        <div data-testid="trace-verification" className="border-t pt-2">
          <strong>{t('原口径验算', 'Recheck original scope')}</strong>
          <p>
            {t('建单时', 'At creation')} {check.before} → {t('当前', 'Now')} {check.current} ·{' '}
            {t('变化', 'Change')} {check.delta}
          </p>
          {row._resolved != null && (
            <p>
              {t('完成时', 'At resolution')} {row._resolved}
            </p>
          )}
          <p>
            {t(
              '按原分组与筛选重新计算。数值变化不能证明处置是原因。',
              'Recomputed for the original group and filters. Changes do not establish causation.',
            )}
          </p>
        </div>
      )}
    </section>
  );
}
