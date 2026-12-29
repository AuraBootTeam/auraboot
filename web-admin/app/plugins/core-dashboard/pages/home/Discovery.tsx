import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '~/plugins/core-designer/components/report-designer/contract/catalog';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import type { SourceCard } from './BusinessCatalog';
import { CatalogPager, useCatalogPage } from './CatalogPager';
import { savedPlans, type Plan } from './savedPlans';

export function Discovery({
  query,
  manage,
  remember,
  empty,
}: {
  query: string;
  manage: boolean;
  remember: () => void;
  empty: React.ReactNode;
}) {
  const t = useLabel();
  const memory = useRef({ query, filter: 'all', trail: [''] });
  const sources = useCatalogPage<SourceCard>(
    api + (manage ? '/business' : '/explore/published'),
    5,
    memory,
  );
  const [plans, set] = useState<Plan[]>();
  const [failed, fail] = useState(false);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    fail(false);
    savedPlans()
      .then((rows) => {
        if (live) set(rows);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [retry]);
  const results = plans?.filter((p) =>
    [p.title, ...p.measures.map((m) => m.label)].some((s) =>
      s.toLowerCase().includes(query.toLowerCase()),
    ),
  );
  const link = 'block rounded-lg px-3 py-2 text-blue-800 hover:bg-blue-50 break-words';
  const hideSources = !sources.failed && sources.data?.items.length === 0;
  const hidePlans = !failed && results?.length === 0;
  if (hideSources && hidePlans) return <>{empty}</>;
  return (
    <aside data-testid="discovery" className="hub-discovery grid gap-3 text-sm md:grid-cols-2">
      <section hidden={hideSources} className="min-w-0 rounded-xl border bg-white p-3">
        <h2 className="mb-1 font-semibold">{t('业务数据', 'Business data')}</h2>
        {sources.failed ? (
          <button className={link} onClick={sources.refresh}>
            {t('目录不可用，重试', 'Directory unavailable. Retry')}
          </button>
        ) : !sources.data ? (
          t('读取中…', 'Loading…')
        ) : (
          sources.data.items.map((row) => (
            <Link
              data-testid={'source-match-' + row.code}
              key={row.code}
              className={link}
              onClick={remember}
              to="/home?workspace=analysis#business"
              state={{ sourceSearch: row.code, fromSearch: true }}
            >
              {row.title} · v{row.revision}{' '}
              <span className="text-slate-600">
                {row.grain} {row.certified ? t('已认证', 'Certified') : ''}
              </span>
            </Link>
          ))
        )}
        <CatalogPager {...sources.pager} />
      </section>
      <section hidden={hidePlans} className="min-w-0 rounded-xl border bg-white p-3">
        <h2 className="mb-1 font-semibold">{t('个人方案与指标', 'My plans and measures')}</h2>
        {failed ? (
          <button className={link} onClick={() => refresh((n) => n + 1)}>
            {t('方案不可用，重试', 'Plans unavailable. Retry')}
          </button>
        ) : !results ? (
          t('读取中…', 'Loading…')
        ) : (
          results.map((p) => (
            <Link
              data-testid={'saved-match-' + p.title}
              className={link}
              key={p.title}
              to="/home?workspace=analysis#explore"
              state={{ planTitle: p.title, fromSearch: true }}
              onClick={remember}
            >
              {p.title} · {p.measures.map((m) => m.label).join(' / ')}
            </Link>
          ))
        )}
      </section>
    </aside>
  );
}
