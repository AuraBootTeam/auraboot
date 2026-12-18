import { useState } from 'react';
import { buttonClass, inputClass, useLabel } from './grid/GridSetup';

type Edge = {
  source: string;
  target: string;
  upstream: string;
  downstream: string;
  direct: boolean;
  kind: 'child' | 'jump';
  stage: 'draft' | 'published';
};
export type Impact = {
  edges: Edge[];
  truncated: boolean;
  pages: number;
  subscriptions: number;
  jobs: number;
  entries: number;
};

export function ReviewImpact({ impact }: { impact: Impact }) {
  const t = useLabel();
  const [stage, select] = useState('all');
  const [search, find] = useState('');
  const [direct, limit] = useState(false);
  const rows = impact.edges.filter(
    (e) =>
      (stage === 'all' || e.stage === stage) &&
      (!direct || e.direct) &&
      [e.upstream, e.downstream].some((name) =>
        name.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  const totals = [
    [t('嵌入页面', 'Embedded pages'), impact.pages],
    [t('活动订阅', 'Active subscriptions'), impact.subscriptions],
    [t('排队或执行中', 'Active jobs'), impact.jobs],
    [t('未完成填报', 'Open entries'), impact.entries],
  ] as const;
  return (
    <details data-testid="review-impact" className="rounded-md border bg-white p-3">
      <summary className="cursor-pointer font-medium">
        {t('下游影响', 'Downstream impact')} · {t('引用关系', 'References')} {impact.edges.length}
        {impact.truncated ? '+' : ''}
      </summary>
      <p className="my-2 text-xs text-slate-600">
        {t(
          '以下统计包含当前报表及本环境已发布的下游报表。草稿引用单独展示，不计入运行统计。',
          'Counts include this report and downstream releases in this environment. Draft links are shown separately and excluded from runtime counts.',
        )}
      </p>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {totals.map(([label, value]) => (
          <div key={label} className="rounded bg-slate-50 p-2">
            <dt className="text-xs">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {impact.truncated && (
        <p role="status">
          {t(
            '仅展示前 200 条引用，统计覆盖全部关联。',
            'Only the first 200 references are shown. Totals cover all linked releases.',
          )}
        </p>
      )}
      <div className="my-3 flex flex-wrap items-center gap-2">
        <select
          className={inputClass}
          aria-label={t('引用版本', 'Reference stage')}
          value={stage}
          onChange={(e) => select(e.target.value)}
        >
          <option value="all">{t('全部版本', 'All stages')}</option>
          <option value="published">{t('当前发布', 'Live')}</option>
          <option value="draft">{t('草稿', 'Draft')}</option>
        </select>
        <input
          type="search"
          aria-label={t('查找引用报表', 'Search references')}
          className={inputClass}
          value={search}
          placeholder={t('搜索报表标题', 'Search report titles')}
          onChange={(e) => find(e.target.value)}
        />
        <label>
          <input type="checkbox" checked={direct} onChange={(e) => limit(e.target.checked)} />{' '}
          {t('仅直接引用', 'Direct only')}
        </label>
      </div>
      {!rows.length && <p>{t('没有符合条件的引用', 'No matching references')}</p>}
      <ol className="max-h-64 overflow-auto">
        {rows.map((e) => (
          <li
            key={JSON.stringify([e.source, e.target, e.stage, e.kind])}
            className="flex flex-wrap items-center gap-2 border-t py-2"
          >
            <span className="text-xs">
              {e.stage === 'published' ? t('当前发布', 'Live') : t('草稿', 'Draft')} ·{' '}
              {e.direct ? t('直接', 'Direct') : t('间接', 'Indirect')}
            </span>
            <span className="break-all">{e.upstream}</span>
            <span className="text-xs text-slate-600">
              → {e.kind === 'child' ? t('子报表引用', 'Subreport') : t('跨报表跳转', 'Report jump')}{' '}
              →
            </span>
            <a
              className={buttonClass}
              href={'/report-designer/' + encodeURIComponent(e.target)}
              target="_blank"
              rel="noreferrer"
            >
              {e.downstream}
            </a>
          </li>
        ))}
      </ol>
    </details>
  );
}
