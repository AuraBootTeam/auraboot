import { useState } from 'react';
import { reportDesignerService, request } from '../services/reportDesignerService';
import { type Revision, type Inspection, api } from './catalog';
import { compareResults, pairedTrial } from './trialComparison';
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
async function preview(pid: string, version: number, code: string) {
  const draft = await reportDesignerService.loadByPid(pid);
  if (!draft.code || draft.version !== version) throw Error('STALE');
  const live = (await request<Revision[]>(api + '/published')).find((x) => x.code === code);
  if (!live) throw Error('WITHDRAWN');
  const check = await request<Inspection>(
    api + '/' + encodeURIComponent(code) + '/' + live.revision + '/check',
  );
  const candidate = upgradeCandidate(draft.dsl, code, live.revision, check);
  if (candidate.issues.length) return { ...candidate, diff: [], rows: [] };
  const [a, b] = await pairedTrial(draft.dsl, candidate.after, draft.code);
  return {
    ...candidate,
    diff: compareResults(a, b).filter((x) => x.before !== x.after),
    rows: [a.sources, b.sources],
  };
}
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
    [review, show] = useState<Awaited<ReturnType<typeof preview>>>();
  async function run(apply: boolean) {
    wait(true);
    fail(false);
    try {
      const next = await preview(pid, version, code);
      show(next);
      if (!apply || next.issues.length) return;
      if (JSON.stringify(next) !== JSON.stringify(review)) {
        fail(true);
        return;
      }
      await reportDesignerService.save(next.after, { pid, revision: version });
      refresh();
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
      <button className={buttonClass} onClick={() => void run(false)}>
        {t('核对升级', 'Review upgrade')}
      </button>
      {error && (
        <p role="alert">
          {t(
            '无法确认升级，请刷新后检查版本、数据与权限。',
            'Upgrade unconfirmed. Refresh and check versions, data and access.',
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
              <p>
                {t('数据行数', 'Source rows')} ·{' '}
                {review.rows
                  .map((rows) => rows.map((r) => r.id + ' ' + r.rows).join(', '))
                  .join(' → ')}
              </p>
              <p>
                {t('结果变化', 'Result changes')} · {review.diff.length}
              </p>
              <ul className="max-h-48 overflow-auto">
                {review.diff.map((d) => (
                  <li key={d.key}>
                    {JSON.parse(d.key).flat().join(' · ')} · {d.before ?? '—'} → {d.after ?? '—'}
                  </li>
                ))}
              </ul>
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
