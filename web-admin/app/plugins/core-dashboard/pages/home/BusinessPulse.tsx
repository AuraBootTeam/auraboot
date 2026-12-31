import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  useLabel,
  buttonClass,
  inputClass,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { savedPlans } from './savedPlans';
import { deviation } from './analysisDialog';
import { ranked, type Plan, type Result } from './exploration';

export function Pulse({ p, data }: { p: Plan; data: Result }) {
  const t = useLabel();
  const groups = ranked(p, data.groups);
  const metric = p.measures.find((m) => m.id === p.rank) ?? p.measures[0];
  if (!metric || !groups.length)
    return <span>{t('没有符合条件的数据', 'No matching groups')}</span>;
  const point = groups.length >= 3 ? deviation(groups, metric.id) : undefined;
  const total = data.totals[metric.id];
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-3 text-sm break-words tabular-nums"
      data-testid="metric-pulse"
    >
      <span>
        {metric.label} · {t('全部分组结果', 'All groups')}
      </span>
      <strong className="text-xl">
        {total?.toLocaleString(undefined, { maximumFractionDigits: 12 }) ?? '—'}
      </strong>
      <span>
        {t('展示分组', 'Visible groups')} {groups.length}
      </span>
      {groups.length <= 2 &&
        groups.map((g, i) => (
          <span key={i} className="rounded-lg bg-indigo-50 px-2 py-1 text-indigo-800">
            {g.key.map((k) => k ?? '—').join(' / ')} · {g.values[metric.id] ?? '—'}
          </span>
        ))}
      {point && point.count >= 3 && (
        <span className={point.flag ? 'font-semibold text-amber-700' : ''}>
          {point.flag ? t('建议复核', 'Review') : t('偏离中位数最多', 'Furthest from median')} ·{' '}
          {point.group.key.map((k) => k ?? '—').join(' / ')} {point.value} (
          {point.delta > 0 ? '+' : ''}
          {Number(point.delta.toPrecision(8))})
        </span>
      )}
    </div>
  );
}

export function BusinessPulse({ scope, manage }: { scope: string; manage: boolean }) {
  const t = useLabel(),
    key = 'report.pulse.' + scope;
  const [plans, list] = useState<Plan[]>([]),
    [name, choose] = useState(''),
    [result, show] = useState<Result>(),
    [failed, fail] = useState(false),
    [tick, reload] = useState(0);
  const selected = plans.find((p) => p.title === name);
  useEffect(() => {
    const controller = new AbortController();
    const reset = () => {
      controller.abort();
      list([]);
      show(undefined);
      if (!document.hidden && navigator.onLine) reload((x) => x + 1);
    };
    document.addEventListener('visibilitychange', reset);
    window.addEventListener('offline', reset);
    window.addEventListener('online', reset);
    fail(false);
    async function read() {
      const choices = (await savedPlans()).filter(
        (p) => p.ds.source.kind === 'shared' && p.measures.length,
      );
      if (controller.signal.aborted) return;
      list(choices);
      const title = localStorage.getItem(key) ?? '';
      choose(title);
      const plan = choices.find((p) => p.title === title);
      if (!plan) return;
      const { run } = await import('./ExploreWidget');
      const data = await run(plan, controller.signal, !manage);
      if (!controller.signal.aborted) show(data);
    }
    if (!document.hidden && navigator.onLine)
      void read().catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', reset);
      window.removeEventListener('offline', reset);
      window.removeEventListener('online', reset);
    };
  }, [key, manage, tick]);
  if (!plans.length && !failed) return null;
  return (
    <section
      className="my-3 flex flex-wrap items-center gap-3 rounded-xl border border-indigo-100 bg-white p-4 shadow-sm"
      data-testid="home-pulse"
    >
      <strong>{t('我的关注', 'Watching')}</strong>
      <select
        className={inputClass + ' max-w-full'}
        aria-label={t('关注个人方案', 'Watch a saved plan')}
        value={selected?.title ?? ''}
        onChange={(e) => {
          try {
            localStorage.setItem(key, e.target.value);
            show(undefined);
            list([]);
            reload((x) => x + 1);
          } catch {
            fail(true);
          }
        }}
      >
        <option value="">{t('选择共享数据方案', 'Select a shared data plan')}</option>
        {plans.map((p) => (
          <option key={p.title}>{p.title}</option>
        ))}
      </select>
      {failed ? (
        <span role="alert">
          {t('读取失败，请核对权限或浏览器存储', 'Check access or browser storage')}
        </span>
      ) : (
        selected &&
        (result ? (
          <Pulse p={selected} data={result} />
        ) : (
          <span role="status">{t('正在核对数据…', 'Checking data…')}</span>
        ))
      )}
      {selected && (
        <Link
          className={buttonClass}
          to="/home?workspace=analysis#explore"
          state={{ planTitle: name }}
        >
          {t('查看口径与追问', 'Review and ask')}
        </Link>
      )}
      {(failed || selected) && (
        <button
          className={buttonClass}
          onClick={() => {
            show(undefined);
            list([]);
            reload((x) => x + 1);
          }}
        >
          {t('刷新关注', 'Refresh metric')}
        </button>
      )}
    </section>
  );
}
