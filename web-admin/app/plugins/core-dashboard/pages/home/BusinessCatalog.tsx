import { CatalogFields } from './CatalogFields';
import { Database, ChevronDown } from 'lucide-react';
import { CatalogPager, useCatalogPage, type Navigation } from './CatalogPager';
import { useEffect, useState } from 'react';
import {
  api,
  shared,
  type Inspection,
} from '~/plugins/core-designer/components/report-designer/contract/catalog';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import {
  buttonClass as btn,
  inputClass as input,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { start, type Plan } from './exploration';

export type SourceCard = {
  code: string;
  title: string;
  revision: number;
  published: string;
  sources: number;
  steps: number;
  decision: number;
  steward?: string;
  grain?: string;
  certified: boolean;
  dataAsOf?: string;
  freshnessHours: number;
  reviewedAt?: string;
  freshness: 'UNKNOWN' | 'STALE' | 'CURRENT';
};
function local(value: string) {
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function Review({ row, decide }: { row: SourceCard; decide: (body: object) => void }) {
  const t = useLabel();
  const [steward, owner] = useState(row.steward ?? ''),
    [grain, describe] = useState(row.grain ?? ''),
    [date, asOf] = useState(row.dataAsOf ? local(row.dataAsOf) : ''),
    [hours, set] = useState(row.freshnessHours || 24);
  return (
    <details className="mt-3 rounded border p-3">
      <summary className="cursor-pointer font-medium">
        {t('管理认证', 'Manage certification')}
      </summary>
      <p className="my-2 text-xs">
        {t(
          '确认数据覆盖范围后填写。系统重新检查版本与质量，换版需重新认证。',
          'Attest coverage after verification. Quality is rechecked for this revision only.',
        )}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label>
          {t('业务负责人', 'Steward')}
          <input
            className={input + ' w-full'}
            maxLength={80}
            value={steward}
            onChange={(e) => owner(e.target.value)}
          />
        </label>
        <label>
          {t('每行代表', 'One row represents')}
          <input
            className={input + ' w-full'}
            maxLength={160}
            value={grain}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
        <label>
          {t('数据截至', 'Data as of')}
          <input
            className={input + ' w-full'}
            type="datetime-local"
            value={date}
            onChange={(e) => asOf(e.target.value)}
          />
        </label>
        <label>
          {t('有效小时数', 'Valid hours')}
          <input
            className={input + ' w-full'}
            type="number"
            min={1}
            max={8760}
            value={hours || ''}
            onChange={(e) => set(Number(e.target.value))}
          />
        </label>
      </div>
      <button
        className={btn + ' mt-2'}
        disabled={
          !date ||
          !steward.trim() ||
          !grain.trim() ||
          !Number.isInteger(hours) ||
          hours < 1 ||
          hours > 8760 ||
          new Date(date).getTime() > Date.now()
        }
        onClick={() =>
          decide({
            certified: true,
            steward,
            grain,
            dataAsOf: new Date(date).toISOString(),
            freshnessHours: hours,
          })
        }
      >
        {t('校验并认证', 'Validate and certify')}
      </button>
      {row.certified && (
        <button className={btn} onClick={() => decide({ certified: false })}>
          {t('撤销认证', 'Revoke certification')}
        </button>
      )}
    </details>
  );
}
export function BusinessCatalog({
  manage,
  open,
  quick,
  remember,
}: {
  remember?: { current?: Navigation };
  manage: boolean;
  open: (plan: Plan, quick: boolean) => void;
  quick: boolean;
}) {
  const t = useLabel(),
    [busy, lock] = useState(false),
    [actionFailed, fail] = useState(false);
  const url = api + (manage ? '/business' : '/explore/published');
  const {
    nav: { query: term, filter },
    data,
    refresh: reload,
    failed: loadFailed,
    search,
    filter: pick,
    reset,
    pager,
  } = useCatalogPage<SourceCard>(url, 8, remember);
  const [preview, describe] = useState<{
    row: SourceCard;
    fields: Pick<Inspection, 'fields' | 'grain'>;
  }>();
  const failed = loadFailed || actionFailed;
  const list = data?.items;
  useEffect(() => {
    if (!list) describe(undefined);
  }, [list]);
  function refresh() {
    fail(false);
    reload();
  }
  async function run(action: () => Promise<void>) {
    describe(undefined);
    lock(true);
    fail(false);
    try {
      await action();
    } catch {
      fail(true);
    } finally {
      lock(false);
    }
  }
  const states = {
    CURRENT: t('时效内', 'Current'),
    STALE: t('已过期', 'Stale'),
    UNKNOWN: t('时效未知', 'Unknown freshness'),
  };
  return (
    <fieldset data-testid="business-catalog" className="min-w-0 space-y-3 text-sm" disabled={busy}>
      <p className="text-xs text-slate-600">
        {t(
          '可按数据名称、编号、负责人或粒度搜索全部可用数据。',
          'Search all available data by name, ID, steward or grain.',
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          maxLength={512}
          className={input + ' w-full min-w-0 sm:flex-1'}
          aria-label={t('搜索业务数据', 'Search business data')}
          placeholder={t('搜索业务名称、负责人或粒度', 'Search name, steward or grain')}
          value={term}
          onChange={(e) => {
            search(e.target.value);
          }}
        />
        <select
          aria-label={t('认证与时效', 'Trust and freshness')}
          className={input}
          value={filter}
          onChange={(e) => {
            pick(e.target.value);
          }}
        >
          <option value="all">{t('全部数据', 'All sources')}</option>
          <option value="certified">{t('已认证', 'Certified')}</option>
          {Object.entries(states).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className={btn} onClick={refresh}>
          {t('刷新目录', 'Refresh catalog')}
        </button>
      </div>
      {failed && (
        <p role="alert">
          {t(
            '请刷新目录并检查版本、权限及数据质量。',
            'Refresh and verify revision, permissions and quality.',
          )}
        </p>
      )}
      {(busy || (!list && !failed)) && <p role="status">{t('正在校验…', 'Checking…')}</p>}
      {list?.length === 0 && (
        <p>
          {t('没有匹配的可用数据', 'No accessible matches')}{' '}
          {(term || filter !== 'all') && (
            <button className={btn} onClick={reset}>
              {t('清除条件', 'Clear filters')}
            </button>
          )}
        </p>
      )}
      <div className="source-grid">
        {list?.map((row, index) => {
          const expanded =
            preview &&
            row.code === preview.row.code &&
            row.revision === preview.row.revision &&
            row.decision === preview.row.decision &&
            row.freshness === preview.row.freshness
              ? preview.fields
              : undefined;
          const path = '/' + row.code + '/' + row.revision;
          function openSource(fast: boolean, fieldsOnly = false) {
            void run(async () => {
              const { items: releases } = await request<{ items: SourceCard[] }>(
                url + '?code=' + encodeURIComponent(row.code),
              );
              const current = releases.find((r) => r.code === row.code);
              if (
                !current ||
                current.revision !== row.revision ||
                current.decision !== row.decision ||
                current.freshness !== row.freshness
              ) {
                reload();

                throw Error('STALE_CARD');
              }
              const check = await request<Inspection>(
                api + (manage ? '' : '/explore') + path + '/check',
              );
              if (check.issues.length) throw Error();
              const ds = shared(row, check);
              if (fieldsOnly)
                describe({ row, fields: { fields: check.fields, grain: check.grain } });
              else open(start(row.title, ds), fast);
            });
          }
          return (
            <article
              key={path + ':' + row.decision}
              className="min-w-0 space-y-2 rounded-xl border bg-white p-4 break-words"
            >
              <h3 className="source-name">
                <Database size={20} />
                <span>{row.title}</span>
                <small>v{row.revision}</small>
              </h3>
              <button
                className="source-detail"
                aria-label={t('查看字段', 'View fields')}
                aria-expanded={!!expanded}
                onClick={() => (expanded ? describe(undefined) : openSource(quick, true))}
              >
                {t('查看字段', 'View fields')} · {t('指标与维度', 'Measures and dimensions')}{' '}
                <ChevronDown size={16} aria-hidden />
              </button>
              <CatalogFields
                key={row.code + ':' + row.revision + ':' + row.decision + ':' + row.freshness}
                row={row}
                checked={expanded}
                automatic={
                  !manage &&
                  index === 0 &&
                  (!term.trim() || (list.length === 1 && !data?.next)) &&
                  !failed &&
                  !busy &&
                  !preview
                }
              />
              <TrustSummary row={row} states={states} />
              <div className="flex flex-wrap gap-2">
                <button className="report-action" onClick={() => openSource(quick)}>
                  {quick ? t('用此数据制表', 'Build report') : t('分析与问数', 'Analyze and ask')}
                </button>
                {manage && !quick && (
                  <button className={btn} onClick={() => openSource(true)}>
                    {t('用此数据制表', 'Build report')}
                  </button>
                )}
              </div>
              <p className="source-key">
                {t('数据集编号', 'Dataset ID')} · {row.code}
              </p>
              {manage && (
                <Review
                  row={row}
                  decide={(body) =>
                    void run(async () => {
                      await request(api + path + '/certification', {
                        method: 'POST',
                        body: JSON.stringify({ ...body, expected: row.decision }),
                      });
                      refresh();
                    })
                  }
                />
              )}
            </article>
          );
        })}
      </div>
      <CatalogPager {...pager} />
    </fieldset>
  );
}

export function trustState(row: SourceCard, now: number) {
  const expiry = Date.parse(row.dataAsOf ?? '') + row.freshnessHours * 3600000;
  if (
    !row.certified ||
    !Number.isFinite(expiry) ||
    row.freshnessHours <= 0 ||
    row.freshness === 'UNKNOWN'
  )
    return { state: 'UNKNOWN' as const };
  return {
    state: row.freshness === 'STALE' || expiry <= now ? ('STALE' as const) : ('CURRENT' as const),
    expiry,
  };
}

function TrustSummary({
  row,
  states,
}: {
  row: SourceCard;
  states: Record<SourceCard['freshness'], string>;
}) {
  const t = useLabel();
  const [now, tick] = useState(Date.now);
  const { state, expiry } = trustState(row, now);
  useEffect(() => {
    if (!expiry || state !== 'CURRENT') return;
    const timer = window.setInterval(() => tick(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, [expiry, state]);
  return (
    <div data-testid="catalog-trust" data-state={state} className="space-y-2 text-sm">
      <div className="flex flex-wrap gap-2 font-medium">
        <span className={row.certified ? 'text-emerald-800' : 'text-slate-600'}>
          {row.certified
            ? t('已认证', 'Certified')
            : row.decision > 0
              ? t('认证已撤销 · 未认证', 'Certification withdrawn · Uncertified')
              : t('本版本未认证', 'Uncertified revision')}
        </span>
        <span className={state === 'STALE' ? 'text-red-700' : 'text-slate-600'}>
          {states[state]}
        </span>
      </div>
      {!row.certified && <p>{t('业务负责人 · 未确认', 'Steward · Unknown')}</p>}
      {row.certified && (
        <p>
          {t('业务负责人', 'Steward')} · {row.steward} · {t('每行代表', 'One row represents')}{' '}
          {row.grain}
        </p>
      )}
      {expiry !== undefined && row.dataAsOf ? (
        <p>
          {t('负责人确认数据截至', 'Steward attests data through')}{' '}
          {new Date(row.dataAsOf).toLocaleString()} · {row.freshnessHours} h<br />
          {t('有效至', 'Valid until')} {new Date(expiry).toLocaleString()}
        </p>
      ) : (
        <p>
          {t(
            '未核实数据截至时间 · 请向负责人确认',
            'Data coverage is unverified. Publication time does not establish freshness.',
          )}
        </p>
      )}
      {state === 'STALE' && (
        <p className="text-amber-800">
          {t(
            '已超过有效期，请向负责人核实后再使用。',
            'Outside the validity window. Check with the steward before use.',
          )}
        </p>
      )}
      <p className="text-xs text-slate-600">
        {t('发布于', 'Published')} {new Date(row.published).toLocaleString()} · {row.sources}{' '}
        {t('个来源', 'sources')} · {row.steps} {t('步加工', 'steps')}
        {row.reviewedAt && (
          <>
            {' '}
            · {t('最近审核', 'Last review')} {new Date(row.reviewedAt).toLocaleString()}
          </>
        )}
      </p>
    </div>
  );
}
