import { useState } from 'react';
import type { components } from '~/generated/internal-api/schema';
import { dashboardService } from '../../services/dashboardService';
import {
  request,
  reportDesignerService,
} from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import {
  api,
  type Recipe,
} from '~/plugins/core-designer/components/report-designer/contract/catalog';
import {
  useLabel,
  buttonClass,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';

type Review = Required<components['schemas']['DependencyResult']>;
type Board = { code: string; title: string };
export function sourceKey(source: unknown) {
  if (!source || typeof source !== 'object') return;
  for (const key of ['queryCode', 'semanticModelCode', 'modelCode'] as const) {
    const value = (source as Record<string, unknown>)[key];
    if (typeof value === 'string' && value) return key + ':' + value;
  }
}
async function related(pid: string, version: number, review: Review) {
  const draft = await reportDesignerService.loadByPid(pid);
  if (draft.version !== version) throw Error('STALE');
  const sources = new Set<string>();
  const add = (s: unknown) => {
    const key = sourceKey(s);
    if (key) sources.add(key);
  };
  for (const { source } of draft.dsl.datasets)
    add(source.kind === 'analysis' ? source.query : source);
  const refs = new Set<string>();
  for (const ref of [...review.draft, ...review.published, ...review.available]) {
    if (!ref.code || !ref.version || ref.version === '-') continue;
    const url = api + '/' + encodeURIComponent(ref.code) + '/' + ref.version;
    if (refs.has(url)) continue;
    refs.add(url);
    const recipe = await request<Recipe>(url);
    for (const ds of recipe.document.datasets) add(ds.source);
  }
  const result = new Map<string, Board>(),
    seen = new Set<string>();
  for (let pageNum = 0; ; pageNum++) {
    const page = await dashboardService.list({ pageNum, pageSize: 100 });
    const before = seen.size;
    for (const b of page) {
      if (!b.code) continue;
      seen.add(b.code);
      if (b.widgets?.some((w) => sources.has(sourceKey(w.config?.dataSource) ?? '')))
        result.set(b.code, { code: b.code, title: b.title });
    }
    if (page.length < 100) break;
    if (before === seen.size) throw Error('DASHBOARD_PAGE');
  }
  return [...result.values()];
}
export function DependencyPanel({
  pid,
  version,
  refresh,
}: {
  pid: string;
  version: number;
  refresh: () => void;
}) {
  const t = useLabel();
  const [review, set] = useState<Review>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(false),
    [boards, show] = useState<Board[] | null>();
  async function inspect(repairToken?: string) {
    wait(true);
    fail(false);
    show(undefined);
    try {
      const data = await request<Review>('/api/report-portal/stewards/dependencies', {
        method: 'POST',
        body: JSON.stringify({ report: pid, version, repairToken }),
      });
      set(data);
      if (repairToken) refresh();
    } catch {
      fail(true);
      set(undefined);
    } finally {
      wait(false);
    }
  }
  const list = (refs: Review['draft']) =>
    refs
      .map((r) => r.code + ' · ' + (r.version === '-' ? t('已撤回', 'Withdrawn') : 'v' + r.version))
      .join(', ') || '—';
  return (
    <section data-testid="dependency-review" className="my-2 space-y-2 rounded border p-3 text-sm">
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void inspect()}>
        {t('复核来源依赖', 'Review dependencies')}
      </button>
      <a className="ml-2 underline" href={'/report-designer/' + encodeURIComponent(pid)}>
        {t('查看报表草稿', 'Open draft')}
      </a>
      {error && (
        <p role="alert">
          {t(
            '版本或权限已变化，请刷新资产后重新核对。',
            'Version or access changed. Reload assets and review again.',
          )}
        </p>
      )}
      {review && (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-2 break-all">
            <dt>{t('已发布快照', 'Publication')}</dt>
            <dd>{list(review.published)}</dd>
            <dt>
              {t('当前草稿', 'Draft')} v{version}
            </dt>
            <dd>{list(review.draft)}</dd>
            <dt>{t('引用索引', 'Reference index')}</dt>
            <dd>{list(review.indexed)}</dd>
            <dt>{t('当前环境', 'Environment')}</dt>
            <dd>{list(review.available)}</dd>
          </dl>
          {review.state === 'unknown' ? (
            <p role="alert">
              {t(
                '存在未识别来源，请人工核对，禁止自动修复。',
                'Unknown dependency. Manual review required.',
              )}
            </p>
          ) : (
            <>
              {review.state === 'drift' ? (
                <div className="text-amber-800">
                  <p>
                    {t(
                      '引用不一致，仅重建此版本的索引，保留数据绑定和发布版本。',
                      'Index differs. Rebuild only this index, preserving bindings and publications.',
                    )}
                  </p>
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy || !review.token}
                    onClick={() => void inspect(review.token)}
                  >
                    {t('确认修复引用', 'Confirm index repair')}
                  </button>
                </div>
              ) : (
                <p>{t('草稿与引用索引一致', 'Draft matches index')}</p>
              )}
              {review.draft.some(
                (r) => !review.available.some((x) => x.code === r.code && x.version !== '-'),
              ) && (
                <p role="alert">
                  {t(
                    '当前环境来源缺失或撤回，需人工复核。',
                    'Source unavailable here. Review manually.',
                  )}
                </p>
              )}
              <button
                type="button"
                disabled={busy}
                className={buttonClass}
                onClick={async () => {
                  wait(true);
                  try {
                    show(await related(pid, version, review));
                  } catch {
                    show(null);
                  } finally {
                    wait(false);
                  }
                }}
              >
                {t('查找同源看板', 'Find dashboards using the same sources')}
              </button>
              {boards === null ? (
                <p role="alert">
                  {t(
                    '无法完整读取来源或看板，请核对访问权限。',
                    'Incomplete dashboard review. Check access.',
                  )}
                </p>
              ) : (
                boards && (
                  <p>
                    {t(
                      '可见看板中模型或查询相同，需复核',
                      'Visible dashboards sharing a model or query to review',
                    )}{' '}
                    · {boards.length}{' '}
                    {boards.map((b) => (
                      <a
                        className="mr-2 underline"
                        key={b.code}
                        href={'/dashboards/view/' + encodeURIComponent(b.code)}
                      >
                        {b.title}
                      </a>
                    ))}
                  </p>
                )
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
