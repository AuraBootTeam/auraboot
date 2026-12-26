import { useState } from 'react';
import { reportDesignerService, request } from '../services/reportDesignerService';
import { type Revision, type Inspection, api } from './catalog';
import { compareResults } from './trialComparison';
import type { Evidence } from './guidance';
import { ParameterFields, type Params } from './grid/TrialPanel';
import { useLabel, buttonClass } from './grid/GridSetup';
import type { ReportDocument } from './report';

export function upgradeCandidate(
  doc: ReportDocument,
  code: string,
  revision: number,
  target: Inspection,
) {
  const after = structuredClone(doc);
  const affected: string[] = [],
    issues: string[] = [];
  for (const ds of after.datasets) {
    const src = ds.source;
    if (src.kind !== 'shared' || src.code !== code || src.version === revision) continue;
    affected.push(ds.id + ' · v' + src.version + ' → v' + revision);
    if (JSON.stringify(ds.grain) !== JSON.stringify(target.grain))
      issues.push(ds.id + ' · ' + ds.grain.join(', ') + ' → ' + target.grain.join(', '));
    for (const f of ds.fields) {
      const match = target.fields.find((x) => x.id === f.id);
      if (!match || match.type !== f.type || (!f.nullable && match.nullable))
        issues.push(ds.id + ' · ' + f.label + ' (' + f.id + ')');
    }
    ds.fields = structuredClone(target.fields);
    src.version = revision;
  }
  if (!affected.length || target.issues.length) throw Error('INVALID');
  return { after, affected, issues };
}
type Reviewed = { comparisons: { before: Evidence; after: Evidence }[]; proof: string };
type Review = { affected: string[]; issues: string[]; target: number; result?: Reviewed };
export function UpgradeBinding({
  pid,
  version,
  code,
  refresh,
}: {
  pid: string;
  version: number;
  code: string;
  refresh: () => void;
}) {
  const t = useLabel();
  const [busy, wait] = useState(false),
    [error, fail] = useState(false),
    [review, show] = useState<Review>(),
    [parameters, fields] = useState<ReportDocument['parameters']>([]),
    [cases, change] = useState<Params[]>([{}]);
  function edit(next: Params[]) {
    show(undefined);
    fail(false);
    change(next);
  }
  async function run(apply: boolean) {
    wait(true);
    fail(false);
    try {
      let target = review?.target;
      let info = review;
      if (!apply) {
        const draft = await reportDesignerService.loadByPid(pid);
        if (draft.version !== version) throw Error('STALE');
        fields(draft.dsl.parameters);
        const live = (await request<Revision[]>(api + '/published')).find((x) => x.code === code);
        if (!live) throw Error('WITHDRAWN');
        target = live.revision;
        const check = await request<Inspection>(
          api + '/' + encodeURIComponent(code) + '/' + target + '/check',
        );
        const { affected, issues } = upgradeCandidate(draft.dsl, code, target, check);
        info = { affected, issues, target };
        if (issues.length) {
          show(info);
          return;
        }
        if (!parameters.length && draft.dsl.parameters.length) {
          show(undefined);
          return;
        }
      }
      if (!info || (apply && !review?.result)) throw Error('REVIEW');
      const result = await request<Reviewed>('/api/report-definitions/upgrade-review', {
        method: 'POST',
        body: JSON.stringify({
          pid,
          revision: version,
          code,
          target,
          cases,
          confirm: apply ? review?.result?.proof : undefined,
        }),
      });
      if (apply) {
        show(undefined);
        refresh();
        return;
      }
      show({ ...info, result });
    } catch {
      show(undefined);
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset
      disabled={busy}
      className="space-y-2 rounded border p-3"
      data-testid="upgrade-binding"
    >
      <strong>{code} </strong>
      {parameters.length > 0 && (
        <div className="space-y-2">
          {cases.map((params, i) => (
            <fieldset key={i} className="rounded border p-2" data-testid="upgrade-case">
              <legend>
                {t('参数组合', 'Parameter set')} {i + 1}
              </legend>
              <ParameterFields
                available={parameters}
                params={params}
                setParams={(v) => edit(cases.map((x, j) => (i === j ? v : x)))}
              />
              {cases.length > 1 && (
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => edit(cases.filter((_, j) => j !== i))}
                >
                  {t('删除组合', 'Remove set')}
                </button>
              )}
            </fieldset>
          ))}
          <button
            type="button"
            className={buttonClass}
            disabled={cases.length >= 8}
            onClick={() => edit([...cases, {}])}
          >
            {t('添加参数组合', 'Add parameter set')}
          </button>
        </div>
      )}
      <button className={buttonClass} onClick={() => void run(false)}>
        {t('核对升级', 'Review upgrade')}
      </button>
      {error && (
        <p role="alert">
          {t(
            '未升级。请检查必填参数、重复组合、版本、结果变化或权限。',
            'Not upgraded. Check required or duplicate sets, revisions, results and access.',
          )}
        </p>
      )}
      {review && (
        <>
          <p>{review.affected.join(' · ')}</p>
          {review.issues.length ? (
            <p role="alert">
              {t(
                '请在设计器重绑字段或调整粒度后重试',
                'Rebind fields or adjust grain in the designer',
              )}{' '}
              · {review.issues.join(', ')}
            </p>
          ) : (
            <>
              {review.result?.comparisons.map(({ before, after }, i) => {
                const diff = compareResults(before, after).filter((x) => x.before !== x.after);
                return (
                  <div key={i} data-testid="upgrade-result">
                    <b>
                      {t('组合', 'Set')} {i + 1}
                    </b>{' '}
                    · {t('数据行数', 'Source rows')}{' '}
                    {[before, after]
                      .map((e) => e.sources.map((r) => r.id + ' ' + r.rows).join(', '))
                      .join(' → ')}
                    <p>
                      {t('结果变化', 'Result changes')} · {diff.length}
                    </p>
                    <ul className="max-h-48 overflow-auto">
                      {diff.map((d) => (
                        <li key={d.key}>
                          {JSON.parse(d.key).flat().join(' · ')} · {d.before ?? '—'} →{' '}
                          {d.after ?? '—'}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
              <button className={buttonClass} onClick={() => void run(true)}>
                {t('确认升级草稿（不发布）', 'Upgrade draft only')}
              </button>
            </>
          )}
        </>
      )}
    </fieldset>
  );
}
