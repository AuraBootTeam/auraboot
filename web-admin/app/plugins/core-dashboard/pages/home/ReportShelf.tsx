import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { BookOpen, ChevronDown, RefreshCw, Star } from 'lucide-react';
import { useAuth } from '~/contexts/AuthContext';
import { useI18n } from '~/contexts/I18nContext';
import { fetchResult } from '~/shared/services/http-client';
import type { components } from '~/generated/internal-api/schema';

type Personal = components['schemas']['Personal'];
const api = '/api/report-portal';
const action = 'rounded-md px-3 py-2 hover:bg-gray-100 dark:hover:bg-gray-800';
export function ReportShelf() {
  const { user, impersonation, hasPermission } = useAuth();
  if (!user || impersonation || !hasPermission('report.definition.view')) return null;
  return <PersonalShelf key={JSON.stringify([user.tenantId, user.pid ?? user.id])} />;
}

function PersonalShelf() {
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  const [expanded, toggle] = useState(false);
  return (
    <section
      data-testid="workbench-reports"
      className="mb-4 rounded-xl border border-gray-200 bg-white text-sm text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
    >
      <div className="flex flex-wrap items-center gap-1 p-2">
        <button
          type="button"
          aria-expanded={expanded}
          className={action + ' mr-auto inline-flex items-center gap-2 font-semibold'}
          onClick={() => toggle(!expanded)}
        >
          <BookOpen size={17} aria-hidden />
          {zh ? '我的报表' : 'My reports'}
          <ChevronDown aria-hidden size={15} className={expanded ? 'rotate-180' : ''} />
        </button>
        <Link className={action} to="/report-designer">
          {zh ? '报表目录' : 'Report library'}
        </Link>
        <Link className={action} to="/report-designer?workspace=tasks">
          {zh ? '报表任务' : 'Report tasks'}
        </Link>
      </div>
      {expanded && <PersonalList zh={zh} />}
    </section>
  );
}

function PersonalList({ zh }: { zh: boolean }) {
  const [rows, set] = useState<Personal[] | null>();
  const [favorite, choose] = useState(true);
  const [query, search] = useState('');
  const [limit, more] = useState(6);
  const [nonce, reload] = useState(0);
  const [saving, busy] = useState(false);
  const [error, warn] = useState(false);
  const write = useRef<AbortController | null>(null);
  useEffect(() => () => write.current?.abort(), []);
  useEffect(() => {
    let active: AbortController | undefined;
    async function refresh() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      const { signal } = controller;
      if (document.hidden) {
        set(undefined);
        return;
      }
      try {
        const result = await fetchResult<Personal[]>(api, { signal, timeout: 10000 });
        if (!signal.aborted)
          set(result.code === '0' && Array.isArray(result.data) ? result.data : null);
      } catch {
        if (!signal.aborted) set(null);
      }
    }
    void refresh();
    const timer = setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [nonce]);
  async function star(row: Personal) {
    if (write.current) return;
    const controller = new AbortController();
    write.current = controller;
    busy(true);
    warn(false);
    try {
      const result = await fetchResult<boolean>(api, {
        method: 'post',
        body: { pid: row.pid, action: 'FAVORITE', favorite: !row.favorite },
        signal: controller.signal,
        timeout: 10000,
      });
      if (!controller.signal.aborted) warn(result.code !== '0' || !result.data);
    } catch {
      if (!controller.signal.aborted) warn(true);
    } finally {
      if (!controller.signal.aborted) {
        busy(false);
        set(undefined);
        reload((n) => n + 1);
      }
      write.current = null;
    }
  }
  const filter = query.trim().toLowerCase();
  const visible = rows?.filter(
    (r) =>
      r.pid &&
      r.title &&
      (favorite ? r.favorite : r.seen) &&
      [r.title, r.folder].some((s) => s?.toLowerCase().includes(filter)),
  );
  return (
    <div className="border-t border-gray-100 p-3 dark:border-gray-700">
      <div className="flex flex-wrap items-center gap-2">
        {[true, false].map((mode) => (
          <button
            key={String(mode)}
            type="button"
            aria-pressed={favorite === mode}
            onClick={() => {
              choose(mode);
              more(6);
            }}
            className={action + ' aria-pressed:bg-indigo-50 aria-pressed:text-indigo-800'}
          >
            {mode ? (zh ? '我的收藏' : 'Favorites') : zh ? '最近访问' : 'Recently viewed'}
          </button>
        ))}
        <input
          type="search"
          className="ml-auto max-w-full min-w-0 rounded-md border bg-transparent p-2"
          placeholder={zh ? '搜索标题或目录' : 'Search titles or folders'}
          aria-label={zh ? '搜索个人报表' : 'Search my reports'}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            more(6);
          }}
        />
        <button
          type="button"
          className={action}
          aria-label={zh ? '刷新报表' : 'Refresh reports'}
          onClick={() => {
            set(undefined);
            reload((n) => n + 1);
          }}
        >
          <RefreshCw aria-hidden size={15} />
        </button>
      </div>
      {error && (
        <p role="alert">{zh ? '收藏更新失败，请重试' : 'Could not update favorites. Try again.'}</p>
      )}
      {rows === null ? (
        <p role="alert">
          {zh ? '无法加载个人报表，请刷新' : 'Could not load reports. Refresh to retry.'}
        </p>
      ) : !visible ? (
        <p role="status">{zh ? '正在加载…' : 'Loading…'}</p>
      ) : !visible.length ? (
        <p className="p-3 text-gray-500" role="status">
          {filter
            ? zh
              ? '没有匹配的报表'
              : 'No matching reports'
            : favorite
              ? zh
                ? '在报表目录中点击星标即可收藏'
                : 'Star a report in the library to add it here'
              : zh
                ? '暂无访问记录'
                : 'No recently viewed reports'}
        </p>
      ) : (
        <ul className="mt-2 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {visible.slice(0, limit).map((row) => (
            <li className="flex min-w-0 items-center rounded-lg border p-2" key={row.pid}>
              <Link
                className="min-w-0 flex-1 px-1 hover:underline"
                to={'/reports/view/' + encodeURIComponent(row.pid!)}
              >
                <span className="block truncate font-medium">{row.title}</span>
                <small className="block truncate text-gray-500">
                  {row.folder || (zh ? '报表目录' : 'Report library')} · v{row.revision}
                </small>
              </Link>
              <button
                type="button"
                className={action}
                disabled={saving}
                aria-pressed={!!row.favorite}
                aria-label={
                  (row.favorite ? (zh ? '取消收藏' : 'Unfavorite') : zh ? '收藏' : 'Favorite') +
                  ' ' +
                  row.title
                }
                onClick={() => void star(row)}
              >
                <Star
                  aria-hidden
                  size={17}
                  className={row.favorite ? 'fill-amber-400 text-amber-600' : ''}
                />
              </button>
            </li>
          ))}
        </ul>
      )}
      {visible && visible.length > limit && (
        <button type="button" className={action} onClick={() => more((n) => n + 6)}>
          {zh ? '显示更多' : 'Show more'}
        </button>
      )}
    </div>
  );
}
