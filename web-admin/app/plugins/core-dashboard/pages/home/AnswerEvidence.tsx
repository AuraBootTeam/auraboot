import { useState } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import { api } from '~/plugins/core-designer/components/report-designer/contract/catalog';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import type { SourceCard } from './BusinessCatalog';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { deviation } from './analysisDialog';
import { dimensions, ranked, drill, type Group, type Plan, type Result } from './exploration';
import { RecordActions } from './AnalysisActions';
export function AnswerEvidence({
  p,
  result,
  detail,
}: {
  p: Plan;
  result: Result;
  detail?: boolean;
}) {
  const [traceable, allow] = useState<boolean>();
  const [selected, select] = useState<Group>();
  const [metric, inspect] = useState<string>();
  const chosen = p.measures.find((m) => m.id === metric);
  const { hasPermission } = useAuth();
  const [release, show] = useState<SourceCard | null>();
  const [busy, lock] = useState(false);
  const t = useLabel(),
    source = p.ds.source;
  if (source.kind !== 'shared' && source.kind !== 'model') return null;
  const ambiguous = traceable === false || release === null;
  const manage = hasPermission('report.definition.manage');
  const field = (id: string) => p.ds.fields.find((f) => f.id === id)?.label ?? '—';
  const groups = ranked(p, result.groups);
  return (
    <details
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          select(undefined);
          allow(undefined);
          return;
        }
        if (!detail)
          void request('/api/report-portal/' + (manage ? '' : 'explore/') + 'follow-up', {
            method: 'POST',
            body: JSON.stringify({ dataset: p.ds, action: 'TRACEABLE', page: 1 }),
          }).then(
            () => allow(true),
            () => {
              select(undefined);
              allow(false);
            },
          );
      }}
      className="rounded-lg border bg-white p-3 text-sm"
      data-testid="answer-evidence"
    >
      <summary className="cursor-pointer font-medium">
        {t('异常解释与数据来源', 'Explain deviations and sources')}
      </summary>
      <p className="my-2">
        {p.title} ·{' '}
        {source.kind === 'shared'
          ? source.code + ' v' + source.version
          : t('业务模型', 'Business model')}{' '}
        → {t('数据粒度', 'Grain')} {p.ds.grain.map(field).join(' / ')} → {t('分组', 'Groups')}{' '}
        {dimensions(p).map(field).join(' / ')}
      </p>
      {source.kind === 'shared' && (
        <button
          type="button"
          disabled={busy}
          className="my-2 block text-blue-700 underline"
          onClick={async () => {
            lock(true);
            show(undefined);
            try {
              const { items: list } = await request<{ items: SourceCard[] }>(
                api +
                  (hasPermission('report.definition.manage') ? '/business' : '/explore/published') +
                  '?code=' +
                  encodeURIComponent(source.code),
              );
              const live = list.find(
                (r) => r.code === source.code && r.revision === source.version,
              );
              show(live ?? null);
              if (!live) select(undefined);
            } catch {
              show(null);
              select(undefined);
            } finally {
              lock(false);
            }
          }}
        >
          {t('核对来源版本', 'Verify source revision')}
        </button>
      )}
      {release === null && (
        <p role="alert">
          {t(
            '无法核对该版，请检查权限、撤回或换版情况。',
            'Cannot verify this revision. Check access and publication changes.',
          )}
        </p>
      )}
      {source.kind === 'shared' &&
        release &&
        release.code === source.code &&
        release.revision === source.version && (
          <p data-testid="source-proof" className="rounded bg-slate-50 p-2">
            {release.title} · v{release.revision} · {release.sources} {t('个来源', 'sources')} ·{' '}
            {release.steps} {t('步加工', 'steps')} ·{' '}
            {release.certified ? t('已认证', 'Certified') : t('未认证', 'Uncertified')}{' '}
            {release.steward} {release.grain}{' '}
            {release.dataAsOf && new Date(release.dataAsOf).toLocaleString()}{' '}
            {release.freshness === 'STALE' && t('已过期', 'Stale')}
          </p>
        )}
      {p.ds.filters.map((f, i) => (
        <span key={i} className="mr-3">
          {field(f.field)}{' '}
          {({ eq: '=', gt: '>', ge: '≥', lt: '<', le: '≤', ne: '≠' } as Record<string, string>)[
            f.operator
          ] ?? f.operator}{' '}
          {'value' in f.value ? String(f.value.value) : '—'}
        </span>
      ))}
      <p className="mt-2 text-slate-600">
        {t(
          '仅比较当前权限、筛选及排名内的非空组。至少 5 组、绝对偏差中位数非零且偏差超过 3 倍绝对偏差中位数才标记异常。差异不代表因果，可点表格数值核查明细。',
          'Compares non-null groups after permissions, filters and ranking. Flags require at least five groups, positive dispersion and a deviation above three median absolute deviations. Inspect values for details. No causal inference.',
        )}
      </p>
      {p.measures.map((m) => {
        const item = deviation(groups, m.id);
        const label =
          m.kind === 'aggregate' ? field(m.field) + ' · ' + m.op.toUpperCase() : m.label;
        return (
          <div key={m.id} className="mt-2 border-t pt-2">
            <strong>{label}</strong> ·{' '}
            {item
              ? item.flag
                ? t('异常候选', 'Potential outlier')
                : item.count < 5 || item.mad === 0
                  ? t('样本或离散度不足，仅比较', 'Limited sample or spread, comparison only')
                  : t('未超过阈值', 'Within threshold')
              : t('可比组不足', 'Insufficient groups')}
            {item && !detail && (
              <div className="my-2">
                <button
                  type="button"
                  className="rounded border px-3 py-2 text-blue-800 disabled:text-slate-500"
                  disabled={!traceable || ambiguous || item.group.key.includes(null)}
                  onClick={() => {
                    inspect(m.id);
                    select(selected === item.group && metric === m.id ? undefined : item.group);
                  }}
                >
                  {selected === item.group && metric === m.id
                    ? t('收起记录', 'Hide records')
                    : t('核查原始记录', 'Inspect source records')}
                </button>
                {(ambiguous || item.group.key.includes(null)) && (
                  <span className="ml-2">
                    {t(
                      '来源版本、加工步骤或空分组无法唯一定位记录。',
                      'Source, transformations or missing group keys prevent unique tracing.',
                    )}
                  </span>
                )}
              </div>
            )}
            {item && (
              <p>
                {item.group.key.join(' / ')} = {item.value} · {t('中位数', 'Median')} {item.center}{' '}
                · {t('偏差', 'Difference')} {item.delta > 0 ? '+' : ''}
                {Number(item.delta.toPrecision(10))} · MAD {Number(item.mad.toPrecision(10))} ·{' '}
                {item.count} {t('组', 'groups')}
              </p>
            )}
          </div>
        );
      })}
      {!detail && selected && !ambiguous && (
        <>
          {chosen?.kind === 'derived' && source.kind === 'shared' && (
            <p>
              {t(
                '衍生公式仅核查来源行数，差额不代表公式金额。',
                'For derived formulas only source row counts are compared, not formula amounts.',
              )}
            </p>
          )}
          <RecordActions
            key={JSON.stringify([selected.key, metric])}
            metric={
              chosen?.kind === 'aggregate'
                ? { field: chosen.field, op: chosen.op }
                : { field: '', op: 'countRows' }
            }
            dataset={drill(p, selected).ds}
            manage={manage}
          />
        </>
      )}
    </details>
  );
}
