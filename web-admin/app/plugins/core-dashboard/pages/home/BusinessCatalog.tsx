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
export function matchesCard(row: SourceCard, keyword: string, filter: string) {
  return (
    (filter === 'all' || (filter === 'certified' ? row.certified : row.freshness === filter)) &&
    [row.title, row.grain, row.steward, row.code].some((x) =>
      x?.normalize('NFKC').toLowerCase().includes(keyword.trim().normalize('NFKC').toLowerCase()),
    )
  );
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
}: {
  manage: boolean;
  open: (plan: Plan, quick: boolean) => void;
  quick: boolean;
}) {
  const t = useLabel(),
    [rows, set] = useState<SourceCard[]>(),
    [term, search] = useState(''),
    [filter, pick] = useState('all'),
    [busy, lock] = useState(false),
    [failed, fail] = useState(false),
    [page, jump] = useState(0);
  const url = api + (manage ? '/business' : '/explore/published');
  const [nonce, reload] = useState(0);
  function refresh() {
    set(undefined);
    fail(false);
    jump(0);
    reload((v) => v + 1);
  }
  useEffect(() => {
    const controller = new AbortController();
    request<SourceCard[]>(url, { signal: controller.signal })
      .then((v) => {
        if (!controller.signal.aborted) set(v);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          set(undefined);
          fail(true);
        }
      });
    return () => controller.abort();
  }, [url, nonce]);
  async function run(action: () => Promise<void>) {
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
  // Recheck decisions on return and when an attested window expires.
  useEffect(() => {
    if (!rows) return;
    const expiry = Math.min(
      ...rows
        .filter((r) => r.freshness === 'CURRENT' && r.dataAsOf)
        .map((r) => Date.parse(r.dataAsOf!) + r.freshnessHours * 3600000),
    );
    const timer = Number.isFinite(expiry)
      ? window.setTimeout(
          () => reload((v) => v + 1),
          Math.min(2147483647, Math.max(60000, expiry - Date.now() + 1000)),
        )
      : undefined;
    const resume = () => {
      if (!document.hidden) reload((v) => v + 1);
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [rows]);
  const list = rows?.filter((r) => matchesCard(r, term, filter));
  const states = {
    CURRENT: t('时效内', 'Current'),
    STALE: t('已过期', 'Stale'),
    UNKNOWN: t('时效未知', 'Unknown freshness'),
  };
  return (
    <fieldset data-testid="business-catalog" className="min-w-0 space-y-3 text-sm" disabled={busy}>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          className={input + ' min-w-0 flex-1'}
          aria-label={t('搜索业务数据', 'Search business data')}
          placeholder={t('搜索业务名称、负责人或粒度', 'Search name, steward or grain')}
          value={term}
          onChange={(e) => {
            search(e.target.value);
            jump(0);
          }}
        />
        <select
          aria-label={t('认证与时效', 'Trust and freshness')}
          className={input}
          value={filter}
          onChange={(e) => {
            pick(e.target.value);
            jump(0);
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
      {(busy || (!rows && !failed)) && <p role="status">{t('正在校验…', 'Checking…')}</p>}
      {list?.length === 0 && <p>{t('没有匹配的可用数据', 'No accessible matches')}</p>}
      <div className="grid gap-3 xl:grid-cols-2">
        {list?.slice(page, page + 8).map((row) => {
          const path = '/' + row.code + '/' + row.revision;
          function openSource(fast: boolean) {
            void run(async () => {
              const releases = await request<SourceCard[]>(url);
              const current = releases.find((r) => r.code === row.code);
              if (
                !current ||
                current.revision !== row.revision ||
                current.decision !== row.decision ||
                current.freshness !== row.freshness
              ) {
                set(releases);
                jump(0);
                throw Error('STALE_CARD');
              }
              const check = await request<Inspection>(
                api + (manage ? '' : '/explore') + path + '/check',
              );
              if (check.issues.length) throw Error();
              open(start(row.title, shared(row, check)), fast);
            });
          }
          return (
            <article
              key={path + ':' + row.decision}
              className="min-w-0 space-y-2 rounded-xl border bg-white p-4 break-words"
            >
              <h3 className="text-base font-semibold">
                {row.title} · v{row.revision}
              </h3>
              <div className="flex flex-wrap gap-2">
                <span className={row.certified ? 'text-emerald-800' : 'text-slate-600'}>
                  {row.certified ? t('已认证', 'Certified') : t('未认证', 'Uncertified')}
                </span>
                <span className={row.freshness === 'STALE' ? 'text-red-700' : 'text-slate-600'}>
                  {states[row.freshness]}
                </span>
              </div>
              <p>
                {row.steward || t('负责人待确认', 'Steward unconfirmed')} ·{' '}
                {row.grain || t('业务粒度待确认', 'Grain unconfirmed')}
              </p>
              <p>
                {t('发布于', 'Published')} {new Date(row.published).toLocaleString()} ·{' '}
                {row.sources} {t('个来源', 'sources')} · {row.steps} {t('步加工', 'steps')}
              </p>
              {row.dataAsOf && (
                <p>
                  {t('负责人确认数据截至', 'Steward attests data through')}{' '}
                  {new Date(row.dataAsOf).toLocaleString()} · {row.freshnessHours} h
                </p>
              )}
              <div className="flex gap-2">
                <button className={btn} onClick={() => openSource(quick)}>
                  {quick ? t('用此数据制表', 'Build report') : t('分析与问数', 'Analyze and ask')}
                </button>
                {manage && !quick && (
                  <button className={btn} onClick={() => openSource(true)}>
                    {t('用此数据制表', 'Build report')}
                  </button>
                )}
              </div>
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
      {list && list.length > 8 && (
        <div>
          <button className={btn} disabled={!page} onClick={() => jump(page - 8)}>
            {t('上一页', 'Previous')}
          </button>{' '}
          {page / 8 + 1} / {Math.ceil(list.length / 8)}{' '}
          <button className={btn} disabled={page + 8 >= list.length} onClick={() => jump(page + 8)}>
            {t('下一页', 'Next')}
          </button>
        </div>
      )}
    </fieldset>
  );
}
